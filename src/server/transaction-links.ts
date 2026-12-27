import 'server-only';

import { and, eq, sql } from 'drizzle-orm';
import { digest } from './banking/consent';
import { normalize, postingsWithDetails } from './classification';
import type { openDatabase } from './database/client';
import {
  accounts,
  banks,
  transactionLinks,
  transactions,
  transactionSources,
} from './database/schema';

type Database = ReturnType<typeof openDatabase>;
type Pair = {
  debitId: number;
  creditId: number;
  debitText: string | null;
  creditText: string | null;
  debitBankText: string | null;
  creditBankText: string | null;
  debitParty: string | null;
  creditParty: string | null;
  debitHash: string | null;
  creditHash: string | null;
  debitBank: string;
  creditBank: string;
  debitDate: string;
  creditDate: string;
  sameDay: number;
  manual: number;
  marked: number;
};

function accountHashes(text: string | null) {
  return (text?.toUpperCase().match(/\bES(?:\s*\d){22}\b/g) ?? []).map((iban) =>
    digest(iban.replace(/\s/g, '')),
  );
}

type Account = {
  id: number;
  bank: string;
  currency: string;
  hash: string;
  first: string | null;
};

function statementTransfers(db: Pick<Database, 'all'>) {
  const owned = db.all<Account>(sql`
    select a.id, b.name bank, a.currency, a.iban_hash hash,
      (select min(t.booking_date) from ${transactions} t where t.account_id=a.id and t.status='booked') as first
    from ${accounts} a join ${banks} b on a.bank_id=b.id where a.iban_hash is not null
  `);
  const ownTransfers = new Map<number, { bank: string; otherDate?: string }>();
  const verified = new Set<number>();
  const rows = db.all<{
    id: number;
    account: number;
    currency: string;
    until: string;
    description: string;
  }>(sql`
    select distinct s.transaction_id id,s.account_id account,s.currency,
      date(s.booking_date,'+5 days') until,s.description
    from ${transactionSources} s join ${transactions} t on t.id=s.transaction_id
    where s.statement_id is not null and s.description like 'Transferencia · %'
      and t.status='booked' and t.amount_minor=s.amount_minor and t.booking_date=s.booking_date
      and not exists (select 1 from ${transactionLinks} where debit_id=t.id or credit_id=t.id)
  `);
  for (const row of rows) {
    const hashes = accountHashes(row.description);
    if (hashes.length !== 1) continue;
    const matches = owned.filter((a) => a.currency === row.currency && a.hash === hashes[0]);
    const account = matches[0];
    if (!account || matches.length !== 1 || account.id === row.account) continue;
    verified.add(row.id);
    if (!account.first || row.until < account.first)
      ownTransfers.set(row.id, { bank: account.bank });
  }
  return { ownTransfers, verified };
}

function transferText(text: string | null) {
  return /^(TRANSFERENCIA|TRASPASO|TRANSFER)\b/.test(normalize(text));
}

function evidence(pair: Pair) {
  const from = normalize(pair.debitParty);
  const to = normalize(pair.creditParty);
  const debit = normalize(pair.debitText) + ' ' + from;
  const credit = normalize(pair.creditText) + ' ' + to;
  if (
    /\bBIZUM\b/.test(
      [debit, credit, normalize(pair.debitBankText), normalize(pair.creditBankText)].join(' '),
    )
  )
    return;
  if (
    (pair.debitHash && accountHashes(pair.creditText).includes(pair.debitHash)) ||
    (pair.creditHash && accountHashes(pair.debitText).includes(pair.creditHash))
  )
    return 'iban';
  if (
    pair.marked &&
    transferText(pair.debitText) &&
    transferText(pair.creditText) &&
    !accountHashes(pair.debitText).length &&
    !accountHashes(pair.creditText).length
  )
    return 'marked';
  if (
    pair.creditBank === 'Revolut' &&
    /\bREVOLUT\b/.test(debit) &&
    /\b(TOP ?UP|RECARGA|ANADIR DINERO|DINERO ANADIDO)\b/.test(credit)
  )
    return 'top-up';
  if (from && from === to && /\b(TRANSFERENCIA|TRASPASO|TRANSFER)\b/.test(debit + ' ' + credit))
    return 'counterparty';
  if (pair.sameDay && pair.debitBank !== pair.creditBank) {
    const bank = ' ' + normalize(pair.debitBank) + ' ';
    const mentionsBank = (text: string | null) => (' ' + normalize(text) + ' ').includes(bank);
    if (!mentionsBank(pair.debitText) || !mentionsBank(pair.creditText)) return;
    const words = (name: string) => new Set(name.split(' ').filter((w) => /^\p{L}{3,}$/u.test(w)));
    if (words(from).intersection(words(to)).size >= 3) return 'counterparty';
  }
}

export function isOwnTopUp(bank: string, description: string | null) {
  return (
    process.env.REVOLUT_OWN_TOPUPS === 'true' &&
    bank === 'Revolut' &&
    /^(?:(?:APPLE PAY|GOOGLE PAY|CARD) )?TOP ?UP(?: BY\b|$)|^RECARGA(?: CON TARJETA\b|$)/.test(
      normalize(description),
    )
  );
}

function cardDebits(pairs: Pair[]) {
  const byCredit = Map.groupBy(pairs, (p) => p.creditId);
  const byDebit = Map.groupBy(pairs, (p) => p.debitId);
  const result = new Set<number>();
  // Only closed groups with equal counts can balance without picking arbitrary pairs.
  const groups = Map.groupBy(byDebit.values(), (matches) =>
    matches.map((p) => p.creditId).join(','),
  );
  for (const group of groups.values()) {
    const credits = group[0]!;
    if (
      credits.length === group.length &&
      credits.every((p) => byCredit.get(p.creditId)!.length === group.length)
    )
      for (const matches of group) result.add(matches[0]!.debitId);
  }
  return result;
}

export function reviewTransfers(db: Pick<Database, 'all'>) {
  const pairs = db.all<Pair>(sql`
    select d.id as debitId, c.id as creditId, d.details as debitText, c.details as creditText,
      d.party as debitParty, c.party as creditParty,
      d.bank_details as debitBankText, c.bank_details as creditBankText,
      a.iban_hash as debitHash, b.iban_hash as creditHash, bank.name as creditBank,
      source.name as debitBank, d.booking_date = c.booking_date as sameDay,
      d.booking_date as debitDate, c.booking_date as creditDate,
      (d.kind_override is 'transfer' or c.kind_override is 'transfer') as marked,
      (c.kind_override is not null or d.kind_override is not null
        or c.category_origin is 'manual' or d.category_origin is 'manual'
        or c.category_cleared or d.category_cleared) as manual
    from ${postingsWithDetails} d join ${postingsWithDetails} c
      on c.currency = d.currency and c.amount_minor = -d.amount_minor and d.account_id <> c.account_id
      and c.booking_date between date(d.booking_date, '-5 days') and date(d.booking_date, '+5 days')
    join ${accounts} a on a.id = d.account_id
    join ${accounts} b on b.id = c.account_id
    join ${banks} source on source.id = a.bank_id
    join ${banks} bank on bank.id = b.bank_id
    where d.status = 'booked' and c.status = 'booked' and d.amount_minor < 0
      and not c.bizum_confirmed and c.bank_code is not 'bizum'
      and not exists (select 1 from ${transactionLinks} where debit_id = d.id or credit_id = c.id)
    order by d.id,c.id
  `);
  const { ownTransfers, verified } = statementTransfers(db);
  const cards: Pair[] = [];
  const counts = new Map<number, number>();
  const suggestions = pairs.flatMap((pair) => {
    const reason = evidence(pair);
    if (!reason) return [];
    if (
      reason === 'top-up' &&
      !pair.manual &&
      pair.debitBank !== pair.creditBank &&
      isOwnTopUp(pair.creditBank, pair.creditText) &&
      /^(?:(?:TRANSACCION|PAGO|COMPRA) (?:CON )?)?(?:TARJETA|CARD PAYMENT) REVOLUT(?: \d+)?$/.test(
        normalize(pair.debitText),
      )
    )
      cards.push(pair);
    const { debitId, creditId } = pair;
    for (const id of [debitId, creditId]) counts.set(id, (counts.get(id) ?? 0) + 1);
    return [{ pair, reason }];
  });
  const pending = suggestions.flatMap(({ pair, reason }) => {
    const { debitId, creditId } = pair;
    const ambiguous = counts.get(debitId)! > 1 || counts.get(creditId)! > 1;
    if (
      reason === 'iban' &&
      !ambiguous &&
      !pair.manual &&
      (verified.has(debitId) || verified.has(creditId)) &&
      transferText(pair.debitText) &&
      transferText(pair.creditText) &&
      accountHashes(pair.debitText).every((h) => h === pair.creditHash) &&
      accountHashes(pair.creditText).every((h) => h === pair.debitHash)
    ) {
      ownTransfers.set(debitId, { bank: pair.creditBank, otherDate: pair.creditDate });
      ownTransfers.set(creditId, { bank: pair.debitBank, otherDate: pair.debitDate });
      return [];
    }
    return [{ debitId, creditId, reason, ambiguous }];
  });
  return { ownDebits: cardDebits(cards), suggestions: pending, ownTransfers };
}

function validId(id: number) {
  return Number.isSafeInteger(id) && id > 0;
}

export function linkTransactions(
  db: Pick<Database, 'insert'>,
  links: (typeof transactionLinks.$inferInsert)[],
) {
  if (
    !links.length ||
    links.some(
      ({ debitId, creditId, amountMinor }) =>
        !validId(debitId) ||
        !validId(creditId) ||
        !Number.isSafeInteger(amountMinor) ||
        amountMinor <= 0,
    )
  )
    throw new RangeError('Invalid transaction link');
  db.insert(transactionLinks).values(links).run();
}

export function unlinkTransactions(
  db: Pick<Database, 'delete'>,
  debitId: number,
  creditId: number,
) {
  if (!validId(debitId) || !validId(creditId)) throw new RangeError('Invalid transaction link');
  return db
    .delete(transactionLinks)
    .where(and(eq(transactionLinks.debitId, debitId), eq(transactionLinks.creditId, creditId)))
    .run().changes;
}

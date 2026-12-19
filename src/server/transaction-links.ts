import 'server-only';

import { and, eq, sql } from 'drizzle-orm';
import { digest } from './banking/consent';
import { normalize, postingsWithDetails } from './classification';
import type { openDatabase } from './database/client';
import { accounts, banks, transactionLinks } from './database/schema';

type Database = ReturnType<typeof openDatabase>;
type Pair = {
  debitId: number;
  creditId: number;
  debitText: string | null;
  creditText: string | null;
  debitParty: string | null;
  creditParty: string | null;
  debitHash: string | null;
  creditHash: string | null;
  debitBank: string;
  creditBank: string;
  sameDay: number;
};

function mentionsAccount(text: string | null, hash: string | null) {
  return (
    hash &&
    text
      ?.toUpperCase()
      .match(/\bES(?:\s*\d){22}\b/g)
      ?.some((iban) => digest(iban.replace(/\s/g, '')) === hash)
  );
}

function evidence(pair: Pair) {
  const from = normalize(pair.debitParty);
  const to = normalize(pair.creditParty);
  const debit = normalize(pair.debitText) + ' ' + from;
  const credit = normalize(pair.creditText) + ' ' + to;
  if (/\bBIZUM\b/.test(debit + ' ' + credit)) return;
  if (
    mentionsAccount(pair.creditText, pair.debitHash) ||
    mentionsAccount(pair.debitText, pair.creditHash)
  )
    return 'iban';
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

export function transferSuggestions(db: Pick<Database, 'all'>) {
  const pairs = db.all<Pair>(sql`
    select d.id as debitId, c.id as creditId, d.details as debitText, c.details as creditText,
      d.counterparty as debitParty, c.counterparty as creditParty,
      a.iban_hash as debitHash, b.iban_hash as creditHash, bank.name as creditBank,
      source.name as debitBank, d.booking_date = c.booking_date as sameDay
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
  const counts = new Map<number, number>();
  const suggestions = pairs.flatMap((pair) => {
    const reason = evidence(pair);
    if (!reason) return [];
    const { debitId, creditId } = pair;
    for (const id of [debitId, creditId]) counts.set(id, (counts.get(id) ?? 0) + 1);
    return [{ debitId, creditId, reason }];
  });
  return suggestions.map((pair) => ({
    ...pair,
    ambiguous: counts.get(pair.debitId)! > 1 || counts.get(pair.creditId)! > 1,
  }));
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

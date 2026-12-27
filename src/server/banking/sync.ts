import 'server-only';

import { and, eq, isNotNull, isNull, lte, min, or } from 'drizzle-orm';
import {
  accounts,
  accountConnections,
  balances,
  connections,
  transactionSources,
} from '../database/schema';
import { reconcile } from '../database/reconcile';
import { hasFinancialSchema } from '../database/client';
import { record, requireValid, type BankingClient } from './client';
import { active, closeLocal, digest, latest, type Database } from './consent';

const day = 86400000;
const dateOnly = (time: number) => new Date(time).toISOString().slice(0, 10);

export function minorUnits(value: unknown, currency: string) {
  const money = record(value);
  requireValid(
    money.currency === currency &&
      typeof money.amount === 'string' &&
      /^-?\d+(\.\d+)?$/.test(money.amount),
  );
  requireValid(Intl.supportedValuesOf('currency').includes(currency));
  const digits = new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions()
    .maximumFractionDigits!;
  const [whole, fraction = ''] = money.amount.split('.');
  requireValid(!/[1-9]/.test(fraction.slice(digits)));
  const amount = Number(whole + fraction.slice(0, digits).padEnd(digits, '0'));
  requireValid(Number.isSafeInteger(amount));
  return amount;
}

function text(value: unknown) {
  requireValid(value == null || typeof value === 'string');
  return value?.trim() || null;
}

function paymentCode(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const { code, sub_code, description } = record(value);
  if (
    [code, sub_code, description].some(
      (field) => typeof field === 'string' && /\bBIZUM\b/i.test(field),
    )
  )
    return 'bizum';
  if (typeof code !== 'string' || typeof sub_code !== 'string' || !code.trim() || !sub_code.trim())
    return null;
  return digest(JSON.stringify([code.trim(), sub_code.trim()]));
}

export function postings(rows: Record<string, unknown>[], currency: string) {
  const counts = new Map<string, number>();
  return rows.map((row) => {
    const debit = row.credit_debit_indicator === 'DBIT';
    const amount = minorUnits(row.transaction_amount, currency);
    requireValid(
      row.status === 'BOOK' && (debit || (row.credit_debit_indicator === 'CRDT' && amount >= 0)),
    );
    const amountMinor = debit ? -Math.abs(amount) : amount;
    const bookingDate = text(row.booking_date);
    const operationDate = text(row.transaction_date);
    requireValid(bookingDate && /^\d{4}-\d{2}-\d{2}$/.test(bookingDate));
    const party = debit ? row.creditor : row.debtor;
    const counterparty = party == null ? null : text(record(party).name);
    const details = [row.note, ...[row.remittance_information].flat()].map(text).filter(Boolean);
    const description = [...new Set(details)].join(' · ') || null;
    const reference = text(row.entry_reference);
    const group = bookingDate + '/' + amountMinor;
    const ordinal = (counts.get(group) ?? 0) + 1;
    if (!reference) counts.set(group, ordinal);
    const sourceKey = reference ? 'ref/' + digest(reference) : 'row/' + group + '/' + ordinal;
    return {
      currency,
      bookingDate,
      operationDate,
      amountMinor,
      status: 'booked' as const,
      description,
      counterparty,
      bankCode: debit ? null : paymentCode(row.bank_transaction_code),
      sourceKey,
    };
  });
}

type Posting = ReturnType<typeof postings>[number];
type Source = typeof transactionSources.$inferSelect;

function priorPostings(entries: Posting[], prior: Source[]) {
  const known = new Map(prior.map((s) => [s.sourceKey, s]));
  const matches = new Map<Posting, Source | null>();
  const anonymous = (row: Posting | Source) => row.sourceKey.startsWith('row/');
  const group = (row: Posting | Source) => row.bookingDate + '/' + row.amountMinor;
  const sameDetails = (a: Posting, b: Posting | Source) =>
    a.description === b.description &&
    a.counterparty === b.counterparty &&
    a.operationDate === b.operationDate;
  for (const entry of entries) {
    if (anonymous(entry)) continue;
    const source = known.get(entry.sourceKey);
    if (!source) continue;
    requireValid(group(entry) === group(source));
    matches.set(entry, source);
    known.delete(entry.sourceKey);
  }
  const covered = new Set(Array.from(matches.values(), (source) => source?.transactionId));
  const referenced = new Set<number>();
  const positional = new Set<number>();
  for (const source of prior) {
    if (source.transactionId)
      (anonymous(source) ? positional : referenced).add(source.transactionId);
  }
  const canGainReference = (s: Source) =>
    anonymous(s) && (!s.transactionId || !referenced.has(s.transactionId));
  const available = Map.groupBy(
    [...known.values()].filter((source) => {
      const id = source.transactionId;
      return !id || (!covered.has(id) && (anonymous(source) || !positional.has(id)));
    }),
    group,
  );
  for (const [key, rows] of Map.groupBy(
    entries.filter((e) => !matches.has(e)),
    group,
  )) {
    const sources = available.get(key) ?? [];
    const unused = new Set(sources);
    for (const entry of rows) {
      if (!entry.description && !entry.counterparty) continue;
      const candidates = sources.filter(
        (s) => (anonymous(entry) || canGainReference(s)) && sameDetails(entry, s),
      );
      if (candidates.length === 1 && rows.filter((r) => sameDetails(entry, r)).length === 1) {
        matches.set(entry, candidates[0]!);
        unused.delete(candidates[0]!);
      }
    }
    // Older imports numbered every posting, including those with a bank reference.
    const positions = [...unused].filter(anonymous).sort((a, b) => a.id - b.id);
    let ordinal = 0;
    for (const entry of rows) {
      if (!anonymous(entry) || matches.has(entry)) continue;
      const source = positions.shift();
      if (source) {
        matches.set(entry, source);
        unused.delete(source);
      } else {
        do {
          ordinal++;
          entry.sourceKey = 'row/' + key + '/' + ordinal;
        } while (known.has(entry.sourceKey));
      }
    }
    const hasReference = [...unused].some((s) => !anonymous(s));
    for (const entry of rows) {
      if (
        !matches.has(entry) &&
        (anonymous(entry) ? hasReference : positions.some(canGainReference))
      )
        matches.set(entry, null);
    }
  }
  return matches;
}

async function download(
  db: Database,
  client: BankingClient,
  account: { accountId: number; uid: string; currency: string; historyFrom: string | null },
  since: Date | null,
  older: boolean,
  until?: Date,
) {
  const { uid, currency, accountId } = account;
  let range;
  if (older) {
    const { first } = db
      .select({ first: min(transactionSources.bookingDate) })
      .from(transactionSources)
      .where(
        and(
          eq(transactionSources.accountId, accountId),
          isNotNull(transactionSources.connectionId),
        ),
      )
      .get()!;
    requireValid(since);
    const start = Math.min(
      first ? Date.parse(first) : since.getTime(),
      account.historyFrom ? Date.parse(account.historyFrom) : since.getTime(),
    );
    range = { date_from: dateOnly(start - 90 * day), date_to: dateOnly(start - day) };
  } else if (until) {
    range = {
      date_from: dateOnly(since ? since.getTime() - 7 * day : until.getTime() - 89 * day),
      date_to: dateOnly(until.getTime()),
    };
  } else if (since) range = { date_from: dateOnly(since.getTime() - 7 * day) };
  const snapshot = older
    ? []
    : (await client.balances(uid)).map((row) => {
        const kind = text(row.balance_type);
        requireValid(kind);
        const referenceDate = text(row.reference_date);
        if (referenceDate) {
          const time = Date.parse(referenceDate);
          requireValid(Number.isFinite(time) && dateOnly(time) === referenceDate);
        }
        return {
          kind,
          referenceDate,
          amountMinor: minorUnits(row.balance_amount, currency),
          currency,
          accountId,
        };
      });
  const entries = postings(await client.history(uid, range), currency);
  if (older && range?.date_to) {
    const { date_from, date_to } = range;
    requireValid(entries.every((e) => e.bookingDate >= date_from && e.bookingDate <= date_to));
  }
  return { snapshot, entries, accountId, historyFrom: older ? range?.date_from : undefined };
}

export async function sync(db: Database, client: BankingClient, bank: string, older = false) {
  requireValid(hasFinancialSchema(db));
  const connection = latest(db, bank);
  if (!connection?.sessionId || !active(connection)) return false;
  const { id, sessionId, syncedAt } = connection;
  requireValid(!older || (bank === 'Trade Republic' && syncedAt));
  const now = new Date();
  const claimed = db
    .update(connections)
    .set({ attemptedAt: now })
    .where(
      and(
        eq(connections.id, id),
        eq(connections.sessionId, sessionId),
        or(
          isNull(connections.attemptedAt),
          lte(connections.attemptedAt, new Date(now.getTime() - (older ? 60000 : day / 4))),
        ),
      ),
    )
    .run();
  if (!claimed.changes) return false;
  const session = await client.session(sessionId);
  if (['CANCELLED', 'CLOSED', 'EXPIRED', 'INVALID', 'REVOKED'].includes(String(session.status))) {
    closeLocal(db, id);
    return true;
  }
  requireValid(session.status === 'AUTHORIZED');
  const linked = db
    .select({
      accountId: accounts.id,
      uid: accountConnections.providerAccountId,
      currency: accounts.currency,
      historyFrom: accounts.historyFrom,
    })
    .from(accountConnections)
    .innerJoin(accounts, eq(accounts.id, accountConnections.accountId))
    .where(eq(accountConnections.connectionId, id))
    .all();
  requireValid(linked.length);
  const downloads: Awaited<ReturnType<typeof download>>[] = [];
  const until = bank === 'imagin' ? now : undefined;
  for (const account of linked)
    downloads.push(await download(db, client, account, syncedAt, older, until));
  db.transaction(
    (tx) => {
      const current = latest(db, bank);
      requireValid(
        current?.id === id && active(current) && current.attemptedAt?.getTime() === now.getTime(),
      );
      for (const { snapshot, entries, accountId, historyFrom } of downloads) {
        if (historyFrom)
          tx.update(accounts).set({ historyFrom }).where(eq(accounts.id, accountId)).run();
        for (const row of snapshot)
          tx.insert(balances)
            .values({ ...row, capturedAt: now })
            .run();
        const prior = tx
          .select()
          .from(transactionSources)
          .where(
            and(
              eq(transactionSources.accountId, accountId),
              isNotNull(transactionSources.connectionId),
            ),
          )
          .all();
        const matches = priorPostings(entries, prior);
        const link = reconcile(tx, accountId, entries, true);
        for (const posting of entries) {
          const { sourceKey, bankCode, ...row } = posting;
          const previous = matches.get(posting);
          if (previous) {
            const key = sourceKey.startsWith('ref/') ? sourceKey : previous.sourceKey;
            const code = bankCode === 'bizum' ? bankCode : (previous.bankCode ?? bankCode);
            if (key !== previous.sourceKey || code !== previous.bankCode)
              tx.update(transactionSources)
                .set({ sourceKey: key, bankCode: code })
                .where(eq(transactionSources.id, previous.id))
                .run();
            continue;
          }
          const entry = { ...row, accountId };
          const transactionId = previous === null ? null : link(entry).id;
          tx.insert(transactionSources)
            .values({ ...entry, transactionId, connectionId: id, sourceKey, bankCode })
            .run();
        }
      }
      if (!older) tx.update(connections).set({ syncedAt: now }).where(eq(connections.id, id)).run();
    },
    { behavior: 'immediate' },
  );
  return true;
}

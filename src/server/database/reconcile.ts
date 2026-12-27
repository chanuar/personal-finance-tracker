import 'server-only';

import { and, eq, isNull } from 'drizzle-orm';
import type { openDatabase } from './client.ts';
import { transactions, transactionSources } from './schema.ts';

type Tx = Parameters<Parameters<ReturnType<typeof openDatabase>['transaction']>[0]>[0];
type Posting = { bookingDate: string | null; amountMinor: number };
const group = (row: Posting) => row.bookingDate + '/' + row.amountMinor;

export function reconcile(tx: Tx, accountId: number, rows: Posting[], fromBank: boolean) {
  const counts = new Map<string, number>();
  for (const row of rows) counts.set(group(row), (counts.get(group(row)) ?? 0) + 1);
  const existing = tx
    .select()
    .from(transactionSources)
    .where(
      and(eq(transactionSources.accountId, accountId), eq(transactionSources.status, 'booked')),
    )
    .all();
  const groups = new Map<string, Map<string, (typeof existing)[number]>>();
  for (const source of existing) {
    const key = group(source);
    if (!counts.has(key)) continue;
    const sources = groups.get(key) ?? new Map();
    sources.set(
      (source.connectionId === null ? 'pdf/' : 'bank/') +
        (source.transactionId ?? source.sourceKey),
      source,
    );
    groups.set(key, sources);
  }
  const added = new Map<string, number>();
  return (entry: typeof transactions.$inferInsert & Posting) => {
    const key = group(entry);
    const sources = [...(groups.get(key)?.values() ?? [])];
    const opposite = sources.filter((s) => (s.connectionId === null) === fromBank);
    const processed = added.get(key) ?? 0;
    added.set(key, processed + 1);
    const same = sources.length - opposite.length + processed;
    if (opposite.length === 1 && same === 0 && counts.get(key) === 1) {
      const id = opposite[0]!.transactionId;
      if (id && entry.description)
        tx.update(transactions)
          .set({ description: entry.description })
          .where(and(eq(transactions.id, id), isNull(transactions.description)))
          .run();
      return { id, created: false };
    }
    if (same < opposite.length) return { id: null, created: false };
    return {
      id: tx.insert(transactions).values(entry).returning({ id: transactions.id }).get().id,
      created: true,
    };
  };
}

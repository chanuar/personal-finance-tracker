import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { openDatabase } from './database/client';
import { banks, accounts, transactions, transactionLinks } from './database/schema';
import { readSubscriptions, changeSubscription, type Change } from './subscriptions';
import { monthlySummary } from './monthly-summary';

vi.mock('server-only', () => ({}));
let db: ReturnType<typeof openDatabase>;
const read = () => readSubscriptions(db, 'EUR', '2025-03-02');
const change = (edit: Change) => changeSubscription(db, 'EUR', edit, '2025-03-02');
const plan = { name: 'Music', amountMinor: 1200, months: 1, anchor: '2025-02-15' };

function charge(description: string, bookingDate: string, amountMinor = -1200, accountId = 1) {
  return db
    .insert(transactions)
    .values({ description, bookingDate, amountMinor, accountId, currency: 'EUR', status: 'booked' })
    .returning({ id: transactions.id })
    .get().id;
}

beforeEach(() => {
  db = openDatabase(':memory:');
  migrate(db, { migrationsFolder: 'drizzle' });
  for (const [index, name] of ['Test A', 'Test B'].entries()) {
    db.insert(banks).values({ name, country: 'ES' }).run();
    db.insert(accounts)
      .values({ name: 'Card', bankId: index + 1, currency: 'EUR' })
      .run();
  }
});
afterEach(() => db.$client.close());

test('suggests regular charges with different payment references without changing spending', () => {
  charge('MUSIC ABC123XYZ', '2025-01-15', -1150);
  charge('MUSIC ZYX321ABC', '2025-02-17');
  const before = monthlySummary(db, '2025-02');
  const result = read();
  expect(result.annual).toBe(0);
  expect(result.suggestions).toMatchObject([
    { name: 'MUSIC', months: 1, amountMinor: 1200, previous: '2025-01-15' },
  ]);
  expect(JSON.stringify(result)).not.toContain('ABC');
  const ref = result.suggestions[0]!.ref;
  expect(change({ action: 'save', plan, ref })).toBe(true);
  expect(change({ action: 'save', plan, ref })).toBe(false);
  expect(read()).toMatchObject({
    suggestions: [],
    annual: 14400,
    items: [{ state: 'active', next: '2025-03-15' }],
  });
  expect(change({ action: 'save', plan: { ...plan, name: 'Cinema', months: 12 } })).toBe(true);
  expect(read().annual).toBe(15600);
  expect(readSubscriptions(db, 'USD').items).toHaveLength(0);
  expect(monthlySummary(db, '2025-02')).toEqual(before);
});

test('rejects stale edits, duplicate reactivations and repeated saves', () => {
  expect(change({ action: 'save', plan })).toBe(true);
  expect(change({ action: 'save', plan })).toBe(false);
  const ref = read().items[0]!.ref;
  expect(change({ action: 'save', plan: { ...plan, months: 3 }, ref })).toBe(true);
  expect(read().annual).toBe(4800);
  expect(change({ action: 'archive', ref })).toBe(false);
  expect(change({ action: 'archive', ref: read().items[0]!.ref })).toBe(true);
  expect(read().annual).toBe(0);
  const archived = read().items[0]!.ref;
  expect(change({ action: 'save', plan: { ...plan, months: 3 } })).toBe(true);
  expect(change({ action: 'restore', ref: archived })).toBe(false);
});

test('dismisses and restores suggestions, and rechecks evidence at confirmation', () => {
  charge('Movies', '2025-01-15');
  charge('Movies', '2025-02-15');
  const ref = read().suggestions[0]!.ref;
  expect(change({ action: 'dismiss', ref })).toBe(true);
  expect(read().suggestions).toHaveLength(0);
  expect(read().annual).toBe(0);
  expect(change({ action: 'restore', ref: read().items[0]!.ref })).toBe(true);
  expect(read().suggestions).toHaveLength(1);
  charge('Movies', '2025-02-16');
  expect(change({ action: 'save', ref, plan })).toBe(false);
});

test('ignores Bizum, linked transfers, stale pairs, variable prices and different banks', () => {
  for (const date of ['2025-01-15', '2025-02-15']) {
    charge('Bizum sample', date);
    charge('Market', date, date.includes('-01-') ? -900 : -1200);
    charge('Travel', date, -1200, date.includes('-01-') ? 1 : 2);
    const debitId = charge('Shared', date);
    const creditId = charge('Deposit', date, 1200, 2);
    db.insert(transactionLinks)
      .values({ kind: 'transfer', debitId, creditId, amountMinor: 1200 })
      .run();
  }
  charge('Old', '2024-08-01');
  charge('Old', '2024-09-01');
  expect(read().suggestions).toEqual([]);
});

test.each([
  ['2025-01-31', '2025-02-28', 1, '2025-03-31'],
  ['2025-01-31', '2025-03-01', 1, '2025-03-31'],
  ['2024-12-01', '2025-02-28', 3, '2025-06-01'],
] as const)('checks the calendar interval between %s and %s', (prior, last, months, next) => {
  charge('Music', prior);
  charge('Music', last);
  const candidate = read().suggestions[0]!;
  expect(candidate).toMatchObject({ previous: prior, last, months, anchor: prior });
  expect(change({ action: 'save', plan: candidate, ref: candidate.ref })).toBe(true);
  expect(read().items[0]?.next).toBe(next);
});

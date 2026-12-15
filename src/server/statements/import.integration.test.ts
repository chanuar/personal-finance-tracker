import { eq } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { openDatabase } from '../database/client';
import { accounts, statementImports, transactions, transactionSources } from '../database/schema';
import { importStatement } from './import';
import { StatementError } from './trade-republic';

vi.mock('server-only', () => ({}));

let db: ReturnType<typeof openDatabase>;
beforeEach(() => {
  db = openDatabase(':memory:');
  migrate(db, { migrationsFolder: 'drizzle' });
});
afterEach(() => db.$client.close());

const coffee = {
  bookingDate: '2026-03-02',
  amountMinor: -300,
  description: 'Coffee',
  balanceMinor: 9700,
};
const first = {
  ibanHash: 'a'.repeat(64),
  fileHash: '1'.repeat(64),
  start: '2026-03-01',
  end: '2026-03-02',
  rows: [
    { bookingDate: '2026-03-01', amountMinor: 10000, description: 'Deposit', balanceMinor: 10000 },
    coffee,
    { ...coffee, balanceMinor: 9400 },
  ],
};
const overlapping = {
  ...first,
  fileHash: '2'.repeat(64),
  start: '2026-03-02',
  end: '2026-03-03',
  rows: [...first.rows.slice(1), { ...coffee, bookingDate: '2026-03-03', balanceMinor: 9100 }],
};

test('repeating a file is a no-op, while identical purchases in different rows survive', () => {
  expect(importStatement(db, first)).toEqual({ duplicate: false, created: 3, matched: 0 });
  expect(importStatement(db, first)).toEqual({ duplicate: true, created: 0, matched: 0 });
  expect(db.select().from(transactions).all()).toHaveLength(3);
  expect(db.select().from(statementImports).all()).toHaveLength(1);
  expect(db.select().from(transactionSources).all()).toHaveLength(3);
});

test('overlapping periods share entries, preserve manual changes and retain both sources', () => {
  importStatement(db, first);
  db.update(transactions).set({ description: 'Edited' }).where(eq(transactions.id, 2)).run();
  expect(importStatement(db, overlapping)).toEqual({ duplicate: false, created: 1, matched: 2 });
  expect(db.select().from(transactions).all()).toHaveLength(4);
  expect(db.select().from(transactions).where(eq(transactions.id, 2)).get()?.description).toBe(
    'Edited',
  );
  expect(
    db.select().from(transactionSources).where(eq(transactionSources.transactionId, 2)).all(),
  ).toHaveLength(2);
  expect(importStatement(db, { ...first, fileHash: '3'.repeat(64) })).toEqual({
    duplicate: false,
    created: 0,
    matched: 3,
  });
});

test('rolls back the entire import when a previous row is missing from the overlap', () => {
  importStatement(db, first);
  const changed = {
    ...overlapping,
    rows: [coffee, { ...coffee, bookingDate: '2026-03-03', balanceMinor: 9400 }],
  };
  expect(() => importStatement(db, changed)).toThrow(StatementError);
  expect(db.select().from(statementImports).all()).toHaveLength(1);
  expect(db.select().from(transactionSources).all()).toHaveLength(3);
  expect(db.select().from(transactions).all()).toHaveLength(3);
  expect(importStatement(db, overlapping).created).toBe(1);
});

test('isolates identical transactions on different accounts', () => {
  importStatement(db, first);
  importStatement(db, { ...first, ibanHash: 'b'.repeat(64), fileHash: '4'.repeat(64) });
  expect(db.select().from(accounts).all()).toHaveLength(2);
  expect(db.select().from(transactions).all()).toHaveLength(6);
});

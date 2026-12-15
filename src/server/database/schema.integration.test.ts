import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { openDatabase } from './client';
import {
  accounts,
  banks,
  balances,
  connections,
  accountConnections,
  transactions,
  transactionSources,
  statementImports,
  transactionLinks,
  categories,
} from './schema';

vi.mock('server-only', () => ({}));

const migrations = { migrationsFolder: 'drizzle' };
const date = new Date('2026-03-01T10:00:00Z');
const purchase = {
  accountId: 1,
  currency: 'EUR',
  amountMinor: -6000,
  status: 'booked',
  bookingDate: '2026-03-01',
  operationDate: '2026-02-28',
} as const;
let db: ReturnType<typeof openDatabase>;

beforeEach(() => {
  db = openDatabase(':memory:');
  migrate(db, migrations);
  db.insert(banks)
    .values([
      { id: 1, country: 'ES', name: 'Bank A' },
      { id: 2, country: 'ES', name: 'Bank B' },
    ])
    .run();
  db.insert(accounts)
    .values([
      { id: 1, bankId: 1, name: 'Checking', currency: 'EUR' },
      { id: 2, bankId: 2, name: 'Savings', currency: 'EUR' },
      { id: 3, bankId: 2, name: 'Travel', currency: 'USD' },
    ])
    .run();
});

afterEach(() => db.$client.close());

test('migrates an existing file without losing data and can run twice', () => {
  const directory = mkdtempSync(join(tmpdir(), 'finance-migration-'));
  const existing = openDatabase(join(directory, 'existing.sqlite'));
  try {
    existing.$client.exec("CREATE TABLE marker (value TEXT); INSERT INTO marker VALUES ('keep')");
    migrate(existing, migrations);
    existing.insert(banks).values({ country: 'ES', name: 'Bank A' }).run();
    migrate(existing, migrations);
    expect(existing.$client.prepare('SELECT value FROM marker').get()).toEqual({ value: 'keep' });
    expect(existing.select().from(banks).all()).toHaveLength(1);
    expect(existing.$client.pragma('foreign_key_check')).toEqual([]);
    expect(existing.$client.pragma('integrity_check', { simple: true })).toBe('ok');
  } finally {
    existing.$client.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('keeps dated balances and rejects fractional, unsafe or mismatched amounts', () => {
  const snapshot = {
    accountId: 1,
    kind: 'booked',
    currency: 'EUR',
    amountMinor: 3400,
    capturedAt: date,
  };
  db.insert(balances)
    .values([
      snapshot,
      { ...snapshot, capturedAt: new Date(date.getTime() + 1000), amountMinor: 2800 },
    ])
    .run();
  expect(
    db
      .select()
      .from(balances)
      .orderBy(balances.capturedAt)
      .all()
      .map((row) => row.amountMinor),
  ).toEqual([3400, 2800]);
  for (const amountMinor of [1.01, Number.MAX_SAFE_INTEGER + 1]) {
    expect(() =>
      db
        .insert(transactions)
        .values({ ...purchase, amountMinor })
        .run(),
    ).toThrow(/minor_units/);
  }
  expect(() =>
    db
      .insert(transactions)
      .values({ ...purchase, currency: 'USD' })
      .run(),
  ).toThrow(/foreign key/i);
});

test('keeps operation and booking dates distinct and rejects impossible dates', () => {
  const pending = { ...purchase, bookingDate: null, status: 'pending' } as const;
  db.insert(transactions).values(pending).run();
  expect(() =>
    db
      .insert(transactions)
      .values({ ...purchase, bookingDate: null })
      .run(),
  ).toThrow(/posting_date/);
  expect(() =>
    db
      .insert(transactions)
      .values({ ...purchase, operationDate: '2026-02-29' })
      .run(),
  ).toThrow(/operation_date/);
  db.update(transactions).set({ status: 'booked', bookingDate: purchase.bookingDate }).run();
  expect(db.select().from(transactions).get()).toMatchObject(purchase);
});

test('reuses an account across consent renewals and rejects unrelated bank records', () => {
  db.insert(connections)
    .values([
      { id: 1, bankId: 1, validUntil: date },
      { id: 2, bankId: 1, validUntil: date },
    ])
    .run();
  const link = { bankId: 1, accountId: 1, connectionId: 1, providerAccountId: 'first' };
  db.insert(accountConnections)
    .values([link, { ...link, connectionId: 2, providerAccountId: 'renewed' }])
    .run();
  expect(() =>
    db
      .insert(accountConnections)
      .values({ ...link, accountId: 2, providerAccountId: 'other' })
      .run(),
  ).toThrow(/foreign key/i);
  const apiRow = { ...purchase, sourceKey: 'bank-row', connectionId: 1 };
  db.insert(transactionSources).values(apiRow).run();
  expect(() =>
    db
      .insert(transactionSources)
      .values({ ...apiRow, connectionId: 2 })
      .run(),
  ).toThrow(/unique/i);
  expect(db.select().from(transactionSources).get()?.transactionId).toBeNull();
});

test('attaches statement and bank evidence to one purchase without overwriting manual edits', () => {
  db.insert(categories).values({ id: 1, name: 'Lunch' }).run();
  const edited = {
    ...purchase,
    id: 1,
    note: 'Shared lunch',
    categoryOrigin: 'manual',
    categoryId: 1,
  } as const;
  db.insert(transactions).values(edited).run();
  db.insert(connections).values({ id: 1, bankId: 1, validUntil: date }).run();
  db.insert(accountConnections)
    .values({ bankId: 1, accountId: 1, connectionId: 1, providerAccountId: 'checking' })
    .run();
  const statement = { id: 1, accountId: 1, fileHash: 'a'.repeat(64), importedAt: date };
  db.insert(statementImports).values(statement).run();
  expect(() =>
    db
      .insert(statementImports)
      .values({ ...statement, id: 2 })
      .run(),
  ).toThrow(/unique/i);
  const row = {
    ...purchase,
    statementId: 1,
    sourceKey: 'page-1-row-1',
    transactionId: 1,
    description: 'Restaurant',
  };
  db.insert(transactionSources).values(row).run();
  db.insert(transactionSources)
    .values({ ...purchase, transactionId: 1, connectionId: 1, sourceKey: 'bank-1' })
    .run();
  db.update(transactionSources)
    .set({ description: 'Card purchase' })
    .where(eq(transactionSources.sourceKey, 'bank-1'))
    .run();
  expect(db.select().from(transactions).all()).toMatchObject([edited]);
  expect(db.select().from(transactionSources).all()).toHaveLength(2);
  expect(() => db.insert(transactionSources).values(row).run()).toThrow(/unique/i);
  expect(() =>
    db
      .insert(transactionSources)
      .values({ ...row, sourceKey: 'wrong-source', connectionId: 1 })
      .run(),
  ).toThrow(/one_source/);
  expect(() =>
    db
      .insert(transactionSources)
      .values({ ...row, sourceKey: 'wrong-account', accountId: 2 })
      .run(),
  ).toThrow(/foreign key/i);
  db.insert(transactions)
    .values({ ...purchase, id: 2 })
    .run();
  db.insert(transactionSources)
    .values({ ...row, sourceKey: 'page-1-row-2', transactionId: 2 })
    .run();
  expect(db.select().from(transactions).all()).toHaveLength(2);
});

test('only pairs full booked transfers between different accounts in the same currency', () => {
  const credit = { ...purchase, amountMinor: 6000, accountId: 2 };
  db.insert(transactions)
    .values([
      { ...purchase, id: 1 },
      { ...credit, id: 2 },
      { ...credit, id: 3, accountId: 1 },
      { ...credit, id: 4, status: 'pending' },
      { ...credit, id: 5, accountId: 3, currency: 'USD' },
      { ...credit, id: 6, amountMinor: 5999 },
      { ...purchase, id: 7 },
    ])
    .run();
  const link = { kind: 'transfer', debitId: 1, creditId: 2, amountMinor: 6000 } as const;
  for (const creditId of [3, 4, 5, 6, 7]) {
    expect(() =>
      db
        .insert(transactionLinks)
        .values({ ...link, creditId })
        .run(),
    ).toThrow(/incompatible/i);
  }
  db.insert(transactionLinks).values(link).run();
  expect(() =>
    db
      .insert(transactionLinks)
      .values({ ...link, debitId: 7 })
      .run(),
  ).toThrow(/exceeds/);
  expect(() =>
    db.update(transactions).set({ status: 'cancelled' }).where(eq(transactions.id, 1)).run(),
  ).toThrow(/unlink/i);
  expect(() =>
    db.$client.exec(
      "INSERT OR REPLACE INTO transactions (id,account_id,currency,amount_minor,booking_date,status) VALUES (1,1,'EUR',-1,'2026-03-01','booked')",
    ),
  ).toThrow(/replace/i);
  expect(db.select().from(transactionLinks).all()).toEqual([link]);
});

test('allocates several partial repayments without overspending the debit or reusing the credit', () => {
  const credit = { ...purchase, amountMinor: 3000, accountId: 2 };
  db.insert(transactions)
    .values([
      { ...purchase, id: 1 },
      { ...credit, id: 2 },
      { ...credit, id: 3 },
      { ...credit, id: 4 },
      { ...purchase, id: 5 },
    ])
    .run();
  const repayment = { debitId: 1, creditId: 2, amountMinor: 3000, kind: 'reimbursement' } as const;
  db.insert(transactionLinks)
    .values([repayment, { ...repayment, creditId: 3, amountMinor: 1500 }])
    .run();
  expect(() =>
    db
      .insert(transactionLinks)
      .values({ ...repayment, creditId: 4 })
      .run(),
  ).toThrow(/exceeds/);
  expect(() =>
    db
      .insert(transactionLinks)
      .values({ ...repayment, debitId: 5 })
      .run(),
  ).toThrow(/exceeds/);
  expect(() => db.update(transactionLinks).set({ amountMinor: 1 }).run()).toThrow(/recreate/);
  const allocated = db
    .select()
    .from(transactionLinks)
    .all()
    .reduce((sum, link) => sum + link.amountMinor, 0);
  expect(-purchase.amountMinor - allocated).toBe(1500);
});

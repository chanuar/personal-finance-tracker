import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { digest } from './banking/consent';
import { openDatabase } from './database/client';
import { accounts, banks, transactionLinks, transactions } from './database/schema';
import { monthlySummary } from './monthly-summary';
import { linkTransactions, transferSuggestions, unlinkTransactions } from './transaction-links';

vi.mock('server-only', () => ({}));

let db: ReturnType<typeof openDatabase>;

beforeEach(() => {
  db = openDatabase(':memory:');
  migrate(db, { migrationsFolder: 'drizzle' });
  db.insert(banks).values({ country: 'ES', name: 'Test' }).run();
  db.insert(accounts)
    .values([
      { id: 1, bankId: 1, name: 'Checking', currency: 'EUR' },
      { id: 2, bankId: 1, name: 'Card', currency: 'EUR' },
      { id: 3, bankId: 1, name: 'Travel', currency: 'USD' },
    ])
    .run();
});

afterEach(() => db.$client.close());

const entry = {
  accountId: 1,
  currency: 'EUR',
  bookingDate: '2026-12-31',
  status: 'booked',
} as const;

test('excludes both sides of confirmed transfers across years and keeps unrelated equal amounts', () => {
  db.insert(transactions)
    .values([
      { ...entry, id: 1, amountMinor: -5000 },
      { ...entry, id: 2, accountId: 2, amountMinor: 5000, bookingDate: '2027-01-01' },
      { ...entry, id: 3, amountMinor: -5000 },
      { ...entry, id: 4, accountId: 2, amountMinor: 5000 },
    ])
    .run();
  db.insert(transactionLinks)
    .values({ debitId: 1, creditId: 2, amountMinor: 5000, kind: 'transfer' })
    .run();
  expect(monthlySummary(db, '2026-12')).toEqual([
    { currency: 'EUR', incomeMinor: 5000, expensesMinor: 5000, savingsMinor: 0 },
  ]);
  expect(monthlySummary(db, '2027-01')).toEqual([
    { currency: 'EUR', incomeMinor: 0, expensesMinor: 0, savingsMinor: 0 },
  ]);
});

test('applies several repayments to the original meal and counts only the unallocated credit as income', () => {
  db.insert(transactions)
    .values([
      { ...entry, id: 1, amountMinor: -6000 },
      { ...entry, id: 2, accountId: 2, amountMinor: 2000 },
      { ...entry, id: 3, amountMinor: 2500, bookingDate: '2027-01-01' },
      { ...entry, id: 4, amountMinor: -1200, description: 'Bizum', bookingDate: '2027-01-01' },
    ])
    .run();
  db.insert(transactionLinks)
    .values([
      { debitId: 1, creditId: 2, amountMinor: 2000, kind: 'reimbursement' },
      { debitId: 1, creditId: 3, amountMinor: 2000, kind: 'reimbursement' },
    ])
    .run();
  expect(monthlySummary(db, '2026-12')).toEqual([
    { currency: 'EUR', incomeMinor: 0, expensesMinor: 2000, savingsMinor: -2000 },
  ]);
  expect(monthlySummary(db, '2027-01')).toEqual([
    { currency: 'EUR', incomeMinor: 500, expensesMinor: 1200, savingsMinor: -700 },
  ]);
});

test('isolates currencies and counts only booked entries by booking date', () => {
  db.insert(transactions)
    .values([
      { ...entry, amountMinor: 10000, bookingDate: '2026-12-01', operationDate: '2026-11-30' },
      { ...entry, accountId: 2, amountMinor: -1500 },
      { ...entry, accountId: 3, currency: 'USD', amountMinor: -900 },
      { ...entry, amountMinor: 800, status: 'pending' },
      { ...entry, amountMinor: -400, status: 'cancelled' },
    ])
    .run();
  expect(monthlySummary(db, '2026-11')).toEqual([]);
  expect(monthlySummary(db, '2026-12')).toEqual([
    { currency: 'EUR', incomeMinor: 10000, expensesMinor: 1500, savingsMinor: 8500 },
    { currency: 'USD', incomeMinor: 0, expensesMinor: 900, savingsMinor: -900 },
  ]);
});

test('rejects invalid months and totals that lose precision', () => {
  expect(() => monthlySummary(db, '2026-13')).toThrow(RangeError);
  db.insert(transactions)
    .values([
      { ...entry, amountMinor: Number.MAX_SAFE_INTEGER },
      { ...entry, amountMinor: 1 },
    ])
    .run();
  expect(() => monthlySummary(db, '2026-12')).toThrow(RangeError);
});

test('suggests cross-month top-ups, flags repeated amounts and excludes only confirmed pairs', () => {
  db.insert(banks).values({ id: 2, country: 'ES', name: 'Revolut' }).run();
  db.insert(accounts).values({ id: 4, bankId: 2, name: 'Wallet', currency: 'EUR' }).run();
  const debit = { ...entry, amountMinor: -2500, description: 'Tarjeta · Revolut' };
  const credit = {
    ...entry,
    amountMinor: 2500,
    accountId: 4,
    bookingDate: '2027-01-02',
    description: 'Top-up',
  };
  db.insert(transactions)
    .values([
      debit,
      credit,
      { ...debit, description: null },
      debit,
      { ...credit, bookingDate: '2027-01-06' },
      { ...credit, description: 'Bizum recarga' },
      { ...credit, status: 'pending' },
    ])
    .run();
  expect(transferSuggestions(db)).toEqual([
    { debitId: 1, creditId: 2, reason: 'top-up', ambiguous: true },
    { debitId: 4, creditId: 2, reason: 'top-up', ambiguous: true },
  ]);
  expect(monthlySummary(db, '2026-12')[0]?.expensesMinor).toBe(7500);
  linkTransactions(db, [{ debitId: 1, creditId: 2, amountMinor: 2500, kind: 'transfer' }]);
  expect(transferSuggestions(db)).toEqual([]);
  expect(monthlySummary(db, '2026-12')[0]?.expensesMinor).toBe(5000);
  expect(monthlySummary(db, '2027-01')[0]?.incomeMinor).toBe(5000);
  expect(unlinkTransactions(db, 1, 2)).toBe(1);
  expect(monthlySummary(db, '2026-12')[0]?.expensesMinor).toBe(7500);
});

test('requires further evidence than amounts and returns no account details', () => {
  const iban = 'ES' + '0'.repeat(22);
  db.insert(accounts)
    .values({ id: 4, bankId: 1, currency: 'EUR', name: 'Other', ibanHash: digest(iban) })
    .run();
  db.insert(transactions)
    .values([
      { ...entry, amountMinor: -100, accountId: 4 },
      { ...entry, amountMinor: 100, description: 'Transferencia · ' + iban },
      { ...entry, amountMinor: 100, description: 'Transferencia' },
      { ...entry, amountMinor: 100, description: 'Transferencia · ' + iban, accountId: 4 },
      {
        ...entry,
        amountMinor: 100,
        description: 'Transferencia · ' + iban,
        accountId: 3,
        currency: 'USD',
      },
    ])
    .run();
  expect(transferSuggestions(db)).toEqual([
    { debitId: 1, creditId: 2, reason: 'iban', ambiguous: false },
  ]);
});

test('requires a common source bank and date before suggesting partial name matches', () => {
  db.insert(banks).values({ id: 2, country: 'ES', name: 'Other' }).run();
  db.insert(accounts).values({ id: 4, bankId: 2, name: 'Wallet', currency: 'EUR' }).run();
  const credit = {
    ...entry,
    accountId: 4,
    amountMinor: 700,
    description: 'From Test',
    counterparty: 'Prueba Única Titular',
  };
  db.insert(transactions)
    .values([
      {
        ...entry,
        amountMinor: -700,
        description: 'Test payment',
        counterparty: 'Titular Ejemplo Prueba Unica',
      },
      credit,
      { ...credit, description: 'From another bank' },
      { ...credit, counterparty: 'Prueba Única Otro' },
      { ...credit, bookingDate: '2027-01-01' },
      { ...credit, description: 'Bizum Test' },
    ])
    .run();
  expect(transferSuggestions(db)).toEqual([
    { debitId: 1, creditId: 2, reason: 'counterparty', ambiguous: false },
  ]);
});

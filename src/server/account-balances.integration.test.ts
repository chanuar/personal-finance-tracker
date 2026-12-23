import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { openDatabase } from './database/client';
import { accounts, balances, banks, transactions } from './database/schema';
import { importStatement } from './statements/import';
import { dashboard } from './dashboard';

vi.mock('server-only', () => ({}));

let db: ReturnType<typeof openDatabase>;
beforeEach(() => {
  db = openDatabase(':memory:');
  migrate(db, { migrationsFolder: 'drizzle' });
});
afterEach(() => db.$client.close());

const currency = 'EUR';
function capture(
  accountId: number,
  day: string,
  kind: string,
  amountMinor: number,
  unit = currency,
) {
  db.insert(balances)
    .values({
      accountId,
      currency: unit,
      capturedAt: new Date(day + 'T12:00:00'),
      kind,
      amountMinor,
    })
    .run();
}

test('selects one observed balance per account and keeps snapshot-only months out of cash reports', () => {
  db.insert(banks).values({ country: 'ES', name: 'Bank' }).run();
  db.insert(accounts)
    .values(
      [currency, currency, 'USD'].map((unit) => ({ bankId: 1, currency: unit, name: 'Private' })),
    )
    .run();
  db.insert(transactions)
    .values({
      accountId: 1,
      currency,
      amountMinor: 200,
      bookingDate: '2024-01-03',
      status: 'booked',
    })
    .run();
  capture(1, '2024-01-03', 'CLBD', 900);
  capture(1, '2024-03-03', 'CLBD', 900);
  capture(1, '2024-03-05', 'CLBD', 300);
  capture(1, '2024-03-05', 'ITAV', 100);
  capture(1, '2024-03-05', 'FWAV', 999);
  capture(2, '2024-03-04', 'ITAV', -300);
  capture(3, '2024-03-04', 'ITAV', 1200, 'USD');
  expect(dashboard(db)?.months).toEqual(['2024-01']);
  expect(dashboard(db)?.holdings).toBeUndefined();
  const report = dashboard(db, undefined, currency, true)!;
  expect(report.months).toEqual(['2024-03', '2024-01']);
  expect(report.rows).toEqual([]);
  expect(report.totals.cashFlowMinor).toBe(0);
  expect(report.holdings).toEqual([
    {
      bank: 'Bank',
      series: { '2024-03': { amount: 0, date: '2024-03-04', source: 'mixed', observed: true } },
    },
  ]);
});

test('uses the last running statement balance in numeric order and switches to a newer bank observation', () => {
  const statement = {
    ibanHash: 'b'.repeat(64),
    fileHash: 'a'.repeat(64),
    start: '2024-01-01',
    end: '2024-02-02',
    rows: Array.from({ length: 11 }, (_, i) => ({
      bookingDate: i < 10 ? '2024-01-09' : '2024-02-02',
      description: 'Deposit',
      amountMinor: 100,
      balanceMinor: 100 * (i + 1),
    })),
  };
  importStatement(db, statement);
  importStatement(db, { ...statement, fileHash: 'c'.repeat(64) });
  capture(1, '2024-01-03', 'OTHR', 100);
  capture(1, '2024-02-03', 'OTHR', 1500);
  expect(dashboard(db, undefined, currency, true)?.holdings).toEqual([
    {
      bank: 'Trade Republic',
      series: {
        '2024-01': { source: 'statement', amount: 1000, date: '2024-01-09' },
        '2024-02': { source: 'bank', amount: 1500, date: '2024-02-03', observed: true },
      },
    },
  ]);
});

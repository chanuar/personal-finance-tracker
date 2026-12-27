import { eq } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { digest } from './banking/consent';
import { dashboard, editOwnership, editLink, evolution } from './dashboard';
import { openDatabase } from './database/client';
import { accounts, banks, transactionLinks, transactions } from './database/schema';
import { monthlyEntries } from './monthly-summary';
import { importStatement } from './statements/import';

vi.mock('server-only', () => ({}));

let db: ReturnType<typeof openDatabase>;
const iban = 'ES' + '1'.repeat(22);
const other = 'ES' + '2'.repeat(22);
const transfer = 'Transferencia · ' + iban;
const booked = {
  accountId: 1,
  currency: 'EUR',
  status: 'booked',
  bookingDate: '2027-01-15',
} as const;

beforeEach(() => {
  db = openDatabase(':memory:');
  migrate(db, { migrationsFolder: 'drizzle' });
  db.insert(banks).values({ country: 'ES', name: 'Test' }).run();
  db.insert(accounts)
    .values({ bankId: 1, currency: 'EUR', name: 'Test', ibanHash: digest(iban) })
    .run();
});

afterEach(() => db.$client.close());

function statement(...items: [number, string][]) {
  let balance = 10000;
  const bookingDate = '2026-12-31';
  importStatement(db, {
    start: bookingDate,
    end: bookingDate,
    fileHash: 'b'.repeat(64),
    ibanHash: digest(other),
    rows: items.map(([amountMinor, description]) => ({
      bookingDate,
      amountMinor,
      description,
      balanceMinor: (balance += amountMinor),
    })),
  });
}

test('recognizes both directions before the other account history without changing the ledger', () => {
  db.insert(transactions)
    .values({ ...booked, amountMinor: 75 })
    .run();
  statement(
    [400, transfer],
    [-125, 'Transferencia · ' + iban.match(/.{1,4}/g)!.join(' ')],
    [-50, 'Coffee'],
  );
  const before = db.select().from(transactions).all();
  const report = dashboard(db, '2026-12')!;
  expect(report.rows.map((r) => r.amount)).toEqual([-50, -125, 400]);
  expect(report.rows.slice(1)).toMatchObject([
    { kind: 'transfer', spend: 0, flow: 0, links: [] },
    { kind: 'transfer', income: 0, flow: 0, links: [] },
  ]);
  const totals = { expensesMinor: 50, incomeMinor: 0, cashFlowMinor: -50, savingsMinor: -50 };
  expect(report.totals).toMatchObject(totals);
  expect(evolution(db, 'EUR')[0]).toMatchObject(totals);
  expect(report.rows[1]!.ownTransfer).toEqual({ bank: 'Test' });
  expect(JSON.stringify(report)).not.toContain(iban);
  expect(JSON.stringify(report)).not.toContain(digest(iban));
  expect(db.select().from(transactionLinks).all()).toEqual([]);
  expect(db.select().from(transactions).all()).toEqual(before);
});

test('respects manual decisions and account currency even without a second history', () => {
  statement([400, transfer], [-125, transfer], [200, transfer], [-75, transfer]);
  db.update(transactions).set({ kindOverride: 'income' }).where(eq(transactions.id, 1)).run();
  db.update(transactions).set({ categoryCleared: true }).where(eq(transactions.id, 2)).run();
  db.update(transactions).set({ bizumConfirmed: true }).where(eq(transactions.id, 3)).run();
  expect(monthlyEntries(db, null).map((e) => e.kind)).toEqual([
    'income',
    'expense',
    'income',
    'transfer',
  ]);
  db.update(accounts).set({ currency: 'USD' }).where(eq(accounts.id, 1)).run();
  expect(monthlyEntries(db, null).some((e) => e.kind === 'transfer')).toBe(false);
});

test('remembers a one-sided transfer and allows undo without changing the source', () => {
  statement([-475, 'Transferencia · Example'], [350, 'Bizum'], [200, 'Transferencia · Other']);
  const report = () => dashboard(db, '2026-12')!;
  const before = report();
  const edit = {
    action: 'ownership' as const,
    month: before.month,
    entry: before.rows[2]!.ref,
    own: true,
  };
  expect(editOwnership(db, { ...edit, entry: before.rows[1]!.ref })).toBe(false);
  expect(editOwnership(db, edit)).toBe(true);
  expect(editOwnership(db, edit)).toBe(false);
  const updated = report();
  expect(updated.rows[2]).toMatchObject({
    kind: 'transfer',
    manualTransfer: true,
    amount: -475,
    links: [],
  });
  expect(updated.totals).toMatchObject({ incomeMinor: 550, expensesMinor: 0, cashFlowMinor: 550 });
  expect(editOwnership(db, { ...edit, entry: updated.rows[2]!.ref, own: false })).toBe(true);
  expect(report()).toEqual(before);
});

test('suggests a later transfer for a marked debit but never a same-price purchase', () => {
  statement([-475, 'Transferencia · Example']);
  const before = dashboard(db)!;
  expect(
    editOwnership(db, {
      action: 'ownership',
      month: before.month,
      entry: before.rows[0]!.ref,
      own: true,
    }),
  ).toBe(true);
  db.insert(transactions)
    .values([
      {
        ...booked,
        bookingDate: '2027-01-02',
        amountMinor: 475,
        description: 'Transferencia recibida',
      },
      { ...booked, bookingDate: '2027-01-02', amountMinor: 475, description: 'Payment' },
    ])
    .run();
  const after = dashboard(db)!;
  const [unrelated, credit] = after.rows;
  expect(unrelated!.transfer).toBeUndefined();
  expect(credit!.transfer).toBeDefined();
  const edit = {
    action: 'transfer' as const,
    month: after.month,
    purchaseMonth: before.month,
    credit: credit!.ref,
    debit: credit!.transfer!.ref,
    amount: 475,
  };
  expect(editLink(db, edit)).toBe(true);
  expect(dashboard(db)!.totals.incomeMinor).toBe(475);
  const target = dashboard(db)!.rows[1]!;
  expect(
    editLink(db, {
      ...edit,
      action: 'unlink',
      credit: target.ref,
      debit: target.links[0]!.otherRef!,
    }),
  ).toBe(true);
  expect(dashboard(db, before.month)!.rows[0]).toMatchObject({
    kind: 'transfer',
    manualTransfer: true,
    links: [],
  });
});

test('recognizes a unique opposite transfer across months and reopens ties for review', () => {
  statement([-415, transfer]);
  const incoming = {
    ...booked,
    amountMinor: 415,
    description: 'Transferencia recibida',
    bookingDate: '2027-01-03',
  };
  db.insert(transactions).values(incoming).run();
  expect(monthlyEntries(db, null)).toMatchObject([
    { kind: 'transfer', ownTransfer: { bank: 'Test', otherDate: '2027-01-03' } },
    { kind: 'transfer', ownTransfer: { bank: 'Trade Republic', otherDate: '2026-12-31' } },
  ]);
  expect(
    evolution(db, 'EUR').every((m) => !m.incomeMinor && !m.expensesMinor && !m.cashFlowMinor),
  ).toBe(true);
  expect(db.select().from(transactionLinks).all()).toHaveLength(0);
  db.insert(transactions).values(incoming).run();
  expect(dashboard(db, '2026-12', 'EUR', true)!.pairs).toHaveLength(2);
  expect(monthlyEntries(db, null).some((e) => e.kind === 'transfer')).toBe(false);
});

test.each(['Coffee', 'Transferencia · ES' + '3'.repeat(22), 'Transferencia Bizum'])(
  'never auto-pairs an unrelated or conflicting entry (%s)',
  (description) => {
    statement([500, transfer]);
    db.insert(transactions)
      .values({ ...booked, amountMinor: -500, description, bookingDate: '2027-01-02' })
      .run();
    expect(monthlyEntries(db, null).some((e) => e.kind === 'transfer')).toBe(false);
  },
);

test('rejects self references, multiple accounts, third parties, free text and Bizum', () => {
  statement(
    [100, 'Transferencia · ' + other],
    [-200, transfer + ' ' + other],
    [-300, 'Transferencia · ES' + '3'.repeat(22)],
    [-400, 'Compra · ' + iban],
    [500, transfer + ' Bizum'],
  );
  expect(monthlyEntries(db, null).some((e) => e.kind === 'transfer')).toBe(false);
  expect(dashboard(db)!.totals).toMatchObject({ incomeMinor: 600, expensesMinor: 900 });
});

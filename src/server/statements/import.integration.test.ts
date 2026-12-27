import { eq } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { openDatabase } from '../database/client';
import {
  accounts,
  accountConnections,
  banks,
  connections,
  statementImports,
  transactions,
  transactionSources,
} from '../database/schema';
import { dashboard, editLink, editSource } from '../dashboard';
import { reconcile } from '../database/reconcile';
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

test('accepts PDF spacing differences without rewriting either source', () => {
  importStatement(db, first);
  const spaced = {
    ...overlapping,
    rows: [{ ...coffee, description: 'Cof fee' }, ...overlapping.rows.slice(1)],
  };
  expect(importStatement(db, spaced)).toMatchObject({ created: 1, matched: 2 });
  expect(importStatement(db, spaced).duplicate).toBe(true);
  expect(
    db
      .select()
      .from(transactionSources)
      .where(eq(transactionSources.transactionId, 2))
      .all()
      .map((source) => source.description),
  ).toEqual(['Coffee', 'Cof fee']);
});

test.each([{ description: 'Coffee 2' }, { amountMinor: -301 }])(
  'rejects changed overlapping details %o',
  (change) => {
    importStatement(db, first);
    const rows = [{ ...coffee, ...change }, ...overlapping.rows.slice(1)];
    expect(() => importStatement(db, { ...overlapping, rows })).toThrow(StatementError);
    expect(db.select().from(statementImports).all()).toHaveLength(1);
  },
);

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

test('links a unique bank entry and leaves repeated purchases for review across PDFs', () => {
  db.insert(banks).values({ country: 'ES', name: 'Trade Republic' }).run();
  db.insert(accounts)
    .values({ bankId: 1, name: 'Checking', ibanHash: first.ibanHash, currency: 'EUR' })
    .run();
  db.insert(connections).values({ bankId: 1, validUntil: new Date() }).run();
  db.insert(accountConnections)
    .values({ accountId: 1, connectionId: 1, bankId: 1, providerAccountId: 'test' })
    .run();
  for (const { bookingDate, amountMinor } of first.rows) {
    const entry = {
      accountId: 1,
      currency: 'EUR',
      bookingDate,
      amountMinor,
      status: 'booked',
    } as const;
    const transactionId = db.insert(transactions).values(entry).returning().get().id;
    db.insert(transactionSources)
      .values({ ...entry, transactionId, sourceKey: String(transactionId), connectionId: 1 })
      .run();
  }
  expect(importStatement(db, first)).toMatchObject({ created: 0, matched: 1, pending: 2 });
  expect(importStatement(db, overlapping)).toMatchObject({ created: 1, matched: 0, pending: 2 });
  const entries = db.select().from(transactions).all();
  expect(entries).toHaveLength(4);
  expect(entries[0]?.description).toBe('Deposit');
  expect(entries[1]?.description).toBeNull();
  const review = () => dashboard(db, first.start.slice(0, 7), 'EUR', true)!;
  const { pending, rows, totals } = review();
  expect(pending?.map((source) => source.ordinal)).toEqual([1, 2]);
  expect(pending![0]!.indices).toHaveLength(2);
  const edit = {
    action: 'match' as const,
    source: pending![0]!.ref,
    month: '2026-03',
    entry: rows[pending![0]!.indices[0]!]!.ref,
  };
  expect(editSource(db, { ...edit, entry: rows[0]!.ref })).toBe(false);
  expect(editSource(db, edit)).toBe(true);
  expect(editSource(db, edit)).toBe(false);
  expect(review().pending).toHaveLength(1);
  expect(review().pending![0]!.indices).toHaveLength(1);
  expect(review().totals).toMatchObject({
    expensesMinor: totals.expensesMinor,
    cashFlowMinor: totals.cashFlowMinor,
    spendingByCategory: expect.arrayContaining([{ amountMinor: 600, category: 'Restauración' }]),
  });
  expect(
    db
      .select()
      .from(transactionSources)
      .all()
      .filter((s) => !s.transactionId),
  ).toHaveLength(2);
});

test.each([true, false])(
  'rejects additions in a closed period in either order (%s)',
  (shortFirst) => {
    const full = { ...first, end: '2026-03-03' };
    const short = { ...full, fileHash: '5'.repeat(64), rows: full.rows.slice(0, 1) };
    importStatement(db, shortFirst ? short : full);
    expect(() => importStatement(db, shortFirst ? full : short)).toThrow(StatementError);
    expect(db.select().from(statementImports).all()).toHaveLength(1);
  },
);

test.each([true, false])('checks balances across quiet overlapping days (%s)', (earlyFirst) => {
  const early = { ...first, end: '2026-03-04' };
  const late = {
    ...overlapping,
    start: '2026-03-03',
    end: '2026-03-06',
    rows: [{ ...coffee, bookingDate: '2026-03-06', balanceMinor: 9200 }],
  };
  importStatement(db, earlyFirst ? early : late);
  expect(() => importStatement(db, earlyFirst ? late : early)).toThrow(StatementError);
  if (earlyFirst) {
    late.rows[0]!.balanceMinor = 9100;
    expect(importStatement(db, late).created).toBe(1);
  }
});

test.each([true, false])('keeps Bizum evidence and undo when PDF arrives first: %s', (pdfFirst) => {
  const bookingDate = coffee.bookingDate;
  const statement = {
    ...first,
    rows: [{ ...coffee, amountMinor: 300, description: 'Transferencia', balanceMinor: 10000 }],
  };
  db.insert(banks).values({ country: 'ES', name: 'Trade Republic' }).run();
  db.insert(accounts)
    .values({ bankId: 1, name: 'Test', currency: 'EUR', ibanHash: first.ibanHash })
    .run();
  db.insert(connections).values({ bankId: 1, validUntil: new Date() }).run();
  db.insert(accountConnections)
    .values({ accountId: 1, bankId: 1, connectionId: 1, providerAccountId: 'test' })
    .run();
  if (pdfFirst) importStatement(db, statement);
  const credit = {
    accountId: 1,
    currency: 'EUR',
    bookingDate,
    amountMinor: 300,
    description: 'Bizum',
    counterparty: 'Example Person',
    status: 'booked',
  } as const;
  db.transaction((tx) => {
    const { id } = reconcile(tx, 1, [credit], true)(credit);
    tx.insert(transactionSources)
      .values({ ...credit, transactionId: id, connectionId: 1, sourceKey: 'test' })
      .run();
  });
  db.insert(transactions)
    .values({ ...credit, amountMinor: -400, counterparty: null, description: 'Cafe' })
    .run();
  function edit(action: 'reimburse' | 'unlink') {
    const [debit, incoming] = dashboard(db)!.rows;
    expect(incoming).toMatchObject({ bizum: true, person: 'Example Person' });
    return editLink(db, {
      action,
      month: '2026-03',
      purchaseMonth: '2026-03',
      amount: 100,
      credit: incoming!.ref,
      debit: debit!.ref,
    });
  }
  expect(edit('reimburse')).toBe(true);
  if (!pdfFirst) importStatement(db, statement);
  expect(dashboard(db)!.rows[1]!.links[0]!.purchase).toBeDefined();
  expect(edit('unlink')).toBe(true);
  expect(dashboard(db)!.totals.expensesMinor).toBe(400);
});

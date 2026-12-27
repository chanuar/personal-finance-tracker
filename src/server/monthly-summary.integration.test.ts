import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { digest } from './banking/consent';
import { eq } from 'drizzle-orm';
import { dashboard, editCategories, editLink, evolution } from './dashboard';
import { openDatabase } from './database/client';
import { accounts, banks, transactionLinks, transactions } from './database/schema';
import { monthlyEntries, monthlySummary } from './monthly-summary';
import { linkTransactions, reviewTransfers, unlinkTransactions } from './transaction-links';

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

afterEach(() => {
  vi.unstubAllEnvs();
  db.$client.close();
});

function categorize(position: number, category: string, remember = false, month = '2026-12') {
  const report = dashboard(db, month)!;
  return editCategories(db, {
    action: 'classify',
    month,
    entries: [report.rows.at(-position)!.ref],
    category,
    remember,
    color: report.options.some((c) => c.name === category) ? undefined : '#abcdef',
  });
}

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
  expect(monthlySummary(db, '2026-12')).toMatchObject([
    {
      currency: 'EUR',
      incomeMinor: 5000,
      expensesMinor: 5000,
      savingsMinor: 0,
      cashInMinor: 5000,
      cashOutMinor: 5000,
    },
  ]);
  expect(monthlySummary(db, '2027-01')).toMatchObject([
    {
      currency: 'EUR',
      incomeMinor: 0,
      expensesMinor: 0,
      savingsMinor: 0,
      cashInMinor: 0,
      cashOutMinor: 0,
    },
  ]);
});

test('applies several repayments to the original meal and counts only the unallocated credit as income', () => {
  db.insert(transactions)
    .values([
      { ...entry, id: 1, amountMinor: -6000 },
      { ...entry, id: 2, accountId: 2, amountMinor: 2000, description: 'Bizum' },
      {
        ...entry,
        id: 3,
        amountMinor: 2500,
        description: 'Bizum',
        counterparty: 'Example Person',
        bookingDate: '2027-01-01',
      },
      { ...entry, id: 4, amountMinor: -1200, description: 'Bizum', bookingDate: '2027-01-01' },
    ])
    .run();
  expect(categorize(1, 'Comida')).toBe(true);
  expect(categorize(2, 'Comida', false, '2027-01')).toBe(true);
  linkTransactions(db, [
    { debitId: 1, creditId: 2, amountMinor: 2000, kind: 'reimbursement' },
    { debitId: 1, creditId: 3, amountMinor: 2000, kind: 'reimbursement' },
  ]);
  const december = dashboard(db, '2026-12')!;
  expect(evolution(db, 'EUR')).toMatchObject([
    {
      month: '2026-12',
      expensesMinor: 2000,
      cashFlowMinor: -4000,
      spendingByCategory: [{ category: 'Comida', amountMinor: 2000 }],
    },
    { month: '2027-01', incomeMinor: 500, expensesMinor: 1200, cashFlowMinor: 1300 },
  ]);
  expect(december.rows.find((r) => r.bizum)).toMatchObject({
    name: 'Bizum · Reembolso',
    category: 'Reembolso',
    income: 0,
  });
  const meal = december.rows.find((r) => r.spend);
  expect(meal).toMatchObject({ spend: 2000, flow: -6000, allocated: 4000 });
  expect(meal?.links).toContainEqual(
    expect.objectContaining({
      index: null,
      bank: 'Test',
      person: 'Example Person',
      date: '2027-01-01',
      amount: 2000,
    }),
  );
  expect(dashboard(db)?.rows.find((r) => r.amount > 0)).toMatchObject({ income: 500, flow: 2500 });
  expect(monthlySummary(db, '2026-12')).toMatchObject([
    {
      currency: 'EUR',
      incomeMinor: 0,
      expensesMinor: 2000,
      savingsMinor: -2000,
      cashFlowMinor: -4000,
      reimbursedMinor: 4000,
      reimbursementsReceivedMinor: 2000,
      spendingByCategory: [{ category: 'Comida', amountMinor: 2000 }],
    },
  ]);
  expect(monthlySummary(db, '2027-01')).toMatchObject([
    {
      currency: 'EUR',
      incomeMinor: 500,
      expensesMinor: 1200,
      savingsMinor: -700,
      cashFlowMinor: 1300,
      bizumInMinor: 2500,
      bizumOutMinor: 1200,
      spendingByCategory: [{ category: 'Comida', amountMinor: 1200 }],
    },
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
  expect(monthlySummary(db, '2026-12')).toMatchObject([
    { currency: 'EUR', incomeMinor: 10000, expensesMinor: 1500, savingsMinor: 8500 },
    { currency: 'USD', incomeMinor: 0, expensesMinor: 900, savingsMinor: -900 },
  ]);
});

test('limits the dashboard to booked rows in one currency and strips private references', () => {
  expect(dashboard(db)).toBeNull();
  db.insert(transactions)
    .values([
      { ...entry, id: 1, amountMinor: -1000, description: 'Café 12345678' },
      { ...entry, id: 2, amountMinor: 700, description: 'Bizum private memo' },
      { ...entry, id: 3, amountMinor: 400, status: 'pending' },
      { ...entry, id: 4, amountMinor: 400, accountId: 3, currency: 'USD' },
    ])
    .run();
  expect(categorize(1, 'Vivienda')).toBe(true);
  const report = dashboard(db)!;
  expect(report.rows).toHaveLength(2);
  expect(report.rows).toMatchObject([
    { name: 'Bizum recibido', income: 700 },
    { name: 'Cafe', spend: 1000, variable: 0 },
  ]);
  expect(JSON.stringify(report)).not.toMatch(/12345678|private memo|Checking|accountId|"id"/i);
  expect(dashboard(db, undefined, 'USD')?.totals.cashFlowMinor).toBe(400);
});

test('only shows Bizum contacts with a safe name, including outgoing recipients', () => {
  db.insert(transactions)
    .values([
      { ...entry, amountMinor: -350, description: 'Bizum', counterparty: '  Test Recipient ' },
      { ...entry, amountMinor: 350, description: 'Bizum', counterparty: 'Alias 12345678' },
      { ...entry, amountMinor: 350, description: 'Transferencia', counterparty: 'Test Sender' },
    ])
    .run();
  expect(dashboard(db)!.rows.map((r) => r.person)).toEqual([null, null, 'Test Recipient']);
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

test('keeps financing separate from the spending category in both reports', () => {
  db.insert(transactions)
    .values({ ...entry, amountMinor: -800, description: 'Cuota préstamo' })
    .run();

  function check(category: string, pending: boolean) {
    const report = dashboard(db, '2026-12')!;
    expect(report.rows[0]).toMatchObject({
      name: 'Financiación',
      kind: 'financing',
      category,
      pending,
    });
    expect(report.totals).toMatchObject({ financingMinor: 800, expensesMinor: 800 });
    expect(evolution(db, 'EUR')[0]?.spendingByCategory).toEqual([{ category, amountMinor: 800 }]);
  }

  check('Sin categoría', true);
  expect(categorize(1, 'Vivienda')).toBe(true);
  check('Vivienda', false);
});

test('counts financing with spending, interest with income and investment trades only in cash flow', () => {
  db.insert(transactions)
    .values([
      { ...entry, amountMinor: 4000, description: 'Nómina' },
      { ...entry, amountMinor: 75, description: 'Interés · Saldo' },
      { ...entry, amountMinor: -1000, description: 'Operar · Compra' },
      { ...entry, amountMinor: 500, description: 'Operar · Venta' },
      { ...entry, amountMinor: -800, description: 'Cuota préstamo' },
      { ...entry, amountMinor: -600, description: 'Tarjeta · Supermercado' },
      { ...entry, amountMinor: 100, description: 'Devolución tarjeta' },
    ])
    .run();
  expect(monthlySummary(db, '2026-12')).toMatchObject([
    {
      incomeMinor: 4075,
      interestMinor: 75,
      expensesMinor: 1300,
      financingMinor: 800,
      refundsMinor: 100,
      savingsMinor: 2775,
      investmentInMinor: 500,
      investmentOutMinor: 1000,
      cashInMinor: 4675,
      cashOutMinor: 2400,
      cashFlowMinor: 2275,
    },
  ]);
  db.update(transactions).set({ kindOverride: 'expense' }).where(eq(transactions.id, 3)).run();
  expect(monthlySummary(db, '2026-12')[0]).toMatchObject({
    investmentOutMinor: 0,
    expensesMinor: 2300,
    cashFlowMinor: 2275,
  });
  db.update(transactions).set({ kindOverride: null }).where(eq(transactions.id, 3)).run();
  expect(monthlySummary(db, '2026-12')[0]?.investmentOutMinor).toBe(1000);
});

test('moves a confirmed refund to the original purchase once and rolls back an invalid split', () => {
  db.insert(transactions)
    .values([
      { ...entry, amountMinor: -800 },
      { ...entry, amountMinor: 500, description: 'Refund', bookingDate: '2027-01-03' },
      { ...entry, amountMinor: 400, description: 'Bizum' },
    ])
    .run();
  const link = { debitId: 1, creditId: 2, kind: 'reimbursement', amountMinor: 500 } as const;
  expect(() => linkTransactions(db, [link, { ...link, creditId: 3, amountMinor: 400 }])).toThrow(
    /exceeds/,
  );
  expect(db.select().from(transactionLinks).all()).toHaveLength(0);
  expect(monthlySummary(db, '2027-01')[0]).toMatchObject({ expensesMinor: -500, incomeMinor: 0 });
  linkTransactions(db, [link]);
  expect(monthlySummary(db, '2026-12')[0]).toMatchObject({ expensesMinor: 300, incomeMinor: 400 });
  expect(monthlySummary(db, '2027-01')[0]).toMatchObject({
    expensesMinor: 0,
    incomeMinor: 0,
    cashInMinor: 500,
  });
});

function addSeries(description: string, counterparty: string | null, remember = false) {
  const charge = { ...entry, amountMinor: -3500, description, counterparty };
  db.insert(transactions)
    .values([
      { ...charge, bookingDate: '2026-10-12' },
      { ...charge, bookingDate: '2026-11-12' },
    ])
    .run();
  for (const month of ['2026-10', '2026-11'])
    expect(categorize(1, 'Trabajo', remember, month)).toBe(true);
  return { ...charge, bookingDate: '2026-12-15' };
}

test('applies recurring financing to monthly reports and trends without editing the posting', () => {
  const charge = addSeries('Cuota préstamo 1', 'Crédito Ejemplo');
  db.insert(transactions)
    .values({ ...charge, description: 'Cuota préstamo 3', counterparty: 'CREDITO EJEMPLO' })
    .run();
  const report = dashboard(db, '2026-12')!;
  expect(report.rows).toMatchObject([
    { kind: 'financing', category: 'Trabajo', categoryOrigin: 'rule', pending: false },
  ]);
  expect(JSON.stringify(report)).not.toMatch(/CREDITO EJEMPLO|accountId|Cuota préstamo/);
  expect(report.totals).toMatchObject({ financingMinor: 3500, expensesMinor: 3500 });
  expect(evolution(db, 'EUR').at(-1)?.spendingByCategory).toEqual([
    { category: 'Trabajo', amountMinor: 3500 },
  ]);
  expect(db.select().from(transactions).where(eq(transactions.id, 3)).get()).toMatchObject({
    categoryId: null,
    categoryOrigin: null,
  });
  expect(dashboard(db, '2026-09')).toBeNull();
  expect(monthlyEntries(db, '2026-11')).toMatchObject([{ categoryOrigin: 'manual' }]);
});

test('honors corrections, clearing and restoring a recurring merchant category', () => {
  const charge = addSeries('Tarjeta · Estudio Norte', null);
  db.insert(transactions)
    .values([charge, { ...charge, bookingDate: '2027-01-12' }])
    .run();
  const latest = () => monthlyEntries(db, '2027-01')[0]!;
  expect(latest()).toMatchObject({ category: 'Trabajo', recurring: true });
  expect(categorize(1, 'Personal')).toBe(true);
  expect(latest().category).toBeNull();
  const clear = (automatic: boolean) =>
    editCategories(db, {
      action: 'classify',
      month: '2026-12',
      entries: [dashboard(db, '2026-12')!.rows[0]!.ref],
      category: null,
      automatic,
    });
  expect(clear(false)).toBe(true);
  expect(monthlyEntries(db, '2026-12')[0]).toMatchObject({ category: null, recurring: false });
  expect(latest().category).toBeNull();
  expect(clear(true)).toBe(true);
  expect(latest()).toMatchObject({ category: 'Trabajo', recurring: true });
});

test('withdraws an inferred category if a competing charge arrives across the month boundary', () => {
  const charge = addSeries('Cuota préstamo', 'Example Finance');
  db.update(transactions).set({ bookingDate: '2026-10-31' }).where(eq(transactions.id, 1)).run();
  db.update(transactions).set({ bookingDate: '2026-11-30' }).where(eq(transactions.id, 2)).run();
  db.insert(transactions)
    .values({ ...charge, bookingDate: '2026-12-30' })
    .run();
  const before = dashboard(db, '2026-12')!.rows[0]!;
  expect(before.category).toBe('Trabajo');
  db.insert(transactions)
    .values({ ...charge, bookingDate: '2027-01-02' })
    .run();
  for (const month of ['2026-12', '2027-01']) {
    expect(dashboard(db, month)!.rows).toMatchObject([{ pending: true }]);
  }
  expect(
    editCategories(db, {
      action: 'classify',
      month: '2026-12',
      entries: [before.ref],
      category: 'Ocio',
    }),
  ).toBe(false);
});

test('keeps saved merchant preferences ahead of monthly inference', () => {
  const charge = addSeries('Estudio Norte', null);
  db.insert(transactions)
    .values({ ...charge, amountMinor: -2500, bookingDate: '2026-11-21' })
    .run();
  expect(categorize(2, 'Personal', true, '2026-11')).toBe(true);
  db.insert(transactions).values(charge).run();
  expect(monthlyEntries(db, '2026-12')[0]).toMatchObject({
    category: 'Personal',
    recurring: false,
  });
});

test('excludes reimbursed charges and ignores pending duplicates', () => {
  const charge = addSeries('Estudio Norte', null);
  db.insert(transactions)
    .values([
      charge,
      { ...charge, status: 'pending' },
      { ...charge, amountMinor: 500, description: 'Bizum' },
    ])
    .run();
  const payment = () => monthlyEntries(db, '2026-12').find((row) => row.id === 3);
  expect(payment()?.recurring).toBe(true);
  linkTransactions(db, [{ debitId: 3, creditId: 5, amountMinor: 500, kind: 'reimbursement' }]);
  expect(payment()).toMatchObject({ spend: 3000, category: null, recurring: false });
});

test.each<[string, string | null]>([
  ['Cuota préstamo', null],
  ['Bizum', 'Example Person'],
  ['Transferencia', 'Example Person'],
])('does not learn a category for %s without a reliable payee', (description, party) => {
  const charge = addSeries(description, party);
  db.insert(transactions).values(charge).run();
  expect(monthlyEntries(db, '2026-12')[0]).toMatchObject({ category: null, recurring: false });
});

test('learns normalized merchant preferences only when requested and never replaces manual edits', () => {
  const purchase = { ...entry, amountMinor: -100, description: 'Tarjeta · Cafetería Uno' };
  db.insert(transactions).values([purchase, purchase]).run();
  expect(categorize(1, 'Personal')).toBe(true);
  const categories = () => monthlyEntries(db, '2026-12').map((t) => t.category);
  expect(categories()).toEqual(['Personal', 'Restauración']);
  expect(categorize(2, 'Trabajo', true)).toBe(true);
  db.insert(transactions)
    .values([
      { ...purchase, description: null, counterparty: 'CAFETERIA  UNO' },
      { ...purchase, description: 'Cafetería Dos' },
      { ...purchase, description: 'Bizum', counterparty: 'Cafetería Uno' },
    ])
    .run();
  expect(categories()).toEqual(['Personal', 'Trabajo', 'Trabajo', 'Restauración', null]);
  expect(categorize(5, 'Otro', true)).toBe(false);
  expect(categorize(2, 'Ocio', true)).toBe(true);
  expect(categories()).toEqual(['Personal', 'Ocio', 'Trabajo', 'Restauración', null]);
});

test('merchant history skips internal transfers and fully refunded purchases', () => {
  const purchase = { ...entry, amountMinor: -100, description: 'Café Norte' };
  db.insert(transactions)
    .values([
      purchase,
      purchase,
      purchase,
      { ...entry, accountId: 2, amountMinor: 100 },
      { ...entry, amountMinor: 100, description: 'Bizum' },
    ])
    .run();
  linkTransactions(db, [
    { kind: 'transfer', debitId: 2, creditId: 4, amountMinor: 100 },
    { kind: 'reimbursement', debitId: 3, creditId: 5, amountMinor: 100 },
  ]);
  const rows = dashboard(db)!.rows.reverse();
  expect(rows[0]?.sameMerchant).toBe(0);
  expect(rows.slice(1).every((row) => !row.editable)).toBe(true);
});

test('keeps new merchant choices separate from history and protects manual decisions', () => {
  const purchase = { ...entry, amountMinor: -100, description: 'Tarjeta Café Norte' };
  db.insert(transactions)
    .values([
      { ...purchase, bookingDate: '2026-11-01' },
      purchase,
      purchase,
      purchase,
      { ...purchase, description: 'Bizum', counterparty: 'Café Norte' },
      { ...purchase, description: 'Transferencia Café Norte' },
      { ...purchase, description: 'Tarjeta' },
    ])
    .run();
  expect(categorize(1, 'Personal')).toBe(true);
  const report = () => dashboard(db, '2026-12')!;
  const refs = () =>
    report()
      .rows.reverse()
      .map((r) => r.ref);
  const categories = () => monthlyEntries(db, '2026-12').map((e) => e.category);
  const base = { action: 'classify', month: '2026-12', category: null } as const;
  expect(editCategories(db, { ...base, entries: [refs()[1]!] })).toBe(true);
  expect(report().rows.at(-2)).toMatchObject({ pending: true, categoryOrigin: 'manual' });
  const edit = {
    action: 'classify' as const,
    month: base.month,
    entries: [refs()[2]!],
    category: 'Trabajo',
    color: '#abcdef',
    remember: true,
  };
  expect(report().rows.at(-3)?.sameMerchant).toBe(1);
  for (const ref of refs().slice(3))
    expect(editCategories(db, { ...edit, entries: [ref] })).toBe(false);
  expect(editCategories(db, { ...edit, history: 'a'.repeat(64) })).toBe(false);
  expect(editCategories(db, edit)).toBe(true);
  expect(report().options).toContainEqual({ name: 'Trabajo', color: '#abcdef' });
  expect(monthlyEntries(db, '2026-11')[0]?.category).toBe('Restauración');
  db.insert(transactions)
    .values({ ...purchase, description: 'CAFE NORTE' })
    .run();
  expect(categories()).toEqual(['Personal', null, 'Trabajo', null, null, null, 'Trabajo']);
  const replace = { ...edit, entries: [refs()[2]!], category: 'Ocio', color: undefined };
  expect(editCategories(db, replace)).toBe(true);
  db.insert(transactions).values(purchase).run();
  expect(categories().slice(-2)).toEqual(['Trabajo', 'Ocio']);
  expect(
    editCategories(db, {
      ...replace,
      remember: false,
      category: 'Compras',
      entries: [refs()[2]!],
      history: report().rows.at(-3)!.historyRef,
    }),
  ).toBe(true);
  expect(monthlyEntries(db, '2026-11')[0]?.category).toBe('Compras');
  expect(categories()).toEqual([
    'Personal',
    null,
    'Compras',
    null,
    null,
    null,
    'Compras',
    'Compras',
  ]);
  expect(editCategories(db, { ...base, entries: [refs()[1]!], automatic: true })).toBe(true);
  expect(categories()[1]).toBe('Restauración');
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
  expect(reviewTransfers(db).suggestions).toEqual([
    { debitId: 1, creditId: 2, reason: 'top-up', ambiguous: true },
    { debitId: 4, creditId: 2, reason: 'top-up', ambiguous: true },
  ]);
  expect(monthlySummary(db, '2026-12')[0]?.expensesMinor).toBe(7500);
  expect(dashboard(db, '2027-01')!.rows.every((r) => !r.transfer)).toBe(true);
  const options = dashboard(db, '2027-01', 'EUR', true)!.pairs!;
  expect(options).toHaveLength(2);
  const pair = options[0]!;
  const selected = {
    debit: pair.debit.ref,
    credit: pair.credit.ref,
    amount: pair.amount,
    month: '2027-01',
    purchaseMonth: '2026-12',
  };
  expect(editLink(db, { ...selected, action: 'transfer' })).toBe(false);
  expect(editLink(db, { ...selected, action: 'pair' })).toBe(true);
  expect(editLink(db, { ...selected, action: 'pair' })).toBe(false);
  expect(reviewTransfers(db).suggestions).toEqual([]);
  expect(monthlySummary(db, '2026-12')[0]?.expensesMinor).toBe(5000);
  expect(monthlySummary(db, '2027-01')[0]?.incomeMinor).toBe(5000);
  expect(unlinkTransactions(db, 1, 2)).toBe(1);
  expect(monthlySummary(db, '2026-12')[0]?.expensesMinor).toBe(7500);
});

function addWallet() {
  db.insert(banks).values({ id: 2, country: 'ES', name: 'Revolut' }).run();
  db.insert(accounts)
    .values([
      { id: 4, bankId: 2, name: 'Wallet', currency: 'EUR' },
      { id: 5, bankId: 2, name: 'Travel', currency: 'USD' },
    ])
    .run();
}

test('excludes owned top-ups and balanced card charges across months without inventing links', () => {
  vi.stubEnv('REVOLUT_OWN_TOPUPS', 'true');
  addWallet();
  const debit = { ...entry, amountMinor: -1700, description: 'Transacción con tarjeta Revolut' };
  const credit = {
    ...entry,
    accountId: 4,
    bookingDate: '2027-01-02',
    amountMinor: 1700,
    description: 'Apple Pay top-up by card',
  };
  db.insert(transactions)
    .values([
      debit,
      debit,
      credit,
      { ...credit, amountMinor: 900, description: 'Recarga con tarjeta' },
      { ...credit, amountMinor: 400, description: 'Bizum recarga' },
      { ...credit, amountMinor: 300, kindOverride: 'refund' },
      { ...debit, description: 'Tarjeta Revolut Premium' },
    ])
    .run();
  expect(monthlySummary(db, '2026-12')[0]?.expensesMinor).toBe(5100);
  expect(monthlySummary(db, '2027-01')[0]).toMatchObject({
    incomeMinor: 400,
    refundsMinor: 300,
    cashInMinor: 700,
  });
  db.insert(transactions).values(credit).run();
  const report = dashboard(db, '2026-12')!;
  expect(report.totals).toMatchObject({ expensesMinor: 1700, cashOutMinor: 1700 });
  expect(report.rows.filter((r) => r.kind === 'transfer')).toHaveLength(2);
  expect(report.rows.every((r) => !r.transfer && !r.links.length)).toBe(true);
  expect(dashboard(db)!.rows.filter((r) => r.name === 'Recarga de Revolut')).toHaveLength(3);
  expect(db.select().from(transactionLinks).all()).toEqual([]);
});

test('requires a unique Revolut exchange with both currencies and keeps the original amounts', () => {
  addWallet();
  const debit = { ...entry, accountId: 4, amountMinor: -1600, description: 'Exchanged to USD' };
  const credit = { ...debit, accountId: 5, currency: 'USD', amountMinor: 1750 };
  db.insert(transactions)
    .values([debit, { ...credit, accountId: 3 }])
    .run();
  expect(dashboard(db)!.totals.expensesMinor).toBe(1600);
  db.insert(transactions).values(credit).run();
  expect(dashboard(db)!.rows).toMatchObject([
    { name: 'Cambio de divisas', amount: -1600, flow: 0, spend: 0, kind: 'transfer' },
  ]);
  expect(evolution(db, 'EUR')).toMatchObject([{ expensesMinor: 0, cashFlowMinor: 0 }]);
  expect(evolution(db, 'USD')).toMatchObject([{ incomeMinor: 1750, cashFlowMinor: 1750 }]);
  expect(dashboard(db, '2026-12', 'USD')!.totals).toMatchObject({
    incomeMinor: 1750,
    cashInMinor: 1750,
    savingsMinor: 1750,
  });
  db.insert(transactions).values(debit).run();
  expect(dashboard(db)!.totals.expensesMinor).toBe(3200);
  expect(dashboard(db, '2026-12', 'USD')!.totals.incomeMinor).toBe(3500);
});

test('confirms a transfer from either bank and restores both entries when unlinked', () => {
  db.insert(banks).values({ id: 2, country: 'ES', name: 'Other' }).run();
  db.insert(accounts).values({ id: 4, bankId: 2, name: 'Wallet', currency: 'EUR' }).run();
  const common = { ...entry, description: 'Transferencia', counterparty: 'Example Owner' };
  db.insert(transactions)
    .values([
      { ...common, amountMinor: -850, note: 'Personal note' },
      { ...common, amountMinor: 850, accountId: 4 },
    ])
    .run();
  const before = dashboard(db)!;
  const credit = before.rows[0]!,
    debit = before.rows[1]!;
  expect(credit.transfer).toMatchObject({ bank: debit.bank, ref: debit.ref });
  expect(debit.transfer).toMatchObject({ bank: credit.bank, ref: credit.ref });
  const edit = {
    month: before.month,
    purchaseMonth: before.month,
    credit: credit.ref,
    debit: debit.ref,
    amount: 850,
    action: 'transfer',
    note: 'Shared note',
  } as const;
  expect(editLink(db, edit)).toBe(true);
  const linked = dashboard(db)!;
  expect(linked.totals).toMatchObject({
    incomeMinor: 0,
    expensesMinor: 0,
    cashFlowMinor: 0,
    savingsMinor: 0,
  });
  const first = linked.rows[0]!,
    second = linked.rows[1]!;
  expect(first.links[0]?.otherRef).toBe(second.ref);
  expect(second.links[0]?.otherRef).toBe(first.ref);
  const undo = { ...edit, action: 'unlink' as const, credit: first.ref, debit: second.ref };
  expect(editLink(db, { ...undo, note: '' })).toBe(false);
  expect(editLink(db, { ...undo, amount: 849 })).toBe(false);
  expect(editLink(db, undo)).toBe(true);
  expect(editLink(db, undo)).toBe(false);
  expect(dashboard(db)).toEqual(before);
});

test('only confirms a top-up against its unique card debit, even across months', () => {
  db.insert(banks).values({ id: 2, country: 'ES', name: 'Revolut' }).run();
  db.insert(accounts).values({ id: 4, bankId: 2, name: 'Wallet', currency: 'EUR' }).run();
  db.insert(transactions)
    .values([
      { ...entry, amountMinor: -1234, description: 'Tarjeta Revolut' },
      { ...entry, amountMinor: -1234, description: 'Supermercado' },
      {
        ...entry,
        amountMinor: 1234,
        accountId: 4,
        description: 'Recarga',
        bookingDate: '2027-01-01',
      },
    ])
    .run();
  const credit = dashboard(db)!.rows[0]!;
  expect(credit.transfer?.bank).toBe('Test');
  const edit = {
    action: 'transfer',
    month: '2027-01',
    purchaseMonth: '2026-12',
    debit: credit.transfer!.ref,
    credit: credit.ref,
    amount: 1234,
  } as const;
  expect(editLink(db, { ...edit, debit: dashboard(db, '2026-12')!.rows[0]!.ref })).toBe(false);
  expect(editLink(db, { ...edit, amount: 1233 })).toBe(false);
  vi.stubEnv('REVOLUT_OWN_TOPUPS', 'true');
  expect(editLink(db, edit)).toBe(false);
  expect(db.select().from(transactionLinks).all()).toEqual([]);
  vi.stubEnv('REVOLUT_OWN_TOPUPS', 'false');
  expect(editLink(db, edit)).toBe(true);
  expect(editLink(db, edit)).toBe(false);
  expect(dashboard(db)!.totals.incomeMinor).toBe(0);
  expect(dashboard(db, '2026-12')!.totals.expensesMinor).toBe(1234);
  const source = dashboard(db, '2026-12')!.rows.find((r) => r.kind === 'transfer')!;
  expect(
    editLink(db, {
      ...edit,
      action: 'unlink',
      debit: source.ref,
      credit: source.links[0]!.otherRef!,
    }),
  ).toBe(true);
  expect(dashboard(db)!.totals.incomeMinor).toBe(1234);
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
  expect(reviewTransfers(db).suggestions).toEqual([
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
  expect(reviewTransfers(db).suggestions).toEqual([
    { debitId: 1, creditId: 2, reason: 'counterparty', ambiguous: false },
  ]);
});

test('preserves the prior merchant rule on fully reimbursed purchases when changing future rules', () => {
  const charge = { ...entry, amountMinor: -300, description: 'Sample' };
  db.insert(transactions).values(charge).run();
  expect(categorize(1, 'Personal', true)).toBe(true);
  db.insert(transactions)
    .values([charge, { ...entry, amountMinor: 300, description: 'Bizum' }])
    .run();
  linkTransactions(db, [{ kind: 'reimbursement', debitId: 2, creditId: 3, amountMinor: 300 }]);
  expect(dashboard(db)!.rows.at(-1)!.sameMerchant).toBe(0);
  expect(categorize(1, 'Compras', true)).toBe(true);
  unlinkTransactions(db, 2, 3);
  db.insert(transactions).values(charge).run();
  expect(monthlyEntries(db, '2026-12').map((e) => e.category)).toEqual([
    'Compras',
    'Personal',
    null,
    'Compras',
  ]);
});

test('rejects a changed merchant selection even when the number of matches is unchanged', () => {
  const charge = { ...entry, amountMinor: -123, description: 'Sample' };
  db.insert(transactions).values([charge, charge]).run();
  const selected = dashboard(db)!.rows.at(-1)!;
  expect(selected.sameMerchant).toBe(1);
  expect(categorize(2, 'Personal')).toBe(true);
  db.insert(transactions).values(charge).run();
  expect(dashboard(db)!.rows.at(-1)!.sameMerchant).toBe(1);
  expect(
    editCategories(db, {
      action: 'classify',
      month: '2026-12',
      entries: [selected.ref],
      category: 'Compras',
      history: selected.historyRef,
    }),
  ).toBe(false);
  expect(monthlyEntries(db, '2026-12').map((e) => e.category)).toEqual([null, 'Personal', null]);
});

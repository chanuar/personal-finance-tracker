import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { openDatabase } from '../database/client';
import { balances, banks, connections, transactions, transactionSources } from '../database/schema';
import { importStatement } from '../statements/import';
import { monthlyEntries } from '../monthly-summary';
import { accountBalances } from '../account-balances';
import { dashboard, editBizum, editCategories, editSource } from '../dashboard';
import {
  active,
  begin,
  complete,
  digest,
  disconnect,
  latest,
  origin,
  type Database,
} from './consent';
import { sync } from './sync';

vi.mock('server-only', () => ({}));
let db: Database;
const bank = 'Trade Republic';
const iban = 'ES' + '0'.repeat(22);
const purchase = {
  booking_date: '2026-03-01',
  status: 'BOOK',
  transaction_amount: { amount: '3', currency: 'EUR' },
  credit_debit_indicator: 'DBIT',
};
const client = {
  authorize: vi.fn(),
  exchange: vi.fn(),
  session: vi.fn(),
  revoke: vi.fn(),
  history: vi.fn(),
  balances: vi.fn(),
};
beforeEach(async () => {
  vi.resetAllMocks();
  db = openDatabase(':memory:');
  migrate(db, { migrationsFolder: 'drizzle' });
  client.exchange.mockResolvedValue({
    session_id: randomUUID(),
    aspsp: { name: bank, country: 'ES' },
    psu_type: 'personal',
    access: {
      balances: true,
      transactions: true,
      valid_until: new Date(Date.now() + 86400000).toISOString(),
    },
    accounts: [{ uid: randomUUID(), currency: 'EUR', account_id: { iban } }],
  });
  client.session.mockResolvedValue({ status: 'AUTHORIZED' });
  client.balances.mockResolvedValue([
    { balance_type: 'CLAV', balance_amount: { currency: 'EUR', amount: '-1.10' } },
  ]);
  client.history.mockResolvedValue([purchase, purchase]);
  const { secret } = await begin(db, client, bank);
  await complete(db, client, origin + '/callback?state=' + digest(secret) + '&code=sample', secret);
});
afterEach(() => db.$client.close());

test('reports the bank balance in its reference month and preserves the observation time', async () => {
  const balance = { balance_type: 'CLBD', balance_amount: { currency: 'EUR', amount: '10' } };
  client.balances.mockResolvedValueOnce([{ ...balance, reference_date: '2024-03-31' }]);
  await sync(db, client, bank);
  expect(db.select().from(balances).get()?.capturedAt).toEqual(latest(db, bank)?.syncedAt);
  expect(accountBalances(db, 'EUR')[0]?.series).toEqual({
    '2024-03': { amount: 1000, source: 'booked', date: '2024-03-31' },
  });
  db.update(connections).set({ attemptedAt: null }).run();
  client.balances.mockResolvedValueOnce([{ ...balance, reference_date: '2024-02-31' }]);
  await expect(sync(db, client, bank)).rejects.toThrow();
  expect(db.select().from(balances).all()).toHaveLength(1);
});

test('bounds the first imagin request to 90 days and overlaps subsequent downloads by a week', async () => {
  db.update(banks).set({ name: 'imagin' }).run();
  await sync(db, client, 'imagin');
  const first = latest(db, 'imagin')!.syncedAt!;
  const daysEarlier = (days: number) =>
    new Date(first.getTime() - days * 86400000).toISOString().slice(0, 10);
  expect(client.history).toHaveBeenCalledWith(expect.anything(), {
    date_from: daysEarlier(89),
    date_to: daysEarlier(0),
  });
  db.update(connections).set({ attemptedAt: null }).run();
  await sync(db, client, 'imagin');
  expect(client.history).toHaveBeenLastCalledWith(expect.anything(), {
    date_from: daysEarlier(7),
    date_to: latest(db, 'imagin')!.syncedAt!.toISOString().slice(0, 10),
  });
  expect(db.select().from(transactions).all()).toHaveLength(2);
});

test('uses payment metadata as evidence and keeps ambiguous credits out of Bizum until confirmed', async () => {
  const credit = {
    ...purchase,
    credit_debit_indicator: 'CRDT',
    debtor: { name: 'Example Sender' },
  };
  const code = { code: 'PMNT', sub_code: 'TEST' };
  const rows = [
    { ...credit, entry_reference: 'a', remittance_information: ['Bizum'] },
    { ...credit, entry_reference: 'b', remittance_information: ['Test payment'] },
    { ...credit, entry_reference: 'c', bank_transaction_code: { ...code, sub_code: 'OTHER' } },
    { ...credit, entry_reference: 'd', bank_transaction_code: { description: 'Bizum credit' } },
  ];
  client.history.mockResolvedValue(rows);
  await sync(db, client, bank);
  const report = () => dashboard(db)!;
  expect(report().rows[2]).toMatchObject({ bizum: false, possibleBizum: false, person: null });
  const enriched = rows.map((r) => ({ bank_transaction_code: code, ...r }));
  client.history.mockResolvedValue(enriched);
  db.update(connections).set({ attemptedAt: null }).run();
  await sync(db, client, bank);
  const { bankCode } = db.select().from(transactionSources).orderBy(transactionSources.id).get()!;
  expect(bankCode).toMatch(/^[a-f0-9]{64}$/);
  expect(JSON.stringify(report())).not.toContain(bankCode);
  expect(report().rows).toMatchObject([
    { bizum: true, bizumConfirmed: false },
    { bizum: false, possibleBizum: false, person: null },
    { bizum: false, possibleBizum: true, person: 'Example Sender' },
    { bizum: true },
  ]);
  const edit = {
    action: 'bizum' as const,
    entry: report().rows[2]!.ref,
    month: '2026-03',
    confirmed: true,
  };
  expect(editBizum(db, edit)).toBe(true);
  db.update(connections).set({ attemptedAt: null }).run();
  await sync(db, client, bank);
  expect(report().rows[2]).toMatchObject({
    bizum: true,
    possibleBizum: false,
    bizumConfirmed: true,
    category: 'Bizum',
  });
  expect(report().totals).toMatchObject({
    incomeMinor: 1200,
    cashFlowMinor: 1200,
    bizumInMinor: 900,
  });
  expect(db.select().from(transactionSources).all()).toHaveLength(4);
});

async function resync(rows: Record<string, unknown>[]) {
  db.update(connections).set({ attemptedAt: null }).run();
  client.history.mockResolvedValueOnce(rows);
  client.balances.mockResolvedValueOnce([]);
  await sync(db, client, bank);
  return dashboard(db)!;
}

test('upgrades a generic payment code to explicit Bizum evidence and retains it', async () => {
  const code = { code: 'PMNT', sub_code: 'TEST' };
  const credit = {
    ...purchase,
    credit_debit_indicator: 'CRDT',
    entry_reference: 'a',
    bank_transaction_code: code,
  };
  expect((await resync([credit])).rows[0]?.bizum).toBe(false);
  const explicit = { ...credit, bank_transaction_code: { ...code, description: 'Bizum' } };
  expect((await resync([explicit])).rows[0]?.bizum).toBe(true);
  expect((await resync([credit])).rows[0]?.bizum).toBe(true);
});

test.each([{ note: 'Bizum recibido' }, { bank_transaction_code: { description: 'Bizum' } }])(
  'uses Bizum evidence from a reviewed bank alias (%j)',
  async (evidence) => {
    const credit = {
      ...purchase,
      credit_debit_indicator: 'CRDT',
      note: 'Payment',
      bank_transaction_code: { code: 'PMNT', sub_code: 'TEST' },
    };
    await resync([credit]);
    await resync([
      { ...credit, entry_reference: 'later', debtor: { name: 'Example Sender' }, ...evidence },
    ]);
    const { pending, rows, month } = dashboard(db, undefined, 'EUR', true)!;
    expect(rows[0]?.bizum).toBe(false);
    expect(
      editSource(db, { action: 'match', source: pending![0]!.ref, entry: rows[0]!.ref, month }),
    ).toBe(true);
    expect(dashboard(db)!.rows).toMatchObject([{ bizum: true, person: 'Example Sender' }]);
  },
);

test('preserves mixed purchases across reordering and legacy position keys', async () => {
  const referenced = { ...purchase, entry_reference: 'stable' };
  await resync([referenced, purchase]);
  expect((await resync([purchase, referenced])).totals.expensesMinor).toBe(600);
  db.update(transactionSources)
    .set({ sourceKey: 'row/2026-03-01/-300/2' })
    .where(eq(transactionSources.id, 2))
    .run();
  expect((await resync([purchase, referenced])).totals.expensesMinor).toBe(600);
  expect((await resync([purchase, referenced, purchase])).totals.expensesMinor).toBe(900);
  expect((await resync([referenced, purchase, purchase])).rows).toHaveLength(3);
  expect(db.select().from(transactionSources).all()).toHaveLength(3);
});

test('accepts a later reference with matching details and keeps edits if it disappears', async () => {
  const original = { ...purchase, note: 'Coffee' };
  const referenced = { ...original, entry_reference: 'new' };
  await resync([original]);
  db.update(transactions).set({ note: 'Personal note' }).run();
  for (const row of [referenced, original, referenced])
    expect((await resync([row])).rows).toMatchObject([{ amount: -300, note: 'Personal note' }]);
  expect(db.select().from(transactionSources).all()).toMatchObject([
    { sourceKey: 'ref/' + digest('new') },
  ]);
  expect(
    (await resync([referenced, { ...referenced, entry_reference: 'another' }])).totals
      .expensesMinor,
  ).toBe(600);
});

test.each([true, false])(
  'keeps ambiguous changes for review when a reference appears or disappears (%s)',
  async (appears) => {
    const referenced = { ...purchase, entry_reference: 'new' };
    const first = appears ? purchase : referenced;
    const second = appears ? referenced : purchase;
    await resync([first]);
    for (const row of [second, first, second])
      expect((await resync([row])).totals.expensesMinor).toBe(300);
    expect(db.select().from(transactionSources).all()).toMatchObject([
      { transactionId: 1 },
      { transactionId: null },
    ]);
  },
);

test('counts a reviewed bank alias once when an additional purchase arrives', async () => {
  const referenced = { ...purchase, entry_reference: 'stable' };
  await resync([purchase]);
  await resync([referenced]);
  const { pending, rows } = dashboard(db, '2026-03', 'EUR', true)!;
  expect(
    editSource(db, {
      action: 'match',
      month: '2026-03',
      source: pending![0]!.ref,
      entry: rows[0]!.ref,
    }),
  ).toBe(true);
  expect((await resync([purchase])).totals.expensesMinor).toBe(300);
  for (const batch of [
    [referenced, purchase],
    [purchase, referenced],
  ])
    expect((await resync(batch)).totals.expensesMinor).toBe(600);
  expect(
    db
      .select()
      .from(transactionSources)
      .all()
      .map((s) => s.transactionId),
  ).toEqual([1, 1, 2]);
});

test('does not assign a later reference to either of two indistinguishable prior purchases', async () => {
  const coffee = { ...purchase, note: 'Coffee' };
  await resync([coffee, coffee]);
  const referenced = { ...coffee, entry_reference: 'new' };
  for (const rows of [
    [referenced, coffee],
    [coffee, referenced],
  ])
    expect((await resync(rows)).totals.expensesMinor).toBe(600);
  expect(db.select().from(transactionSources).all()).toMatchObject([
    { transactionId: 1 },
    { transactionId: 2 },
    { transactionId: null },
  ]);
});

test('keeps duplicate card purchases distinct across tabs, statements and repeated downloads', async () => {
  const coffee = {
    bookingDate: purchase.booking_date,
    description: 'Coffee',
    amountMinor: -300,
    balanceMinor: 1000,
  };
  importStatement(db, {
    fileHash: 'a'.repeat(64),
    ibanHash: digest(iban),
    start: coffee.bookingDate,
    end: coffee.bookingDate,
    rows: [coffee, { ...coffee, balanceMinor: 700 }],
  });
  expect(await Promise.all([sync(db, client, bank), sync(db, client, bank)])).toEqual([
    true,
    false,
  ]);
  expect(client.history).toHaveBeenCalledTimes(1);
  expect(db.select().from(balances).get()?.amountMinor).toBe(-110);
  const signed = { ...purchase, transaction_amount: { amount: '-3.00', currency: 'EUR' } };
  client.history.mockResolvedValueOnce([signed, signed]);
  db.update(connections).set({ attemptedAt: null }).run();
  await sync(db, client, bank);
  expect(client.history).toHaveBeenLastCalledWith(expect.anything(), {
    date_from: expect.any(String),
  });
  expect(db.select().from(transactions).all()).toHaveLength(2);
  const sources = db.select().from(transactionSources).all();
  expect(sources).toHaveLength(4);
  expect(sources.filter((row) => row.transactionId === null)).toHaveLength(2);
});

test('uses late statement descriptions for rules while preserving edits through re-sync', async () => {
  const second = {
    ...purchase,
    note: 'Card payment',
    transaction_amount: { amount: '5', currency: 'EUR' },
  };
  client.history.mockResolvedValue([purchase, second]);
  await sync(db, client, bank);
  db.update(transactions).set({ kindOverride: 'expense' }).where(eq(transactions.id, 1)).run();
  const edit = { action: 'classify' as const, month: '2026-03' };
  expect(
    editCategories(db, {
      ...edit,
      entries: [dashboard(db)!.rows[1]!.ref],
      category: 'Personal',
    }),
  ).toBe(true);
  const row = {
    bookingDate: purchase.booking_date,
    description: 'Tarjeta · Cafetería',
    amountMinor: -300,
    balanceMinor: 1000,
  };
  importStatement(db, {
    fileHash: 'd'.repeat(64),
    ibanHash: digest(iban),
    start: row.bookingDate,
    end: row.bookingDate,
    rows: [
      { ...row, description: 'Operar · Compra' },
      { ...row, amountMinor: -500, balanceMinor: 500 },
    ],
  });
  db.update(connections).set({ attemptedAt: null }).run();
  await sync(db, client, bank);
  expect(monthlyEntries(db, '2026-03')).toMatchObject([
    { kind: 'expense', category: 'Personal', categoryOrigin: 'manual' },
    { kind: 'expense', category: 'Restauración', categoryOrigin: 'rule' },
  ]);
  expect(
    editCategories(db, {
      ...edit,
      entries: [dashboard(db)!.rows[0]!.ref],
      category: 'Trabajo',
      color: '#abcdef',
      remember: true,
    }),
  ).toBe(true);
  expect(db.select().from(transactionSources).all()).toHaveLength(4);
  client.history.mockResolvedValueOnce([
    { ...purchase, booking_date: '2026-03-02', note: 'Cafetería' },
  ]);
  db.update(connections).set({ attemptedAt: null }).run();
  await sync(db, client, bank);
  expect(monthlyEntries(db, '2026-03')[2]).toMatchObject({
    category: 'Trabajo',
    categoryOrigin: 'rule',
  });
});

test('requests earlier history with explicit bounds and preserves the recent checkpoint', async () => {
  await sync(db, client, bank);
  const checkpoint = latest(db, bank)?.syncedAt;
  db.update(connections).set({ attemptedAt: null }).run();
  client.history.mockResolvedValueOnce([{ ...purchase, booking_date: '2026-01-01' }]);
  await sync(db, client, bank, true);
  expect(client.history).toHaveBeenLastCalledWith(expect.anything(), {
    date_from: '2025-12-01',
    date_to: '2026-02-28',
  });
  expect(latest(db, bank)?.syncedAt).toEqual(checkpoint);
  expect(db.select().from(transactions).all()).toHaveLength(3);
});

test('advances across an empty quarter but retries a range ignored by the bank', async () => {
  await sync(db, client, bank);
  const checkpoint = latest(db, bank)?.syncedAt;
  const older = () => {
    db.update(connections).set({ attemptedAt: null }).run();
    return sync(db, client, bank, true);
  };
  client.history.mockResolvedValueOnce([]);
  await older();
  await expect(older()).rejects.toThrow();
  const expected = { date_from: '2025-09-02', date_to: '2025-11-30' };
  expect(client.history).toHaveBeenLastCalledWith(expect.anything(), expected);
  client.history.mockResolvedValueOnce([{ ...purchase, booking_date: expected.date_to }]);
  await older();
  expect(client.history).toHaveBeenLastCalledWith(expect.anything(), expected);
  expect(latest(db, bank)?.syncedAt).toEqual(checkpoint);
  expect(db.select().from(transactions).all()).toHaveLength(3);
});

test('can request history before the first sync with no bank postings', async () => {
  client.history.mockResolvedValue([]);
  await sync(db, client, bank);
  const first = latest(db, bank)!.syncedAt!.getTime();
  db.update(connections).set({ attemptedAt: null }).run();
  await sync(db, client, bank, true);
  expect(client.history).toHaveBeenLastCalledWith(expect.anything(), {
    date_from: new Date(first - 90 * 86400000).toISOString().slice(0, 10),
    date_to: new Date(first - 86400000).toISOString().slice(0, 10),
  });
});

test('a malformed last entry rolls back the balance and all preceding movements', async () => {
  client.history.mockResolvedValue([purchase, { ...purchase, booking_date: '2026-02-30' }]);
  await expect(sync(db, client, bank)).rejects.toThrow();
  expect(db.select().from(balances).all()).toEqual([]);
  expect(db.select().from(transactions).all()).toEqual([]);
  expect(latest(db, bank)?.syncedAt).toBeNull();
  expect(await sync(db, client, bank)).toBe(false);
});
test('stops reading revoked sessions', async () => {
  client.session.mockResolvedValue({ status: 'REVOKED' });
  await sync(db, client, bank);
  expect(active(latest(db, bank))).toBe(false);
  expect(client.balances).not.toHaveBeenCalled();
});

test('discards an in-flight download when consent is revoked before the last page', async () => {
  client.history.mockImplementationOnce(async () => {
    await disconnect(db, client, bank);
    return [purchase];
  });
  await expect(sync(db, client, bank)).rejects.toThrow();
  expect(latest(db, bank)).toMatchObject({ sessionId: null, syncedAt: null });
  expect(db.select().from(balances).all()).toEqual([]);
  expect(db.select().from(transactions).all()).toEqual([]);
  expect(db.select().from(transactionSources).all()).toEqual([]);
});

test('rejects a changed amount for a known reference without partially saving a later batch', async () => {
  const original = { ...purchase, entry_reference: 'prior' };
  client.history.mockResolvedValueOnce([original]);
  await sync(db, client, bank);
  const checkpoint = latest(db, bank)!.syncedAt!;
  db.update(balances)
    .set({ capturedAt: new Date(0) })
    .run();
  db.update(connections).set({ attemptedAt: null }).run();
  client.history.mockResolvedValueOnce([
    { ...purchase, entry_reference: 'new', booking_date: '2026-03-02' },
    { ...original, transaction_amount: { currency: 'EUR', amount: '7.50' } },
  ]);
  await expect(sync(db, client, bank)).rejects.toThrow('Invalid banking data');
  expect(latest(db, bank)!.syncedAt).toEqual(checkpoint);
  expect(db.select().from(balances).all()).toHaveLength(1);
  expect(db.select().from(transactionSources).all()).toHaveLength(1);
  expect(dashboard(db)!.rows).toMatchObject([{ amount: -300, date: '2026-03-01' }]);
});

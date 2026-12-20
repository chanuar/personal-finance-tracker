import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import Setup from '../app/setup';
import { PATCH, POST } from '../app/api/dashboard/route';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { accounts, banks, transactions, transactionLinkNotes } from './database/schema';
import { dashboard } from './dashboard';
import { openDatabase } from './database/client';
import { getSetupStatus } from './setup';
import { storagePaths } from './storage';

vi.mock('server-only', () => ({}));

let root: string;
const id = '00000000-0000-4000-8000-000000000000';

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'finance-test-'));
  vi.stubEnv('LOCALAPPDATA', root);
  vi.stubEnv('ENABLE_BANKING_APP_ID', id);
  vi.stubEnv('ENABLE_BANKING_REDIRECT_URL', 'https://localhost:3000/callback');
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

test('requires a local origin for dashboard reads and disables caching', async () => {
  vi.stubEnv('LOCAL_BANK_HTTPS', '1');
  const read = (host: string, origin: string, body = '{}') =>
    POST(
      new Request('https://localhost:3000/api/dashboard', {
        method: 'POST',
        headers: { host, origin, 'content-type': 'application/json' },
        body,
      }),
    );
  expect((await read('localhost:3000', 'https://outside.test')).status).toBe(403);
  expect((await read('outside.test:3000', 'https://outside.test:3000')).status).toBe(403);
  expect(
    (await read('localhost:3000', 'https://localhost:3000', '{"month":"invalid"}')).status,
  ).toBe(400);
  const response = await read('localhost:3000', 'https://localhost:3000');
  expect(response.headers.get('Cache-Control')).toContain('no-store');
  expect(await response.json()).toBeNull();
});

const origin = 'https://localhost:3000';
test('returns only monthly totals for the requested currency and leaves gaps in history', async () => {
  vi.stubEnv('LOCAL_BANK_HTTPS', '1');
  const db = openDatabase(storagePaths().database);
  try {
    migrate(db, { migrationsFolder: 'drizzle' });
    db.insert(banks).values({ country: 'ES', name: 'Test' }).run();
    db.insert(accounts)
      .values(['EUR', 'USD'].map((currency) => ({ bankId: 1, name: currency, currency })))
      .run();
    const row = {
      accountId: 1,
      currency: 'EUR',
      status: 'booked',
      bookingDate: '2024-12-01',
      amountMinor: -1700,
      description: 'Café',
      note: 'Private note',
      counterparty: 'Café',
    } as const;
    db.insert(transactions)
      .values([
        row,
        { ...row, bookingDate: '2025-01-01', status: 'pending' },
        { ...row, bookingDate: '2025-01-01', accountId: 2, currency: 'USD' },
        { ...row, bookingDate: '2025-02-01', amountMinor: 900, kindOverride: 'investment' },
      ])
      .run();
  } finally {
    db.$client.close();
  }
  const read = (extra: object, from = origin) =>
    POST(
      new Request(origin + '/api/dashboard', {
        method: 'POST',
        headers: { host: 'localhost:3000', origin: from, 'content-type': 'application/json' },
        body: JSON.stringify({ evolution: true, ...extra }),
      }),
    );
  expect((await read({})).status).toBe(400);
  expect((await read({ currency: 'EUR', month: '2025-02' })).status).toBe(400);
  expect((await read({ currency: 'EUR' }, 'https://outside.test')).status).toBe(403);
  const response = await read({ currency: 'EUR' });
  expect(response.headers.get('Cache-Control')).toContain('no-store');
  expect(await response.json()).toEqual([
    {
      month: '2024-12',
      incomeMinor: 0,
      expensesMinor: 1700,
      savingsMinor: -1700,
      cashFlowMinor: -1700,
      spendingByCategory: [{ category: 'Restauración', amountMinor: 1700 }],
    },
    {
      month: '2025-02',
      incomeMinor: 0,
      expensesMinor: 0,
      savingsMinor: 0,
      cashFlowMinor: 900,
      spendingByCategory: [],
    },
  ]);
});

const patch = async (body: object, from = origin) =>
  (
    await PATCH(
      new Request(origin + '/api/dashboard', {
        method: 'PATCH',
        headers: { host: 'localhost:3000', origin: from, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    )
  ).status;
test('confirms only the selected incoming Bizum and protects active reimbursements', async () => {
  vi.stubEnv('LOCAL_BANK_HTTPS', '1');
  const db = openDatabase(storagePaths().database);
  try {
    migrate(db, { migrationsFolder: 'drizzle' });
    db.insert(banks).values({ country: 'ES', name: 'Test' }).run();
    db.insert(accounts).values({ bankId: 1, name: 'Test', currency: 'EUR' }).run();
    const row = {
      accountId: 1,
      currency: 'EUR',
      status: 'booked',
      bookingDate: '2025-03-01',
      amountMinor: 400,
      counterparty: 'Test Sender',
      description: 'Test payment',
    } as const;
    db.insert(transactions)
      .values([row, row, { ...row, amountMinor: -600 }, { ...row, description: 'Bizum' }])
      .run();
    const rows = () => dashboard(db)!.rows.reverse();
    const edit = { action: 'bizum', month: '2025-03', entry: rows()[0]!.ref, confirmed: true };
    expect(await patch(edit, 'https://outside.test')).toBe(403);
    expect(await patch({ ...edit, confirmed: 1 })).toBe(400);
    for (const r of rows().slice(2)) expect(await patch({ ...edit, entry: r.ref })).toBe(409);
    expect(await patch(edit)).toBe(204);
    expect(await patch(edit)).toBe(409);
    expect(rows()[0]).toMatchObject({ bizum: true, person: 'Test Sender', income: 400 });
    expect(rows()[1]).toMatchObject({ bizum: false, person: null });
    const undo = () => patch({ ...edit, entry: rows()[0]!.ref, confirmed: false });
    expect(await undo()).toBe(204);
    expect(await patch(edit)).toBe(204);
    expect(
      await patch({
        action: 'reimburse',
        month: edit.month,
        purchaseMonth: edit.month,
        credit: rows()[0]!.ref,
        debit: rows()[2]!.ref,
        amount: 200,
      }),
    ).toBe(204);
    expect(await undo()).toBe(409);
    expect(rows()[0]?.income).toBe(200);
  } finally {
    db.$client.close();
  }
});

test('applies a category to a current selection atomically and leaves totals intact', async () => {
  vi.stubEnv('LOCAL_BANK_HTTPS', '1');
  const db = openDatabase(storagePaths().database);
  try {
    migrate(db, { migrationsFolder: 'drizzle' });
    db.insert(banks).values({ country: 'ES', name: 'Test' }).run();
    db.insert(accounts).values({ bankId: 1, name: 'Test', currency: 'EUR' }).run();
    const row = {
      accountId: 1,
      currency: 'EUR',
      bookingDate: '2025-03-01',
      status: 'booked',
      amountMinor: -100,
    } as const;
    db.insert(transactions)
      .values([row, { ...row, description: 'Bizum' }, { ...row, kindOverride: 'investment' }])
      .run();
    const report = () => dashboard(db)!;
    const [investment, a, b] = report().rows.map((r) => r.ref);
    const edit = {
      action: 'classify',
      month: '2025-03',
      entries: [a, b],
      category: 'Equipo',
      color: '#abcf00',
    };
    expect(await patch(edit, 'https://outside.test')).toBe(403);
    for (const invalid of [
      { category: ' ' },
      { category: 'Sin categoría' },
      { category: 'a'.repeat(81) },
      { color: 'red' },
      { entries: [a, a] },
      { entries: [] },
      { remember: true },
      { history: -1 },
      { automatic: true },
    ]) {
      expect(await patch({ ...edit, ...invalid })).toBe(400);
    }
    expect(await patch({ ...edit, entries: [a, investment] })).toBe(409);
    expect(report().rows.filter((r) => r.pending)).toHaveLength(2);
    expect(await patch(edit)).toBe(204);
    expect(report().totals).toMatchObject({
      expensesMinor: 200,
      cashFlowMinor: -300,
      spendingByCategory: [{ category: 'Equipo', amountMinor: 200 }],
    });
    expect(await patch({ ...edit, entries: [a, report().rows[2]!.ref], category: 'Otro' })).toBe(
      409,
    );
    expect(
      report()
        .rows.slice(1)
        .every((r) => r.category === 'Equipo' && !r.pending),
    ).toBe(true);
  } finally {
    db.$client.close();
  }
});

test('links and removes a partial Bizum across months and rejects stale or incompatible edits', async () => {
  vi.stubEnv('LOCAL_BANK_HTTPS', '1');
  const db = openDatabase(storagePaths().database);
  try {
    migrate(db, { migrationsFolder: 'drizzle' });
    db.insert(banks).values({ country: 'ES', name: 'Test' }).run();
    db.insert(accounts)
      .values([
        { bankId: 1, name: 'Card', currency: 'EUR' },
        { bankId: 1, name: 'Travel', currency: 'USD' },
      ])
      .run();
    const row = {
      accountId: 1,
      currency: 'EUR',
      status: 'booked',
      bookingDate: '2025-03-31',
    } as const;
    db.insert(transactions)
      .values([
        { ...row, amountMinor: -2400, description: 'Pizza' },
        { ...row, amountMinor: -400 },
        { ...row, amountMinor: -2400, kindOverride: 'investment' },
        { ...row, amountMinor: -2400, accountId: 2, currency: 'USD' },
        { ...row, amountMinor: 1500, bookingDate: '2025-04-01' },
        { ...row, amountMinor: 1500, bookingDate: '2025-04-02', description: 'Bizum' },
      ])
      .run();
    const march = () => dashboard(db, '2025-03', 'EUR')!;
    const april = () => dashboard(db, '2025-04', 'EUR')!;
    const body = {
      action: 'reimburse',
      month: '2025-04',
      purchaseMonth: '2025-03',
      credit: april().rows[0]!.ref,
      debit: march().rows[2]!.ref,
      amount: 1200,
    };
    expect(await patch(body, 'https://outside.test')).toBe(403);
    for (const invalid of [
      { amount: 1.2 },
      { action: 'invalid' },
      { credit: 'x' },
      { month: '2025-13' },
      { amount: -50 },
    ]) {
      expect(await patch({ ...body, ...invalid })).toBe(400);
    }
    for (const invalid of [
      { amount: 1501 },
      { credit: april().rows[1]!.ref },
      { debit: march().rows[0]!.ref },
      { debit: march().rows[1]!.ref },
      { debit: dashboard(db, '2025-03', 'USD')!.rows[0]!.ref },
    ]) {
      expect(await patch({ ...body, ...invalid })).toBe(409);
    }
    expect(await patch({ ...body, note: 'Shared bill' })).toBe(204);
    expect(await patch(body)).toBe(409);
    expect(march().totals).toMatchObject({ expensesMinor: 1600, cashFlowMinor: -5200 });
    expect(april().totals).toMatchObject({ incomeMinor: 1800, cashFlowMinor: 3000 });
    const linked = april().rows[0]!;
    expect(linked.links[0]?.note).toBe('Shared bill');
    const edit = {
      action: 'describe',
      month: body.month,
      entry: linked.ref,
      note: '  Thursday lunch  ',
      links: [{ ref: linked.links[0]!.ref, note: 'Dessert' }],
    };
    expect(await patch(edit, 'https://outside.test')).toBe(403);
    expect(await patch({ ...edit, note: 'x'.repeat(301) })).toBe(400);
    expect(await patch({ ...edit, links: [null] })).toBe(400);
    expect(await patch({ ...edit, links: [] })).toBe(409);
    expect(april().rows[0]!.note).toBeNull();
    expect(await patch(edit)).toBe(204);
    expect(await patch(edit)).toBe(409);
    expect(march().rows[2]!.links[0]!.note).toBe('Dessert');
    expect(april().totals.incomeMinor).toBe(1800);
    expect(march().totals.expensesMinor).toBe(1600);
    const credit = april().rows[0]!;
    expect(credit.note).toBe('Thursday lunch');
    expect(
      db
        .select()
        .from(transactions)
        .all()
        .find((t) => t.note)?.description,
    ).toBe('Bizum');
    const purchase = credit.links[0]!.purchase!;
    expect(purchase.name).toBe('Pizza');
    const undo = { ...body, action: 'unlink', credit: credit.ref, debit: purchase.ref };
    expect(await patch({ ...undo, amount: 100 })).toBe(409);
    expect(await patch(undo)).toBe(409);
    expect(await patch({ ...undo, note: 'Dessert' })).toBe(204);
    expect(db.select().from(transactionLinkNotes).all()).toEqual([]);
    expect(april().rows[0]!.note).toBe('Thursday lunch');
    expect(await patch({ ...edit, entry: april().rows[0]!.ref, links: [], note: '' })).toBe(204);
    expect(april().rows[0]!.note).toBeNull();
    expect(march().totals.expensesMinor).toBe(2800);
    expect(april().totals.incomeMinor).toBe(3000);
  } finally {
    db.$client.close();
  }
});

test('rejects relative storage and storage inside the project', () => {
  for (const base of ['data', process.cwd()]) {
    vi.stubEnv('LOCALAPPDATA', base);
    expect(storagePaths).toThrow('outside the project');
  }
});

test('rejects a directory link back to the repository before opening SQLite', () => {
  symlinkSync(process.cwd(), join(root, 'PersonalFinanceTracker'), 'junction');
  expect(storagePaths).toThrow('outside the project');
});

test('does not follow a redirected key directory', () => {
  const { keys } = storagePaths();
  symlinkSync(root, keys, 'junction');
  expect(getSetupStatus).toThrow('symbolic links');
});

test('preserves existing rows across setup checks and enforces foreign keys on reopen', () => {
  const { database } = storagePaths();
  const first = openDatabase(database);
  try {
    first.$client.exec(
      'CREATE TABLE parent (id INTEGER PRIMARY KEY); INSERT INTO parent VALUES (1); CREATE TABLE child (parent_id INTEGER REFERENCES parent(id))',
    );
  } finally {
    first.$client.close();
  }
  getSetupStatus();
  const reopened = openDatabase(database);
  try {
    expect(reopened.$client.prepare('SELECT id FROM parent').all()).toEqual([{ id: 1 }]);
    expect(() => reopened.$client.exec('INSERT INTO child VALUES (2)')).toThrow(/foreign key/i);
  } finally {
    reopened.$client.close();
  }
});

test('counts only regular PEM files and renders status without private data', () => {
  const { keys } = storagePaths();
  expect(renderToStaticMarkup(Setup())).toContain('Falta el PEM');
  mkdirSync(join(keys, 'directory.pem'));
  writeFileSync(join(keys, 'another.pem.bak'), '');
  writeFileSync(join(keys, 'synthetic.PEM'), 'synthetic-key-content');
  const html = renderToStaticMarkup(Setup());
  expect(html).toContain('Detectado');
  expect(html).toContain('Detectada');
  for (const value of [id, root, 'synthetic.PEM', 'synthetic-key-content']) {
    expect(html).not.toContain(value);
  }
  writeFileSync(join(keys, 'second.pem'), '');
  expect(renderToStaticMarkup(Setup())).toContain('Hay varios PEM');
});

test('reports unreadable SQLite data without overwriting it or exposing the path', () => {
  const { database } = storagePaths();
  const original = 'invalid database'.repeat(100);
  writeFileSync(database, original);
  const html = renderToStaticMarkup(Setup());
  expect(html).toContain('role="alert"');
  expect(html).not.toContain('Disponible');
  expect(html).not.toContain(root);
  expect(readFileSync(database, 'utf8')).toBe(original);
});

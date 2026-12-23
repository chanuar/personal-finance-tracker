import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test, vi } from 'vitest';
import { dashboard } from '../../server/dashboard';
import { openDatabase } from '../../server/database/client';
import {
  accounts,
  balances,
  banks,
  connections,
  transactions,
  transactionLinks,
  transactionLinkNotes,
} from '../../server/database/schema';
import { view } from './report';
import { Accounts } from './accounts';
import { movements, bizum } from './views';

vi.mock('server-only', () => ({}));

test('opens accounts with only balances and limits spending reports to booked currencies', () => {
  const db = openDatabase(':memory:');
  try {
    migrate(db, { migrationsFolder: 'drizzle' });
    db.insert(banks).values({ country: 'ES', name: 'Test' }).run();
    db.insert(accounts)
      .values(['USD', 'EUR'].map((currency) => ({ bankId: 1, name: 'Test', currency })))
      .run();
    db.insert(balances)
      .values({
        accountId: 1,
        currency: 'USD',
        kind: 'ITBD',
        capturedAt: new Date('2024-01-03T12:00:00'),
        amountMinor: 12345,
      })
      .run();
    expect(dashboard(db)).toBeNull();
    expect(dashboard(db, undefined, undefined, true)).toMatchObject({
      month: '2024-01',
      currency: 'USD',
      rows: [],
      bookedMonths: [],
      holdings: [{ bank: 'Test', series: { '2024-01': { amount: 12345 } } }],
    });
    db.insert(transactions)
      .values({
        accountId: 2,
        currency: 'EUR',
        status: 'booked',
        bookingDate: '2024-02-01',
        amountMinor: 100,
      })
      .run();
    expect(dashboard(db)?.currencies).toEqual(['EUR']);
    expect(dashboard(db, undefined, undefined, true)?.currencies).toEqual(['EUR', 'USD']);
    expect(dashboard(db, undefined, 'USD', true)?.rows).toEqual([]);
    expect(dashboard(db, undefined, 'USD')).toBeNull();
  } finally {
    db.$client.close();
  }
});

test('shows local history and the last successful sync across consent renewals', () => {
  const db = openDatabase(':memory:');
  try {
    migrate(db, { migrationsFolder: 'drizzle' });
    for (const name of ['imagin', 'Revolut', 'Trade Republic']) {
      db.insert(banks).values({ country: 'ES', name }).run();
    }
    db.insert(accounts).values({ currency: 'EUR', name: 'Card', bankId: 1 }).run();
    db.insert(transactions)
      .values({
        accountId: 1,
        bookingDate: '2024-01-03',
        status: 'booked',
        currency: 'EUR',
        amountMinor: 500,
      })
      .run();
    expect(dashboard(db)?.connections).toEqual([]);
    const syncedAt = new Date('2024-01-04T10:00:00Z');
    const expired = new Date('2024-02-01');
    const future = new Date(Date.now() + 3600000);
    db.insert(connections)
      .values([
        { bankId: 1, syncedAt, validUntil: expired, sessionId: 'old' },
        { bankId: 1, attemptedAt: new Date(), validUntil: future, sessionId: 'renewed' },
        { bankId: 2, validUntil: expired, sessionId: 'expired' },
        { bankId: 3, validUntil: future, revokedAt: new Date() },
      ])
      .run();
    const data = dashboard(db, undefined, undefined, true)!;
    expect(data.rows).toHaveLength(1);
    expect(data.connections.find((c) => c.bank === 'imagin')).toEqual({
      bank: 'imagin',
      syncedAt: syncedAt.getTime(),
      validUntil: future.getTime(),
      closed: false,
    });
    const renderAccounts = (hidden: boolean, detail = false) =>
      renderToStaticMarkup(
        createElement(Accounts, {
          v: view(data, hidden, vi.fn()),
          hidden,
          detail,
          selected: 'imagin',
          inspect: vi.fn(),
          browse: vi.fn(),
        }),
      );
    const html = renderAccounts(false);
    expect(html).toContain('Última descarga');
    expect(html).toContain('Permiso hasta el');
    expect(html).toContain('Permiso caducado');
    expect(html).toContain('Acceso cerrado');
    expect(html).toContain('Entradas </span>5,00');
    const hidden = renderAccounts(true);
    expect(hidden).toContain('Flujo neto');
    for (const label of ['Entradas', 'Salidas']) {
      expect(hidden).toContain(label + ' </span>••••');
    }
    expect(hidden).not.toContain('5,00');
    expect(renderAccounts(false, true)).toContain('Sin saldo registrado en enero');
    expect(renderAccounts(true, true)).not.toContain('5,00');
  } finally {
    db.$client.close();
  }
});

test('distinguishes partial totals from zero and masks balances in charts and labels', () => {
  const db = openDatabase(':memory:');
  try {
    migrate(db, { migrationsFolder: 'drizzle' });
    for (const [i, name] of ['Trade Republic', 'imagin'].entries()) {
      db.insert(banks).values({ country: 'ES', name }).run();
      db.insert(accounts)
        .values({ bankId: i + 1, name: 'Private account', currency: 'EUR' })
        .run();
    }
    db.insert(transactions)
      .values({
        accountId: 1,
        currency: 'EUR',
        amountMinor: 400,
        bookingDate: '2024-01-03',
        status: 'booked',
      })
      .run();
    const point = { currency: 'EUR', capturedAt: new Date('2024-01-03T12:00:00'), kind: 'ITBD' };
    db.insert(balances)
      .values({ ...point, accountId: 1, amountMinor: 12345 })
      .run();
    const render = (hidden = false, detail = false) =>
      renderToStaticMarkup(
        createElement(Accounts, {
          v: view(dashboard(db, undefined, 'EUR', true)!, hidden, vi.fn()),
          hidden,
          detail,
          selected: 'Trade Republic',
          inspect: vi.fn(),
          browse: vi.fn(),
        }),
      );
    expect(render()).toContain('Saldo parcial');
    db.insert(balances)
      .values({ ...point, accountId: 2, amountMinor: 0 })
      .run();
    const html = render();
    expect(html).toContain('Saldo total');
    expect(html).toContain('123,45');
    expect(html).toContain('Saldo </span>0,00');
    expect(render(false, true)).toContain('Enero de 2024 · 123,45');
    for (const detail of [false, true]) {
      expect(render(true, detail)).not.toMatch(/123,45|Private account|class="axes"|class="wheel"/);
    }
  } finally {
    db.$client.close();
  }
});

test('filters uncategorized purchases by adjusted spend after a partial reimbursement', () => {
  const db = openDatabase(':memory:');
  try {
    migrate(db, { migrationsFolder: 'drizzle' });
    db.insert(banks).values({ country: 'ES', name: 'Test' }).run();
    db.insert(accounts).values({ currency: 'EUR', name: 'Card', bankId: 1 }).run();
    const row = {
      accountId: 1,
      currency: 'EUR',
      status: 'booked',
      bookingDate: '2024-02-01',
    } as const;
    db.insert(transactions)
      .values([
        { ...row, amountMinor: -1000, description: 'Tienda Norte' },
        { ...row, amountMinor: 400, description: 'Bizum' },
        { ...row, amountMinor: -700, description: 'Cafe' },
        { ...row, amountMinor: -300, kindOverride: 'investment' },
      ])
      .run();
    db.insert(transactionLinks)
      .values({ kind: 'reimbursement', debitId: 1, creditId: 2, amountMinor: 400 })
      .run();
    const v = view(dashboard(db)!, false, vi.fn());
    const html = renderToStaticMarkup(movements(v, { kind: 'pending' }, vi.fn()));
    expect(html).toContain('1 movimiento');
    expect(html).toContain('Tienda Norte');
    expect(html).toContain('6,00');
    expect(html).not.toContain('Bizum recibido');
    expect(html).not.toContain('Cafe');
  } finally {
    db.$client.close();
  }
});

test('reconciles daily values, filtered totals and shared purchases without changing original charges', () => {
  const db = openDatabase(':memory:');
  try {
    migrate(db, { migrationsFolder: 'drizzle' });
    db.insert(banks).values({ country: 'ES', name: 'Test' }).run();
    db.insert(accounts).values({ currency: 'EUR', name: 'Test Account', bankId: 1 }).run();
    const entry = {
      accountId: 1,
      currency: 'EUR',
      status: 'booked',
      bookingDate: '2024-02-29',
    } as const;
    db.insert(transactions)
      .values([
        { ...entry, id: 1, amountMinor: -6800, description: 'Cafe' },
        {
          ...entry,
          id: 2,
          amountMinor: 3400,
          description: 'Bizum',
          counterparty: 'Lía Ejemplo',
          note: 'Equipo norte',
        },
        { ...entry, id: 3, amountMinor: 800, description: 'Bizum' },
        { ...entry, id: 4, amountMinor: -5000, kindOverride: 'investment' },
      ])
      .run();
    db.insert(transactionLinks)
      .values({ kind: 'reimbursement', debitId: 1, creditId: 2, amountMinor: 3400 })
      .run();
    db.insert(transactionLinkNotes).values({ debitId: 1, creditId: 2, note: 'Menú semanal' }).run();
    const data = dashboard(db)!;
    const visible = view(data, false, vi.fn());
    expect(visible.days[28]).toEqual({ variable: 3400, spend: 3400, flow: -7600 });
    expect(visible.groups).toEqual([{ name: 'Restauración', amount: 3400 }]);
    const purchases = renderToStaticMarkup(
      movements(visible, { kind: 'spend', query: 'café' }, vi.fn()),
    );
    expect(purchases).toContain('1 movimiento');
    expect(purchases).toContain('34,00');
    expect(purchases).toContain('-68,00');
    const receipts = renderToStaticMarkup(movements(visible, { kind: 'income' }, vi.fn()));
    expect(receipts).toContain('1 movimiento');
    expect(receipts).toContain('8,00');
    expect(renderToStaticMarkup(bizum(visible))).toContain('34,00');
    expect(renderToStaticMarkup(bizum(visible, 'lia'))).toContain('Lía Ejemplo');
    expect(renderToStaticMarkup(bizum(visible, 'semANal'))).toContain('Equipo norte');
    expect(renderToStaticMarkup(bizum(visible, 'missing'))).toContain('Sin movimientos');
    expect(renderToStaticMarkup(movements(visible, { query: 'lia' }, vi.fn()))).toContain(
      '1 movimiento',
    );
    expect(renderToStaticMarkup(movements(visible, { query: 'menu' }, vi.fn()))).toContain(
      '2 movimientos',
    );
    const masked = view(data, true, vi.fn());
    expect(JSON.stringify(visible.rows)).toContain('Cafe');
    expect(JSON.stringify(masked.rows)).not.toMatch(/Cafe|Ejemplo|Equipo norte|semanal/);
    expect(renderToStaticMarkup(bizum(masked, 'lia'))).toContain('Sin movimientos');
    expect(renderToStaticMarkup(bizum(masked))).not.toContain('€');
    expect(renderToStaticMarkup(movements(masked, {}, vi.fn()))).not.toContain('€');
  } finally {
    db.$client.close();
  }
});

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { expect, test, vi } from 'vitest';
import { openDatabase } from '../../../server/database/client';
import { banks, accounts, transactions } from '../../../server/database/schema';
import { storagePaths } from '../../../server/storage';
import { PATCH, POST } from './route';

vi.mock('server-only', () => ({}));

test('keeps subscriptions local, rejects malformed edits and returns only the selected currency', async () => {
  const root = mkdtempSync(join(tmpdir(), 'subscriptions-'));
  vi.stubEnv('LOCALAPPDATA', root);
  vi.stubEnv('LOCAL_BANK_HTTPS', '1');
  const origin = 'https://localhost:3000';
  const request = (body: object, from = origin, method = 'PATCH') =>
    new Request(origin + '/api/subscriptions', {
      method,
      headers: { host: 'localhost:3000', origin: from, 'content-type': 'application/json' },
      body: JSON.stringify({ currency: 'EUR', ...body }),
    });
  try {
    const db = openDatabase(storagePaths().database);
    try {
      migrate(db, { migrationsFolder: 'drizzle' });
      db.insert(banks).values({ name: 'Test', country: 'ES' }).run();
      db.insert(accounts).values({ bankId: 1, name: 'Card', currency: 'EUR' }).run();
      db.insert(transactions)
        .values({
          accountId: 1,
          currency: 'EUR',
          amountMinor: -1000,
          bookingDate: '2025-01-01',
          status: 'booked',
        })
        .run();
    } finally {
      db.$client.close();
    }
    const plan = { name: 'Service', anchor: '2025-01-31', months: 1, amountMinor: 1000 };
    const save = { action: 'save', plan };
    expect((await PATCH(request(save, 'https://example.org'))).status).toBe(403);
    expect((await PATCH(request({ ...save, plan: { ...plan, months: 0 } }))).status).toBe(400);
    expect((await PATCH(request({ ...save, currency: 'USD' }))).status).toBe(400);
    expect((await PATCH(request(save))).status).toBe(200);
    expect((await PATCH(request(save))).status).toBe(409);
    const response = await POST(request({}, origin, 'POST'));
    expect(response.headers.get('cache-control')).toContain('no-store');
    const report = await response.json();
    expect(report.annual).toBe(12000);
    expect(report.items[0]).not.toHaveProperty('id');
    expect(report.items[0]).not.toHaveProperty('source');
  } finally {
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  }
});

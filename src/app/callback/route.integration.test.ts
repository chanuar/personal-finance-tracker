import { randomUUID, generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { afterEach, beforeEach, test, expect, vi } from 'vitest';
import { origin } from '../../server/banking/consent';
import { storagePaths } from '../../server/storage';
import { openDatabase } from '../../server/database/client';
import { banks, connections } from '../../server/database/schema';
import { GET, POST } from './route';

vi.mock('server-only', () => ({}));
const kid = randomUUID();
const callback = origin + '/callback';
const host = 'localhost:3000';
const send = vi.fn<typeof fetch>();
const key = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'consent-'));
  vi.stubEnv('LOCALAPPDATA', root);
  vi.stubEnv('LOCAL_BANK_HTTPS', '1');
  vi.stubEnv('ENABLE_BANKING_APP_ID', kid);
  vi.stubEnv('ENABLE_BANKING_REDIRECT_URL', callback);
  vi.stubGlobal('fetch', send.mockReset());
  const { database, keys } = storagePaths();
  mkdirSync(keys);
  writeFileSync(join(keys, 'test.pem'), key.export({ type: 'pkcs8', format: 'pem' }));
  const db = openDatabase(database);
  migrate(db, { migrationsFolder: 'drizzle' });
  db.$client.close();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  rmSync(root, { recursive: true, force: true });
});

function post(values: Record<string, string>, headers: Record<string, string> = {}) {
  return POST(
    new NextRequest(callback, {
      method: 'POST',
      headers: { host, origin, ...headers },
      body: new URLSearchParams(values),
    }),
  );
}

test('rejects cross-origin writes, unexpected hosts and plain development mode before access', async () => {
  const form = { action: 'connect', bank: 'imagin' };
  expect((await post(form, { origin: 'https://example.org' })).status).toBe(403);
  expect((await post(form, { host: 'example.org' })).status).toBe(403);
  vi.stubEnv('LOCAL_BANK_HTTPS', '');
  expect((await post(form)).status).toBe(403);
  expect(send).not.toHaveBeenCalled();
});

test('reports partial sync results without exposing sessions or provider errors', async () => {
  const db = openDatabase(storagePaths().database);
  try {
    for (const [index, name] of ['imagin', 'Revolut'].entries()) {
      db.insert(banks).values({ country: 'ES', name }).run();
      db.insert(connections)
        .values({
          bankId: index + 1,
          validUntil: new Date(Date.now() + 3600000),
          sessionId: randomUUID(),
        })
        .run();
    }
  } finally {
    db.$client.close();
  }
  send
    .mockRejectedValueOnce(new Error('private provider error'))
    .mockResolvedValueOnce(Response.json({ status: 'CLOSED' }));
  const result = await post({ action: 'sync' });
  expect(result.status).toBe(502);
  expect(result.headers.get('cache-control')).toBe('no-store');
  expect(await result.json()).toEqual({ failed: ['imagin'], updated: ['Revolut'] });
  expect((await post({ action: 'sync' })).status).toBe(204);
  expect(send).toHaveBeenCalledTimes(2);
});

test.each(['mobile', 'desktop'])(
  'completes %s consent without returning the authorization code',
  async (mode) => {
    const bank = 'imagin';
    send
      .mockResolvedValueOnce(
        Response.json({
          kid,
          environment: 'PRODUCTION',
          active: true,
          services: ['AIS'],
          redirect_urls: [callback],
        }),
      )
      .mockResolvedValueOnce(
        Response.json({ aspsps: [{ name: bank, country: 'ES', maximum_consent_validity: 3600 }] }),
      )
      .mockResolvedValueOnce(Response.json({ url: 'https://auth.enablebanking.com/ais/start' }))
      .mockResolvedValueOnce(
        Response.json({
          session_id: randomUUID(),
          aspsp: { name: bank, country: 'ES' },
          psu_type: 'personal',
          access: {
            balances: true,
            transactions: true,
            valid_until: new Date(Date.now() + 3600000).toISOString(),
          },
          accounts: [{ uid: randomUUID(), currency: 'EUR', identification_hash: 'synthetic' }],
        }),
      );
    const start = await post({ action: 'connect', bank });
    expect(start.status).toBe(303);
    expect(start.headers.get('location')).toBe('https://auth.enablebanking.com/ais/start');
    const setCookie = start.headers.get('set-cookie')!;
    expect(setCookie).toContain('HttpOnly; Secure; SameSite=Lax');
    const cookie = setCookie.split(';')[0]!;
    const { state } = JSON.parse(String(send.mock.calls[2]![1]?.body));
    const url = callback + '?code=private%2Btest&state=' + state;
    const probe = await GET(new NextRequest(url, { method: 'HEAD', headers: { cookie, host } }));
    expect(probe.status).toBe(405);
    expect(send).toHaveBeenCalledTimes(3);
    const result =
      mode === 'mobile'
        ? await post({ action: 'mobile', callback: url }, { cookie })
        : await GET(new NextRequest(url, { headers: { cookie, host } }));
    expect(result.status).toBe(303);
    expect(result.headers.get('location')).toBe('/?result=connected');
    expect(result.headers.get('set-cookie')).toContain('Max-Age=0');
    expect(result.headers.get('cache-control')).toBe('no-store');
    expect(result.headers.get('referrer-policy')).toBe('no-referrer');
    expect(await result.text()).toBe('');
    expect(send.mock.calls[3]![1]!.body).toBe(JSON.stringify({ code: 'private+test' }));
  },
);

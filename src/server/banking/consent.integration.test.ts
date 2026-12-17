import { randomUUID } from 'node:crypto';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { openDatabase } from '../database/client';
import { accounts, accountConnections, consentAttempts, connections } from '../database/schema';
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

vi.mock('server-only', () => ({}));
const bank = 'Revolut';
const client = {
  authorize: vi.fn(async () => 'https://oba.revolut.com/authorize'),
  exchange: vi.fn(),
  session: vi.fn(),
  revoke: vi.fn(),
  balances: vi.fn(),
  history: vi.fn(),
};
let db: Database;
function session() {
  return {
    session_id: randomUUID(),
    aspsp: { name: bank, country: 'ES' },
    psu_type: 'personal',
    access: {
      balances: true,
      transactions: true,
      valid_until: new Date(Date.now() + 3600000).toISOString(),
    },
    accounts: [{ uid: randomUUID(), currency: 'EUR', identification_hash: 'synthetic' }],
  };
}
async function start() {
  const { secret } = await begin(db, client, bank);
  return { secret, url: origin + '/callback?state=' + digest(secret) + '&code=sample' };
}
beforeEach(() => {
  db = openDatabase(':memory:');
  migrate(db, { migrationsFolder: 'drizzle' });
  vi.clearAllMocks();
  client.exchange.mockImplementation(session);
  client.revoke.mockResolvedValue({});
});
afterEach(() => db.$client.close());

test('requires a matching browser, origin and single-use state before exchange', async () => {
  const { url, secret } = await start();
  for (const wrong of [
    url.replace('localhost', 'example.org'),
    url + '&code=other',
    url + '&state=other',
    url.replace('state=', 'state=x'),
    url + '#fragment',
  ]) {
    await expect(complete(db, client, wrong, secret)).rejects.toThrow();
  }
  await expect(complete(db, client, url, 'wrong')).rejects.toThrow();
  expect(client.exchange).not.toHaveBeenCalled();
  await complete(db, client, url, secret);
  await expect(complete(db, client, url, secret)).rejects.toThrow();
  expect(client.exchange).toHaveBeenCalledTimes(1);
  expect(active(latest(db, bank))).toBe(true);
});

test('rejects expired or denied attempts', async () => {
  const expired = await start();
  db.update(consentAttempts)
    .set({ expiresAt: new Date(0) })
    .run();
  await expect(complete(db, client, expired.url, expired.secret)).rejects.toThrow();
  const denied = await start();
  await expect(
    complete(db, client, denied.url + '&error=access_denied', denied.secret),
  ).rejects.toThrow();
  await expect(complete(db, client, denied.url, denied.secret)).rejects.toThrow();
  expect(client.exchange).not.toHaveBeenCalled();
});

test('rolls back all accounts and revokes an unusable session', async () => {
  const { url, secret } = await start();
  const data = session();
  data.accounts.push({ ...data.accounts[0]!, uid: randomUUID() });
  client.exchange.mockResolvedValueOnce(data);
  await expect(complete(db, client, url, secret)).rejects.toThrow();
  expect(client.revoke).toHaveBeenCalledWith(data.session_id);
  expect(db.select().from(accounts).all()).toHaveLength(0);
  expect(latest(db, bank)).toBeUndefined();
});

test('renews after expiry or confirmed revocation without duplicating accounts', async () => {
  for (let i = 0; i < 3; i++) {
    const { url, secret } = await start();
    await complete(db, client, url, secret);
    await expect(begin(db, client, bank)).rejects.toThrow();
    if (i === 0)
      db.update(connections)
        .set({ validUntil: new Date(0) })
        .run();
    if (i === 1) {
      client.revoke.mockRejectedValueOnce(new Error());
      await expect(disconnect(db, client, bank)).rejects.toThrow();
      expect(active(latest(db, bank))).toBe(true);
      await disconnect(db, client, bank);
      expect(latest(db, bank)?.sessionId).toBeNull();
    }
  }
  expect(db.select().from(accounts).all()).toHaveLength(1);
  expect(db.select().from(accountConnections).all()).toHaveLength(3);
});

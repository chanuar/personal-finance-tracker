import { generateKeyPairSync, verify, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { storagePaths } from '../storage';
import { enableBanking } from './client';

vi.mock('server-only', () => ({}));
const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
const kid = randomUUID();
const redirect = 'https://localhost:3000/callback';
const send = vi.fn<typeof fetch>();
let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'ais-'));
  vi.stubEnv('LOCALAPPDATA', root);
  vi.stubEnv('ENABLE_BANKING_APP_ID', kid);
  vi.stubEnv('ENABLE_BANKING_REDIRECT_URL', redirect);
  const { keys } = storagePaths();
  mkdirSync(keys);
  writeFileSync(join(keys, 'test.pem'), pair.privateKey.export({ type: 'pkcs8', format: 'pem' }));
  vi.stubGlobal('fetch', send.mockReset());
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  rmSync(root, { recursive: true, force: true });
});

function authorize(url: string) {
  send
    .mockResolvedValueOnce(
      Response.json({
        kid,
        active: true,
        environment: 'PRODUCTION',
        services: ['AIS'],
        redirect_urls: [redirect],
      }),
    )
    .mockResolvedValueOnce(
      Response.json({
        aspsps: [{ name: 'Revolut', country: 'ES', maximum_consent_validity: 3600 }],
      }),
    )
    .mockResolvedValueOnce(Response.json({ url }));
  return enableBanking().authorize('Revolut', 'attempt');
}

test('signs short-lived AIS requests and limits consent to the bank maximum', async () => {
  const url = 'https://oba.revolut.com/authorize';
  const start = Date.now();
  expect(await authorize(url)).toBe(url);
  const [endpoint, options] = send.mock.calls[2]!;
  expect(endpoint).toBe('https://api.enablebanking.com/auth');
  expect(options).toMatchObject({ method: 'POST', redirect: 'error', cache: 'no-store' });
  const jwt = new Headers(options!.headers).get('authorization')!.slice(7);
  const [header, claims, signature] = jwt.split('.');
  expect(
    verify(
      'sha256',
      Buffer.from(header + '.' + claims),
      pair.publicKey,
      Buffer.from(signature!, 'base64url'),
    ),
  ).toBe(true);
  expect(JSON.parse(Buffer.from(header!, 'base64url').toString())).toEqual({
    typ: 'JWT',
    alg: 'RS256',
    kid,
  });
  const payload = JSON.parse(Buffer.from(claims!, 'base64url').toString());
  expect(payload.exp - payload.iat).toBe(300);
  const body = JSON.parse(String(options!.body));
  expect(body).toMatchObject({
    state: 'attempt',
    redirect_url: redirect,
    access: { balances: true, transactions: true },
  });
  expect(Date.parse(body.access.valid_until)).toBeGreaterThanOrEqual(start + 3600000);
  expect(Date.parse(body.access.valid_until)).toBeLessThanOrEqual(Date.now() + 3600000);
});
test('rejects deceptive redirects and hides provider error bodies', async () => {
  await expect(authorize('https://auth.enablebanking.com.example.org')).rejects.toThrow();
  await expect(authorize('blob:https://auth.enablebanking.com/test')).rejects.toThrow();
  send.mockResolvedValueOnce(Response.json({ message: 'unexpected' }));
  await expect(enableBanking().revoke(randomUUID())).rejects.toThrow();
  send.mockResolvedValueOnce(new Response('private response', { status: 422 }));
  await expect(enableBanking().exchange('private code')).rejects.toThrow(/^Bank request failed$/);
});
test('preserves date bounds across pages and rejects loops without returning partial results', async () => {
  const uid = randomUUID();
  const first = () => Response.json({ transactions: [{ x: 1 }], continuation_key: 'a+b' });
  send
    .mockResolvedValueOnce(first())
    .mockResolvedValueOnce(Response.json({ transactions: [{ x: 2 }] }));
  const range = { date_from: '2026-01-01', date_to: '2026-02-01' };
  expect(await enableBanking().history(uid, range)).toEqual([{ x: 1 }, { x: 2 }]);
  expect(Object.fromEntries(new URL(String(send.mock.calls[1]![0])).searchParams)).toEqual({
    ...range,
    transaction_status: 'BOOK',
    continuation_key: 'a+b',
  });
  send.mockResolvedValueOnce(first()).mockResolvedValueOnce(first());
  await expect(enableBanking().history(uid)).rejects.toThrow();
});

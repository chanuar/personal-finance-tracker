import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { POST, PATCH } from '../../app/api/statements/route';
import { openDatabase } from '../database/client';
import { transactions } from '../database/schema';
import { storagePaths } from '../storage';
import { readStatement } from './pdf';
import { importStatement } from './import';

vi.mock('server-only', () => ({}));
vi.mock('./pdf', () => ({ readStatement: vi.fn() }));

const statement = {
  fileHash: 'a'.repeat(64),
  ibanHash: 'b'.repeat(64),
  start: '2025-03-01',
  end: '2025-03-02',
  rows: [
    {
      bookingDate: '2025-03-01',
      amountMinor: 400,
      description: 'Synthetic deposit',
      balanceMinor: 400,
    },
  ],
};
const origin = 'https://localhost:3000';
function request(token?: string, from = origin, body = '%PDF-test') {
  return new Request(origin + '/api/statements', {
    method: token ? 'PATCH' : 'POST',
    headers: {
      origin: from,
      host: 'localhost:3000',
      'content-type': 'application/pdf',
      'content-length': String(body.length),
      ...(token ? { 'x-statement-preview': token } : {}),
    },
    body,
  });
}
let root: string;
let db: ReturnType<typeof openDatabase>;
const backups = () =>
  readdirSync(dirname(storagePaths().database)).filter((file) =>
    file.startsWith('before-statement-'),
  );

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'statement-review-'));
  vi.stubEnv('LOCALAPPDATA', root);
  vi.stubEnv('LOCAL_BANK_HTTPS', '1');
  db = openDatabase(storagePaths().database);
  migrate(db, { migrationsFolder: 'drizzle' });
  vi.mocked(readStatement).mockResolvedValue(statement);
});
afterEach(() => {
  db.$client.close();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
  rmSync(root, { recursive: true, force: true });
});

test('rejects external requests, invalid content and unconfirmed writes', async () => {
  expect((await POST(request(undefined, 'https://outside.test'))).status).toBe(403);
  expect((await PATCH(request('a'.repeat(64), 'https://outside.test'))).status).toBe(403);
  expect((await POST(request(undefined, origin, 'text'))).status).toBe(422);
  expect((await PATCH(request())).status).toBe(400);
  for (const size of [0, 20 * 1024 * 1024 + 1]) {
    const oversized = request();
    oversized.headers.set('content-length', String(size));
    expect((await POST(oversized)).status).toBe(413);
    expect(oversized.bodyUsed).toBe(false);
  }
  expect(readStatement).not.toHaveBeenCalled();
});

test('previews privately, backs up before writing and rejects replay', async () => {
  const before = db.$client.serialize();
  const response = await POST(request());
  expect(response.headers.get('cache-control')).toContain('no-store');
  const preview = await response.json();
  expect(preview).toEqual({
    start: statement.start,
    end: statement.end,
    total: 1,
    duplicate: false,
    created: 1,
    matched: 0,
    token: expect.stringMatching(/^[a-f0-9]{64}$/),
  });
  expect(preview.token).not.toBe(statement.fileHash);
  expect(db.$client.serialize().equals(before)).toBe(true);
  expect(backups()).toEqual([]);
  expect((await PATCH(request(preview.token))).status).toBe(200);
  expect(db.select().from(transactions).all()).toHaveLength(1);
  expect((await PATCH(request(preview.token))).status).toBe(422);
  expect(await (await POST(request())).json()).toMatchObject({ duplicate: true, token: null });
  expect(backups()).toHaveLength(1);
  const copy = openDatabase(join(dirname(storagePaths().database), backups()[0]!, 'backup.sqlite'));
  try {
    expect(copy.$client.pragma('integrity_check', { simple: true })).toBe('ok');
    expect(copy.$client.serialize().equals(before)).toBe(true);
  } finally {
    copy.$client.close();
  }
});

test('invalidates a changed file or database and blocks conflicting overlaps', async () => {
  const { token } = await (await POST(request())).json();
  const changed = { ...statement, fileHash: 'c'.repeat(64) };
  vi.mocked(readStatement).mockResolvedValueOnce(changed);
  expect((await PATCH(request(token))).status).toBe(422);
  importStatement(db, { ...changed, rows: [{ ...statement.rows[0]!, description: 'Different' }] });
  expect((await PATCH(request(token))).status).toBe(422);
  const conflict = await POST(request());
  expect(conflict.status).toBe(422);
  expect((await conflict.json()).error).toMatch(/solapa/);
  expect(backups()).toEqual([]);
  expect(db.select().from(transactions).all()).toHaveLength(1);
});

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { getSetupStatus } from './setup';
import { storagePaths } from './storage';
import { openDatabase } from './database/client';

vi.mock('server-only', () => ({}));

test('rejects storage inside the project', () => {
  vi.stubEnv('LOCALAPPDATA', process.cwd());
  try {
    expect(storagePaths).toThrow('outside the project');
  } finally {
    vi.unstubAllEnvs();
  }
});

test('checks a disposable SQLite database and detects PEM files without reading them', () => {
  const root = mkdtempSync(join(tmpdir(), 'finance-test-'));
  vi.stubEnv('LOCALAPPDATA', root);
  vi.stubEnv('ENABLE_BANKING_APP_ID', '');
  vi.stubEnv('ENABLE_BANKING_REDIRECT_URL', 'https://localhost:3000/callback');
  try {
    expect(getSetupStatus()).toEqual({ configured: false, keyCount: 0 });
    const { database, keys } = storagePaths();
    const db = openDatabase(database);
    try {
      expect(db.$client.pragma('foreign_keys', { simple: true })).toBe(1);
      expect(db.$client.pragma('integrity_check', { simple: true })).toBe('ok');
    } finally {
      db.$client.close();
    }

    vi.stubEnv('ENABLE_BANKING_APP_ID', '00000000-0000-4000-8000-000000000000');
    writeFileSync(join(keys, 'test.pem'), '');
    expect(getSetupStatus()).toEqual({ configured: true, keyCount: 1 });
    writeFileSync(join(keys, 'other.PEM'), '');
    expect(getSetupStatus().keyCount).toBe(2);
  } finally {
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  }
});

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { expect, test, vi } from 'vitest';
import { openDatabase } from '../src/server/database/client';
import { syntheticPdf } from './statement-fixture';
import { transactions } from '../src/server/database/schema';

vi.mock('server-only', () => ({}));

test('the CLI previews a real PDF without writing and only persists it once on request', () => {
  const base = mkdtempSync(join(tmpdir(), 'finance-cli-'));
  const root = join(base, 'PersonalFinanceTracker');
  const file = join(root, 'finance.sqlite');
  const run = (...args: string[]) =>
    execFileSync(process.execPath, ['--conditions=react-server', 'scripts/statement.ts', ...args], {
      env: { ...process.env, LOCALAPPDATA: base },
      encoding: 'utf8',
    });
  try {
    mkdirSync(join(root, 'statements'), { recursive: true });
    writeFileSync(join(root, 'statements', 'test.pdf'), syntheticPdf());
    const preview = run();
    expect(preview).toContain('Movimientos: 1');
    expect(preview).not.toContain('Synthetic merchant');
    expect(existsSync(file)).toBe(false);
    const db = openDatabase(file);
    try {
      migrate(db, { migrationsFolder: 'drizzle' });
      expect(run('--file', 'test.pdf', '--apply')).toContain('Nuevos: 1');
      expect(run('--apply')).toContain('ya estaba importado');
      expect(db.select().from(transactions).all()).toMatchObject([
        {
          bookingDate: '2026-03-01',
          amountMinor: -500,
          description: 'Tarjeta · Synthetic merchant',
        },
      ]);
    } finally {
      db.$client.close();
    }
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}, 15000);

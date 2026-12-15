import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { expect, test, vi } from 'vitest';
import { openDatabase } from '../src/server/database/client';
import { transactions } from '../src/server/database/schema';

vi.mock('server-only', () => ({}));

function syntheticPdf() {
  const cells: [number, number, string][] = [
    [70, 740, 'TRADE REPUBLIC BANK'],
    [400, 715, '01 mar 2026 - 03 mar 2026'],
    [370, 690, 'IBAN'],
    [410, 690, 'ES82' + '0'.repeat(20)],
    [150, 600, 'BALANCE INICIAL'],
    [470, 600, 'BALANCE FINAL'],
    [70, 580, 'Cuenta corriente'],
    [150, 580, '100,00 €'],
    [260, 580, '0,00 €'],
    [360, 580, '5,00 €'],
    [470, 580, '95,00 €'],
    [70, 530, 'TRANSACCIONES DE CUENTA'],
    [70, 490, 'FECHA'],
    [100, 490, 'TIPO'],
    [150, 490, 'DESCRIPCIÓN'],
    [400, 493, 'ENTRADA DE'],
    [450, 493, 'SALIDA DE'],
    [500, 490, 'BALANCE'],
    [70, 464, '01 mar'],
    [70, 456, '2026'],
    [100, 460, 'Tarjeta'],
    [150, 460, 'Synthetic merchant'],
    [450, 460, '5,00 €'],
    [500, 460, '95,00 €'],
  ];
  const content = cells
    .map(
      ([x, y, text]) =>
        'BT /F1 6 Tf ' + x + ' ' + y + ' Td (' + text.replaceAll('€', '\x80') + ') Tj ET\n',
    )
    .join('');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    '<< /Length ' + content.length + ' >>\nstream\n' + content + 'endstream',
  ];
  let pdf = '%PDF-1.4\n';
  let xref = 'xref\n0 6\n0000000000 65535 f \n';
  for (const [index, object] of objects.entries()) {
    xref += String(pdf.length).padStart(10, '0') + ' 00000 n \n';
    pdf += index + 1 + ' 0 obj\n' + object + '\nendobj\n';
  }
  return Buffer.from(
    pdf + xref + 'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' + pdf.length + '\n%%EOF',
    'latin1',
  );
}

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

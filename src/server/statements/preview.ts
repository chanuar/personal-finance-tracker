import 'server-only';

import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { hasFinancialSchema } from '../database/client';
import { storagePaths } from '../storage';
import { importStatement } from './import';
import type { readStatement } from './pdf';
import { StatementError } from './trade-republic';

export function reviewStatement(
  statement: Awaited<ReturnType<typeof readStatement>>,
  confirmation?: string,
) {
  const { database } = storagePaths();
  const client = new Database(database, { readonly: !confirmation, fileMustExist: true });
  try {
    const db = drizzle(client);
    if (!hasFinancialSchema(db))
      throw new StatementError('Actualiza la base de datos antes de importar.');
    return db.transaction(
      (tx) => {
        const snapshot = client.serialize();
        const token = createHash('sha256')
          .update(statement.fileHash)
          .update(snapshot)
          .digest('hex');
        if (confirmation && token !== confirmation)
          throw new StatementError('El extracto o tus datos han cambiado. Revisa de nuevo el PDF.');
        const info = { start: statement.start, end: statement.end, total: statement.rows.length };
        if (confirmation) {
          const folder = mkdtempSync(join(dirname(database), 'before-statement-'));
          const path = join(folder, 'backup.sqlite');
          writeFileSync(path, snapshot, { flag: 'wx', mode: 0o600 });
          if (!readFileSync(path).equals(snapshot))
            throw new StatementError('No se pudo verificar la copia de seguridad.');
          return { ...info, ...importStatement(tx, statement), token: null };
        }
        const copy = new Database(snapshot);
        try {
          const result = importStatement(drizzle(copy), statement);
          return { ...info, ...result, token: result.duplicate ? null : token };
        } finally {
          copy.close();
        }
      },
      { behavior: confirmation ? 'immediate' : 'deferred' },
    );
  } finally {
    client.close();
  }
}

export type StatementReview = ReturnType<typeof reviewStatement>;

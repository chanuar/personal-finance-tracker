import 'server-only';

import { mkdirSync, readdirSync } from 'node:fs';
import { sql } from 'drizzle-orm';
import { hasFinancialSchema, openDatabase } from './database/client';
import { storagePaths } from './storage';

export function isBankingConfigured(appId?: string, redirectUrl?: string) {
  return (
    /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(appId ?? '') &&
    redirectUrl === 'https://localhost:3000/callback'
  );
}

export function pemFiles(keys: string) {
  return readdirSync(keys, { withFileTypes: true }).filter(
    (file) => file.isFile() && /\.pem$/i.test(file.name),
  );
}

export function getSetupStatus() {
  const configured = isBankingConfigured(
    process.env.ENABLE_BANKING_APP_ID,
    process.env.ENABLE_BANKING_REDIRECT_URL,
  );
  const { database, keys, statements } = storagePaths();
  for (const dir of [keys, statements]) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  const keyCount = pemFiles(keys).length;

  const db = openDatabase(database);
  try {
    db.get(sql`PRAGMA schema_version`);
    return { configured, keyCount, ready: hasFinancialSchema(db) };
  } finally {
    db.$client.close();
  }
}

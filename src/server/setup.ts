import 'server-only';

import { mkdirSync, readdirSync } from 'node:fs';
import { sql } from 'drizzle-orm';
import { openDatabase } from './database/client';
import { storagePaths } from './storage';

export function getSetupStatus() {
  const appId = process.env.ENABLE_BANKING_APP_ID ?? '';
  const configured =
    /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(appId) &&
    process.env.ENABLE_BANKING_REDIRECT_URL === 'https://localhost:3000/callback';

  const { database, keys, statements } = storagePaths();
  for (const dir of [keys, statements]) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  const keyCount = readdirSync(keys, { withFileTypes: true }).filter(
    (file) => file.isFile() && /\.pem$/i.test(file.name),
  ).length;

  const db = openDatabase(database);
  try {
    db.get(sql`PRAGMA schema_version`);
    return { configured, keyCount };
  } finally {
    db.$client.close();
  }
}

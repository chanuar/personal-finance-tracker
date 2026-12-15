import { defineConfig } from 'drizzle-kit';
import { storagePaths } from './src/server/storage';

export default defineConfig({
  dialect: 'sqlite',
  schema: './src/server/database/schema.ts',
  out: './drizzle',
  dbCredentials: { url: storagePaths().database },
});

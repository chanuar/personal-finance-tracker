import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, sep } from 'node:path';

export function storagePaths() {
  const base = process.env.LOCALAPPDATA || join(homedir(), '.local', 'share');
  const root = join(base, 'PersonalFinanceTracker');
  const fromRepo = relative(process.cwd(), root);
  const outsideRepo = isAbsolute(fromRepo) || fromRepo.startsWith('..' + sep);
  if (!isAbsolute(root) || !outsideRepo) {
    throw new Error('Local storage must be outside the project.');
  }

  mkdirSync(root, { recursive: true, mode: 0o700 });
  return {
    database: join(root, 'finance.sqlite'),
    keys: join(root, 'keys'),
    statements: join(root, 'statements'),
  };
}

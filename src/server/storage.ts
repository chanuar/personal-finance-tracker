import { lstatSync, mkdirSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, sep } from 'node:path';

function requireExternalPath(root: string) {
  const fromRepo = relative(realpathSync(process.cwd()), root);
  const outsideRepo = isAbsolute(fromRepo) || fromRepo.startsWith('..' + sep);
  if (!isAbsolute(root) || !outsideRepo) {
    throw new Error('Local storage must be outside the project.');
  }
}

export function storagePaths() {
  const base = process.env.LOCALAPPDATA || join(homedir(), '.local', 'share');
  const root = join(base, 'PersonalFinanceTracker');
  requireExternalPath(root);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  requireExternalPath(realpathSync(root));
  const paths = {
    database: join(root, 'finance.sqlite'),
    keys: join(root, 'keys'),
    statements: join(root, 'statements'),
    tls: join(root, 'tls'),
  };
  for (const path of Object.values(paths)) {
    if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) {
      throw new Error('Local storage cannot use symbolic links.');
    }
  }
  return paths;
}

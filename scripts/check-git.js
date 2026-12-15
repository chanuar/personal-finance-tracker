import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const header =
  /^(build|chore|ci|docs|feat|fix|perf|refactor|revert|style|test)(\([a-z0-9][a-z0-9._/-]*\))?!?: \S.*$/;
const credentials = [
  '-----BEGIN ([A-Z0-9 ]+ )?PRIVATE KEY-----',
  'github_pat_[a-z0-9_]{40,}|gh[pousr]_[a-z0-9]{30,}|npm_[a-z0-9]{30,}',
  '(AKIA|ASIA)[A-Z0-9]{16}|sk-[a-z0-9_-]{20,}',
  'eyJ[a-z0-9_-]{10,}\\.eyJ[a-z0-9_-]{10,}\\.[a-z0-9_-]{10,}',
  'enable_banking_app_id["\\x27]?\\s*[:=]\\s*["\\x27]?[a-f0-9-]{36}',
  '(api[_-]?key|password|client[_-]?secret|access[_-]?token|refresh[_-]?token|private[_-]?key)\\s*=\\s*[a-z0-9_+/=-]{8,}(\\s|$)',
  '(api[_-]?key|password|client[_-]?secret|access[_-]?token|refresh[_-]?token|private[_-]?key)["\\x27]?\\s*[:=]\\s*["\\x27][^"\\x27\\s]{8,}',
  '://[^/\\s:]+:[^/\\s@]+@',
].join('|');

function fail(reason) {
  console.error(reason);
  process.exit(1);
}

function git(args, input, allowNoMatch = false) {
  const result = spawnSync('git', args, { input, encoding: 'utf8' });
  if (result.status === 1 && allowNoMatch) return '';
  if (result.status !== 0) fail('Git check failed at ' + args[0]);
  return result.stdout;
}

function checkMessage(message) {
  const subject = message.split(/\r?\n/, 1)[0].trimEnd();
  if (subject.length > 72 || !header.test(subject)) {
    fail(
      'Use a Conventional Commit of at most 72 characters, e.g. feat(db): store account balances',
    );
  }
  if (new RegExp(credentials, 'i').test(message)) fail('Possible credential in commit message.');
}

function checkFiles(commit) {
  const paths = git(commit ? ['ls-tree', '-rz', '--name-only', commit] : ['ls-files', '-z']);
  const privatePath =
    /(^|\/)(\.env(?!\.example$)[^/]*|PLAN\.md|[^/]+\.(pem|key|p12|pfx|sqlite.*|db(-.*)?))$/i;
  if (
    paths.split('\0').some((path) => privatePath.test(path)) ||
    git(['check-ignore', '--no-index', '--stdin', '-z'], paths, true)
  ) {
    fail('Ignored file in ' + (commit || 'the index') + '. Keep private files out of Git.');
  }
  const matches = git(
    ['grep', '-ailP', '-e', credentials, commit || '--cached', '--'],
    undefined,
    true,
  );
  if (matches) fail('Possible credential in:\n' + matches.trim());
}

function checkCommits(range) {
  for (const hash of git(['rev-list', ...range])
    .trim()
    .split('\n')
    .filter(Boolean)) {
    checkMessage(git(['show', '-s', '--format=%B', hash]));
    checkFiles(hash);
  }
}

const [, , mode, file] = process.argv;
if (mode === 'staged') checkFiles();
else if (mode === 'message') checkMessage(readFileSync(file, 'utf8'));
else if (mode === 'history') checkCommits(['--all']);
else if (mode === 'push') {
  for (const ref of readFileSync(0, 'utf8').trim().split('\n').filter(Boolean)) {
    const [, local, , remote] = ref.split(' ');
    if (/^0+$/.test(local)) continue;
    checkCommits(/^0+$/.test(remote) ? [local] : [remote + '..' + local]);
  }
} else fail('Expected staged, message, history or push.');

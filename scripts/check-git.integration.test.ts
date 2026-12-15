import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';

const env = { ...process.env };
for (const name of execFileSync('git', ['rev-parse', '--local-env-vars'], { encoding: 'utf8' })
  .trim()
  .split(/\r?\n/)) {
  delete env[name];
}

let cwd: string;
const git = (...args: string[]) =>
  execFileSync('git', args, {
    cwd,
    env,
    encoding: 'utf8',
    stdio: 'pipe',
  }).trim();

function check(mode: string, input = '') {
  const script = resolve('scripts/check-git.js');
  const message = join(cwd, '.git', 'COMMIT_EDITMSG');
  if (mode === 'message') writeFileSync(message, input);
  return spawnSync(process.execPath, [script, mode, message], {
    cwd,
    env,
    input,
    encoding: 'utf8',
  });
}

beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), 'finance-git-'));
  git('init', '--quiet');
  copyFileSync('.gitignore', join(cwd, '.gitignore'));
  git('add', '.gitignore');
});

afterEach(() => rmSync(cwd, { recursive: true, force: true }));

test('accepts a scoped breaking change and rejects invalid or empty subjects', () => {
  expect(check('message', 'feat(db)!: replace schema\n\nDetails').status).toBe(0);
  for (const message of ['update', 'oops: update', 'fix: ', 'fix: ' + 'x'.repeat(68)]) {
    expect(check('message', message).stderr).toContain('Conventional Commit');
  }
});

test('checks commit bodies without echoing credentials', () => {
  const token = 'ghp_' + 'a'.repeat(36);
  const result = check('message', 'docs: explain configuration\n\n' + token);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('credential');
  expect(result.stderr + result.stdout).not.toContain(token);
});

test('rejects forced private files while allowing the empty env template', () => {
  copyFileSync('.env.example', join(cwd, '.env.example'));
  git('add', '.env.example');
  expect(check('staged').status).toBe(0);
  writeFileSync(join(cwd, '.env.local'), '');
  git('add', '-f', '.env.local');
  expect(check('staged').stderr).toContain('Ignored file');
});

test('checks staged contents even if the working file is clean, without printing the key', () => {
  const value = ['-----BEGIN', 'RSA PRIVATE KEY-----'].join(' ');
  const path = join(cwd, 'notes.txt');
  writeFileSync(path, value);
  git('add', 'notes.txt');
  writeFileSync(path, 'safe');
  const result = check('staged');
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('notes.txt');
  expect(result.stderr + result.stdout).not.toContain(value);
  git('add', 'notes.txt');
  expect(check('staged').status).toBe(0);
});

test('blocks a push containing a credential removed by a later commit', () => {
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'commit.gpgSign', 'false');
  const path = join(cwd, 'notes.txt');
  writeFileSync(path, ['API_KEY', 'synthetic123'].join('='));
  git('add', 'notes.txt');
  git('commit', '-qm', 'docs: add notes');
  const previous = git('rev-parse', 'HEAD');
  writeFileSync(path, 'safe');
  git('commit', '-qam', 'docs: update notes');
  const head = git('rev-parse', 'HEAD');
  const ref = 'refs/heads/main ' + head + ' refs/heads/main ';
  expect(check('push', ref + '0'.repeat(40) + '\n').stderr).toContain('Possible credential');
  expect(check('push', ref + previous + '\n').status).toBe(0);
});

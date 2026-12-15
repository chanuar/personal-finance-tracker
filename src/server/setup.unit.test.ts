import { expect, test, vi } from 'vitest';
import { isBankingConfigured } from './setup';

vi.mock('server-only', () => ({}));

const id = '00000000-0000-4000-8000-000000000000';
const callback = 'https://localhost:3000/callback';

test('accepts a complete application ID with the registered local callback', () => {
  expect(isBankingConfigured(id, callback)).toBe(true);
});

test.each([
  [undefined, callback],
  [id.slice(1), callback],
  ['z' + id.slice(1), callback],
  [id, undefined],
  [id, callback.replace('https:', 'http:')],
  [id, callback.replace('localhost', 'localhost.example.org')],
  [id, callback + '?next=elsewhere'],
])('rejects invalid banking configuration (%s, %s)', (appId, redirectUrl) => {
  expect(isBankingConfigured(appId, redirectUrl)).toBe(false);
});

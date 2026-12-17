import 'server-only';

import { createPrivateKey, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isBankingConfigured, pemFiles } from '../setup';
import { storagePaths } from '../storage';

export const bankNames = ['Trade Republic', 'imagin', 'Revolut'];

export function requireValid(condition: unknown): asserts condition {
  if (!condition) throw new Error('Invalid banking data');
}

export function record(value: unknown): Record<string, unknown> {
  requireValid(value && typeof value === 'object' && !Array.isArray(value));
  return value as Record<string, unknown>;
}

export function list(value: unknown) {
  requireValid(Array.isArray(value));
  return value.map(record);
}

export function identifier(value: unknown) {
  requireValid(
    typeof value === 'string' && /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(value),
  );
  return value;
}

function encode(value: object) {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

export function enableBanking() {
  const { ENABLE_BANKING_APP_ID: kid, ENABLE_BANKING_REDIRECT_URL: redirect_url } = process.env;
  requireValid(isBankingConfigured(kid, redirect_url));
  const { keys } = storagePaths();
  const files = pemFiles(keys);
  requireValid(files.length === 1 && files[0]);
  const key = createPrivateKey(readFileSync(join(keys, files[0].name)));
  requireValid(
    key.asymmetricKeyType === 'rsa' && (key.asymmetricKeyDetails?.modulusLength ?? 0) >= 2048,
  );
  const header = encode({ typ: 'JWT', alg: 'RS256', kid });

  async function request(path: string, method = 'GET', body?: object) {
    const iat = Math.floor(Date.now() / 1000);
    const claims = encode({
      iss: 'enablebanking.com',
      aud: 'api.enablebanking.com',
      iat,
      exp: iat + 300,
    });
    const data = header + '.' + claims;
    const token = data + '.' + sign('sha256', Buffer.from(data), key).toString('base64url');
    try {
      const response = await fetch('https://api.enablebanking.com' + path, {
        method,
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.timeout(60000),
      });
      requireValid(response.ok);
      return record(await response.json());
    } catch {
      throw new Error('Bank request failed');
    }
  }

  return {
    async authorize(bank: string, state: string) {
      requireValid(bankNames.includes(bank));
      const app = await request('/application');
      requireValid(
        app.kid === kid &&
          app.active === true &&
          app.environment === 'PRODUCTION' &&
          Array.isArray(app.services) &&
          app.services.includes('AIS') &&
          Array.isArray(app.redirect_urls) &&
          app.redirect_urls.includes(redirect_url),
      );
      const directory = await request('/aspsps?country=ES&psu_type=personal&service=AIS');
      const match = list(directory.aspsps).find(
        (item) => item.name === bank && item.country === 'ES',
      );
      const seconds = match?.maximum_consent_validity;
      requireValid(typeof seconds === 'number' && Number.isSafeInteger(seconds) && seconds > 0);
      const result = await request('/auth', 'POST', {
        aspsp: { name: bank, country: 'ES' },
        state,
        redirect_url,
        psu_type: 'personal',
        access: {
          balances: true,
          transactions: true,
          valid_until: new Date(Date.now() + Math.min(seconds, 180 * 86400) * 1000).toISOString(),
        },
      });
      requireValid(typeof result.url === 'string');
      const url = new URL(result.url);
      requireValid(
        url.protocol === 'https:' &&
          !url.username &&
          !url.password &&
          (url.origin === 'https://auth.enablebanking.com' ||
            url.origin === 'https://tilisy.enablebanking.com' ||
            (bank === 'Revolut' && url.origin === 'https://oba.revolut.com')),
      );
      return url.href;
    },
    exchange: (code: string) => request('/sessions', 'POST', { code }),
    session: (id: string) => request('/sessions/' + identifier(id)),
    async revoke(id: string) {
      const result = await request('/sessions/' + identifier(id), 'DELETE');
      requireValid(result.message === 'OK');
    },
    async balances(uid: string) {
      return list((await request('/accounts/' + identifier(uid) + '/balances')).balances);
    },
    async history(uid: string, range?: { date_from: string; date_to?: string }) {
      const query = new URLSearchParams({
        transaction_status: 'BOOK',
        ...(range ?? { strategy: 'longest' }),
      });
      const seen = new Set<string>();
      const rows = [];
      while (true) {
        const page = await request('/accounts/' + identifier(uid) + '/transactions?' + query);
        rows.push(...list(page.transactions));
        const next = page.continuation_key;
        if (next == null) return rows;
        requireValid(typeof next === 'string' && next.length && !seen.has(next) && seen.size < 99);
        seen.add(next);
        query.set('continuation_key', next);
      }
    },
  };
}

export type BankingClient = ReturnType<typeof enableBanking>;

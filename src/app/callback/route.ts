import type { NextRequest } from 'next/server';
import { bankNames, enableBanking, requireValid } from '../../server/banking/client';
import { begin, complete, disconnect, lifetime, origin } from '../../server/banking/consent';
import { sync } from '../../server/banking/sync';
import { openDatabase } from '../../server/database/client';
import { storagePaths } from '../../server/storage';

const cookie = '__Host-consent';
const headers = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' };
function redirect(location: string, secret?: string) {
  const response = new Response(null, { status: 303, headers: { ...headers, Location: location } });
  if (secret !== undefined)
    response.headers.set(
      'Set-Cookie',
      cookie +
        '=' +
        secret +
        '; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=' +
        (secret ? lifetime : 0),
    );
  return response;
}

async function handle(request: NextRequest) {
  const post = request.method === 'POST';
  if (
    process.env.LOCAL_BANK_HTTPS !== '1' ||
    request.headers.get('host') !== 'localhost:3000' ||
    (post &&
      (request.headers.get('origin') !== origin ||
        request.headers.get('content-type')?.split(';')[0] !== 'application/x-www-form-urlencoded'))
  ) {
    return new Response(null, { status: 403, headers });
  }
  let automatic = false;
  try {
    const form = post ? await request.formData() : null;
    const action = form?.get('action');
    automatic = action === 'sync';
    const db = openDatabase(storagePaths().database);
    try {
      const client = enableBanking();
      if (automatic) {
        const results = await Promise.allSettled(bankNames.map((bank) => sync(db, client, bank)));
        const failed = results.some((result) => result.status === 'rejected');
        return new Response(null, {
          status: failed
            ? 502
            : results.some((result) => result.status === 'fulfilled' && result.value)
              ? 200
              : 204,
          headers,
        });
      }
      if (!post || action === 'mobile') {
        const url = post
          ? form?.get('callback')
          : origin + '/callback' + new URL(request.url).search;
        requireValid(typeof url === 'string');
        await complete(db, client, url, request.cookies.get(cookie)?.value ?? '');
        return redirect('/?result=connected', '');
      }
      const bank = form?.get('bank');
      requireValid(typeof bank === 'string' && bankNames.includes(bank));
      if (action === 'connect') {
        const { url, secret } = await begin(db, client, bank);
        return redirect(url, secret);
      }
      if (action === 'disconnect') {
        await disconnect(db, client, bank);
        return redirect('/?result=disconnected');
      }
      requireValid(action === 'older' && (await sync(db, client, bank, true)));
      return redirect('/?result=history');
    } finally {
      db.$client.close();
    }
  } catch {
    return automatic ? new Response(null, { status: 502, headers }) : redirect('/?result=failed');
  }
}

export { handle as GET, handle as POST };

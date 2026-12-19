import { dashboard } from '../../../server/dashboard';
import { openDatabase, hasFinancialSchema } from '../../../server/database/client';
import { storagePaths } from '../../../server/storage';

export async function POST(request: Request) {
  const host = request.headers.get('host');
  const protocol = process.env.LOCAL_BANK_HTTPS === '1' ? 'https' : 'http';
  if (
    !host ||
    !/^(localhost|127\.0\.0\.1):\d+$/.test(host) ||
    request.headers.get('origin') !== protocol + '://' + host ||
    request.headers.get('content-type') !== 'application/json'
  )
    return new Response(null, { status: 403 });
  const body = await request.json().catch(() => null);
  if (
    !body ||
    typeof body !== 'object' ||
    Array.isArray(body) ||
    (body.month !== undefined &&
      (typeof body.month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(body.month))) ||
    (body.currency !== undefined &&
      (typeof body.currency !== 'string' || !/^[A-Z]{3}$/.test(body.currency)))
  )
    return new Response(null, { status: 400 });
  try {
    const db = openDatabase(storagePaths().database);
    try {
      db.$client.pragma('query_only = ON');
      const report = hasFinancialSchema(db) ? dashboard(db, body.month, body.currency) : null;
      return Response.json(report, { headers: { 'Cache-Control': 'private, no-store' } });
    } finally {
      db.$client.close();
    }
  } catch {
    return new Response(null, { status: 503 });
  }
}

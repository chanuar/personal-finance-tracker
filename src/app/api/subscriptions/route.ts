import { openDatabase } from '../../../server/database/client';
import { storagePaths } from '../../../server/storage';
import { changeSubscription, readSubscriptions, validPlan } from '../../../server/subscriptions';
import { isLocal } from '../local';

async function handle(request: Request) {
  if (!isLocal(request)) return new Response(null, { status: 403 });
  const body = await request.json().catch(() => null);
  if (typeof body?.currency !== 'string' || !/^[A-Z]{3}$/.test(body.currency))
    return new Response(null, { status: 400 });
  const edit = request.method === 'PATCH';
  if (
    edit &&
    (!['save', 'archive', 'restore', 'dismiss'].includes(body.action) ||
      (body.action === 'save' && !validPlan(body.plan)) ||
      ((body.action !== 'save' || body.ref !== undefined) &&
        (typeof body.ref !== 'string' || !/^[a-f0-9]{64}$/.test(body.ref))))
  ) {
    return new Response(null, { status: 400 });
  }
  try {
    const db = openDatabase(storagePaths().database);
    try {
      if (
        !db.$client
          .prepare("select 1 from transactions where status='booked' and currency=? limit 1")
          .get(body.currency)
      )
        return new Response(null, { status: 400 });
      if (edit && !changeSubscription(db, body.currency, body))
        return new Response(null, { status: 409 });
      return Response.json(readSubscriptions(db, body.currency), {
        headers: { 'Cache-Control': 'private, no-store' },
      });
    } finally {
      db.$client.close();
    }
  } catch {
    return new Response(null, { status: 503 });
  }
}
export { handle as POST, handle as PATCH };

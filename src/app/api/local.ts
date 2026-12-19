import 'server-only';

export function isLocal(request: Request, type = 'application/json') {
  const host = request.headers.get('host');
  const protocol = process.env.LOCAL_BANK_HTTPS === '1' ? 'https' : 'http';
  return (
    host &&
    /^(localhost|127\.0\.0\.1):\d+$/.test(host) &&
    request.headers.get('origin') === protocol + '://' + host &&
    request.headers.get('content-type') === type
  );
}

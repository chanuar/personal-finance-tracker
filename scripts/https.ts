import { lstatSync, readFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { join } from 'node:path';
import next from 'next';
import { storagePaths } from '../src/server/storage.ts';

async function start() {
  const { tls } = storagePaths();
  function pem(name: string) {
    const path = join(tls, name);
    if (!lstatSync(path).isFile()) throw new Error();
    return readFileSync(path);
  }
  const server = createServer({ key: pem('localhost-key.pem'), cert: pem('localhost.pem') });
  process.env.LOCAL_BANK_HTTPS = '1';
  const app = next({ dev: false, hostname: 'localhost', port: 3000 });
  await app.prepare();
  const handle = app.getRequestHandler();
  server.on('request', (request, response) => {
    response.setHeader('Referrer-Policy', 'same-origin');
    response.setHeader('X-Frame-Options', 'DENY');
    if (
      request.headers.host !== 'localhost:3000' ||
      !request.url?.startsWith('/') ||
      request.url.startsWith('//')
    ) {
      response.writeHead(403).end();
      return;
    }
    void handle(request, response).catch(() => response.destroy());
  });
  server.on('error', () => {
    console.error('No se pudo abrir el puerto local 3000.');
    process.exit(1);
  });
  server.listen(3000, '127.0.0.1', () => console.log('https://localhost:3000'));
}
start().catch(() => {
  console.error(
    'Comprueba los certificados locales y ejecuta npm run build antes de iniciar la app.',
  );
  process.exit(1);
});

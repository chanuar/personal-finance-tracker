import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import next from 'next';
import { chromium } from 'playwright';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import {
  accounts,
  banks,
  categories,
  transactions,
  transactionLinks,
  statementImports,
  transactionSources,
  balances,
} from '../src/server/database/schema.ts';
import { storagePaths } from '../src/server/storage.ts';
import { syntheticPdf } from './statement-fixture.ts';

const browser = await chromium.launch();
const root = mkdtempSync(join(tmpdir(), 'pulso-browser-'));
process.env.LOCALAPPDATA = root;
process.env.LOCAL_BANK_HTTPS = '0';
process.env.ENABLE_BANKING_APP_ID = '';
const app = next({ dev: false, hostname: '127.0.0.1' });
const server = createServer();
const issues = [];
try {
  const { database } = storagePaths();
  assert.equal(database, join(root, 'PersonalFinanceTracker', 'finance.sqlite'));
  const db = drizzle(database);
  try {
    migrate(db, { migrationsFolder: 'drizzle' });
    db.insert(banks)
      .values(['imagin', 'Revolut'].map((name) => ({ name, country: 'ES' })))
      .run();
    const currency = 'EUR';
    db.insert(accounts)
      .values([1, 2].map((bankId) => ({ name: 'Test', bankId, currency })))
      .run();
    db.insert(accounts).values({ name: 'Test', bankId: 2, currency: 'USD' }).run();
    db.insert(balances)
      .values({
        accountId: 3,
        amountMinor: 12345,
        currency: 'USD',
        kind: 'ITBD',
        capturedAt: new Date('2026-03-05T12:00:00'),
      })
      .run();
    const base = { accountId: 1, status: 'booked', currency, bookingDate: '2026-03-03' };
    db.insert(transactions)
      .values([
        { ...base, amountMinor: 100000, description: 'Nómina' },
        { ...base, amountMinor: 800, description: 'Bizum', counterparty: 'Example Person' },
        { ...base, amountMinor: -10000, description: 'Transferencia' },
        { ...base, accountId: 2, amountMinor: 10000, description: 'Transferencia' },
        { ...base, accountId: 2, amountMinor: -2600, description: 'Café Prueba' },
        {
          ...base,
          accountId: 2,
          amountMinor: -1000,
          description: 'Supermercado',
          bookingDate: '2026-02-28',
        },
      ])
      .run();
    db.insert(transactions)
      .values(
        Array.from({ length: 10 }, (_, i) => ({
          ...base,
          amountMinor: -400,
          description: 'Sample',
          bookingDate: new Date(Date.UTC(2025, 3 + i, 3)).toISOString().slice(0, 10),
        })),
      )
      .run();
    db.insert(transactionLinks)
      .values({ debitId: 3, creditId: 4, amountMinor: 10000, kind: 'transfer' })
      .run();
    db.insert(balances)
      .values({
        accountId: 1,
        amountMinor: 40000,
        currency,
        kind: 'ITBD',
        capturedAt: new Date('2025-02-20T12:00:00'),
      })
      .run();
    db.insert(balances)
      .values(
        [1, 2].map((accountId) => ({
          accountId,
          amountMinor: accountId === 1 ? 95000 : 25000,
          currency,
          kind: accountId === 1 ? 'ITBD' : 'ITAV',
          referenceDate: accountId === 1 ? null : '2026-03-04',
          capturedAt: new Date('2026-03-05T12:00:00'),
        })),
      )
      .run();
  } finally {
    db.$client.close();
  }
  await app.prepare();
  server.on('request', app.getRequestHandler());
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = 'http://127.0.0.1:' + server.address().port;
  const page = await browser.newPage({
    viewport: { width: 1366, height: 900 },
    reducedMotion: 'reduce',
  });
  page.setDefaultTimeout(6000);
  page.on('pageerror', (error) => issues.push(error.message));
  const button = (name) => page.getByRole('button', { name, exact: true });
  const click = (name) => button(name).click();
  const wait = async (text) => page.getByText(text, { exact: true }).first().waitFor();
  let scans = 0;
  const scan = async (label) => {
    scans++;
    if (!(await page.evaluate(() => !!window.axe)))
      await page.addScriptTag({ path: 'node_modules/axe-core/axe.min.js' });
    const findings = await page.evaluate(async () => {
      const result = await window.axe.run({
        runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'],
      });
      return result.violations.map((v) => [
        v.id,
        v.nodes.length,
        v.nodes[0].target,
        v.nodes[0].failureSummary,
      ]);
    });
    if (findings.length) {
      console.log(label, JSON.stringify(findings));
      issues.push(label);
    }
    const overflow = await page.evaluate(() =>
      [document.documentElement, ...document.querySelectorAll('main,.stage,dialog[open]')].some(
        (el) => el.scrollWidth > el.clientWidth + 2,
      ),
    );
    if (overflow) issues.push('Horizontal overflow: ' + label);
  };
  const response = await page.goto(url);
  assert.equal(response.headers()['x-content-type-options'], 'nosniff');
  assert.match(response.headers()['content-security-policy'], /frame-ancestors 'none'/);
  const denied = await fetch(url + '/api/dashboard', {
    method: 'POST',
    body: '{}',
    headers: { origin: 'https://outside.test', 'content-type': 'application/json' },
  });
  assert.equal(denied.status, 403);
  await wait('Gasto diario');
  await page.keyboard.press('Tab');
  assert.equal(
    await page.evaluate(() => document.activeElement.textContent),
    'Saltar al contenido',
  );
  await page.keyboard.press('Enter');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'main-content');
  await scan('Resumen');
  await click('Líneas');
  const day = page.locator('.points button').first();
  await day.focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  await wait('2 de marzo');
  await scan('Detalle diario');
  await page.keyboard.press('Escape');
  assert.equal(
    await page.evaluate(() =>
      document.activeElement.getAttribute('aria-label')?.startsWith('2 de marzo'),
    ),
    true,
  );
  await click('Movimientos');
  await page
    .locator('input[type=file]')
    .setInputFiles({ name: 'sample.pdf', mimeType: 'application/pdf', buffer: syntheticPdf() });
  await wait('Los saldos y totales cuadran. Aún no se ha guardado nada.');
  await scan('Extracto');
  await click('Confirmar importación');
  await wait('Importación completada. Copia de seguridad verificada.');
  await click('Cerrar extracto');
  await wait('Synthetic Merchant');
  await page.locator('button.row').filter({ hasText: 'Synthetic Merchant' }).click();
  await page.getByText('Marcar como traspaso propio', { exact: true }).click();
  await scan('Traspaso sin contrapartida');
  await click('Confirmar cuenta propia');
  await wait('Traspaso propio guardado');
  await page.locator('dialog').waitFor({ state: 'detached' });
  await page.reload();
  await page.locator('button.row').filter({ hasText: 'Trade Republic' }).click();
  await wait(/Marcado como propio sin vincular la otra parte/);
  await page.getByText('Quitar marca de traspaso', { exact: true }).click();
  await click('Retirar marca');
  await wait('Marca de traspaso retirada');
  await wait('Synthetic Merchant');
  await page.getByLabel('Buscar movimientos').fill('Synthetic');
  await click('Seleccionar');
  await click('Marcar todos');
  await page.getByLabel('Asignar categoría').selectOption({ label: 'Personal' });
  await click('Aplicar a 1');
  await wait('Categoría guardada');
  await page
    .locator('button.row')
    .filter({ hasText: 'Synthetic Merchant' })
    .filter({ hasText: 'Personal' })
    .waitFor();
  await click('Limpiar');
  const category = page.getByLabel('Categoría', { exact: true });
  await category.selectOption({ label: 'Personal' });
  await page.locator('button.row').click();
  await page.getByText('Editar categoría', { exact: true }).click();
  await page.getByLabel('Asignar categoría').selectOption({ label: 'Compras' });
  await click('Guardar categoría');
  await page.locator('dialog').waitFor({ state: 'detached' });
  assert.equal(await category.inputValue(), '');
  assert.equal(await page.locator('button.row').count(), 6);
  await click('Cuentas');
  await page.getByLabel('Divisa').selectOption('USD');
  await page
    .locator('.allocation')
    .getByText(/123,45/)
    .waitFor();
  await click('Resumen');
  await wait('Gasto diario');
  assert.equal(await page.getByLabel('Divisa').count(), 0);
  await click('Cuentas');
  await page.locator('button.bookRow').filter({ hasText: 'imagin' }).click();
  await page.locator('.accountPair .entry').filter({ hasText: 'Example Person' }).click();
  await page.getByText('Marcar como reembolso').click();
  const purchaseMonths = page.getByLabel('Mes de la compra').locator('option');
  assert.equal(await purchaseMonths.count(), 12);
  assert.equal(await purchaseMonths.last().getAttribute('value'), '2025-04');
  await page.locator('.choices button').filter({ hasText: 'Prueba' }).click();
  const reimbursement = page.getByLabel('Importe a vincular (EUR)');
  assert.equal(await reimbursement.inputValue(), '8,00');
  await reimbursement.fill('8,001');
  assert.equal(await button('Vincular reembolso').isDisabled(), true);
  await reimbursement.fill('8.0');
  await scan('Reembolso');
  await click('Vincular reembolso');
  await wait('Reembolso vinculado');
  await page.locator('dialog').waitFor({ state: 'detached' });
  await click('Resumen');
  await page.locator('.overview').getByText(/23,00/).waitFor();
  assert.deepEqual(
    (await page.locator('.overview .money').allTextContents()).map((s) => s.replace(/\s/g, '')),
    ['23,00€', '1.000,00€', '977,00€', '977,00€'],
  );
  await click('Ocultar importes');
  await scan('Modo privado');
  await page.reload();
  await button('Mostrar importes').waitFor();
  assert.doesNotMatch(await page.locator('main').innerText(), /Prueba|Example Person|Merchant|€/);
  await page.getByRole('link', { name: 'Configuración y conexiones' }).click();
  await click('← Volver a Pulso');
  await button('Mostrar importes').waitFor();
  assert.doesNotMatch(await page.locator('main').innerText(), /Prueba|Example Person|Merchant|€/);
  assert.doesNotMatch(await page.locator('.points button').first().getAttribute('aria-label'), /€/);
  await click('Movimientos');
  assert.doesNotMatch(await page.locator('main').innerText(), /Prueba|Example Person|Merchant|€/);
  await click('Bizum');
  await page.locator('button.row').first().click();
  assert.doesNotMatch(await page.locator('dialog').innerText(), /Prueba|Example Person|Merchant|€/);
  await page.keyboard.press('Escape');
  await click('Mostrar importes');
  await click('Suscripciones');
  await click('+ Añadir');
  await page.getByLabel('Servicio').fill('Nube');
  const fee = page.getByLabel('Cuota (EUR)');
  await fee.fill('7,501');
  await click('Guardar');
  await wait('Revisa el importe y los decimales de la cuota.');
  await fee.fill('7,50');
  await click('Ocultar importes');
  assert.equal(await page.getByLabel('Servicio').isVisible(), false);
  assert.equal(await fee.isVisible(), false);
  await click('Mostrar importes');
  assert.equal(await page.getByLabel('Servicio').inputValue(), 'Nube');
  assert.equal(await fee.inputValue(), '7,50');
  await scan('Alta de suscripción');
  await click('Guardar');
  await wait('Suscripción guardada.');
  await page.locator('p[role=status]:focus').waitFor();
  await page.reload();
  await wait('Nube');
  assert.match(await page.locator('.headline').innerText(), /90,00/);
  await click('Archivar Nube');
  await page.getByText('Archivadas y descartadas', { exact: false }).click();
  await click('Reactivar Nube');
  await wait('Se ha restaurado el seguimiento.');
  for (const width of [1366, 360, 320]) {
    await page.setViewportSize({ width, height: 850 });
    for (const [tab, ready] of [
      ['Suscripciones', 'Nube'],
      ['Resumen', 'Gasto diario'],
      ['Evolución', '.axes'],
      ['Comparar', 'Balance del mes'],
      ['Cuentas', 'Histórico de saldos'],
      ['Detalle', /Saldo del mes anterior/],
      ['Movimientos', 'Synthetic Merchant'],
      ['Bizum', 'Gastos compartidos'],
    ]) {
      await click(tab);
      if (tab === 'Evolución') await page.locator(ready).waitFor();
      else await wait(ready);
      await scan(tab + ' ' + width);
      if (tab === 'Cuentas') {
        assert.match(await page.locator('.allocation .big').innerText(), /1\.295,00/);
        assert.equal(await page.locator('.accountPair .entry').count(), 1);
        const history = page.locator('.coverage');
        assert.ok(await history.evaluate((el) => el.scrollWidth <= el.clientWidth));
        const cell = (name) => history.getByRole('button', { name });
        const booked = cell(/imagin · marzo de 2026 · EUR · Contable · Captura 5 mar/);
        const available = cell(/Revolut · marzo de 2026 · EUR · Disponible · 4 mar/);
        const gap = cell(/imagin · abril de 2026 · EUR · Sin saldo registrado/);
        assert.equal(await booked.innerText(), 'C');
        assert.equal(await available.innerText(), 'D');
        assert.equal(
          await cell(/Trade Republic · marzo de 2026 · EUR · Extracto/).innerText(),
          'E',
        );
        assert.ok(await gap.isDisabled());
        assert.equal(await gap.innerText(), '');
      }
      if (tab === 'Evolución' && width === 1366) {
        await click('3 meses');
        await click('Barras');
        assert.equal(await page.locator('.slot .bar').count(), 3);
        await click('12 meses');
        await click('Líneas');
      }
      if (tab === 'Resumen' && width === 360) {
        await page.getByLabel('Ver detalle por día').selectOption('31');
        await wait('31 de marzo');
        await page.keyboard.press('Escape');
      }
    }
  }
  const reviewDb = drizzle(database);
  try {
    const sample = {
      accountId: 1,
      currency: 'EUR',
      bookingDate: '2026-04-04',
      status: 'booked',
      description: 'Transferencia',
      counterparty: 'Example Owner',
      amountMinor: -350,
    };
    reviewDb
      .insert(transactions)
      .values([
        { ...sample, note: 'Primera compra' },
        { ...sample, note: 'Otra compra' },
        { ...sample, accountId: 2, amountMinor: 350 },
      ])
      .run();
    const statement = reviewDb
      .insert(statementImports)
      .values({ accountId: 1, fileHash: 'b'.repeat(64), importedAt: new Date() })
      .returning()
      .get();
    reviewDb
      .insert(transactionSources)
      .values({ ...sample, statementId: statement.id, sourceKey: '2026-04-04/1/650' })
      .run();
    const equipment = reviewDb.insert(categories).values({ name: 'Equipo' }).returning().get();
    reviewDb
      .insert(transactions)
      .values(
        ['2026-02-12', '2026-03-12', '2026-04-14'].map((bookingDate, index) => ({
          ...sample,
          bookingDate,
          amountMinor: -8500,
          description: 'Cuota préstamo',
          counterparty: 'Example Lender',
          categoryId: index < 2 ? equipment.id : null,
          categoryOrigin: index < 2 ? 'manual' : null,
        })),
      )
      .run();
  } finally {
    reviewDb.$client.close();
  }
  await page.goto(url + '/#cuentas');
  await page.reload();
  await wait('Por revisar · 3');
  await click('Ocultar importes');
  assert.equal(await page.locator('.review').count(), 0);
  await click('Mostrar importes');
  await page.locator('.review summary').first().click();
  await wait(/Movimiento 1 del día en el extracto/);
  await page.getByText('Posibles traspasos · 2').click();
  for (const width of [320, 1366]) {
    await page.setViewportSize({ width, height: 850 });
    await scan('Revisión ' + width);
  }
  await page.locator('.review select').selectOption({ index: 1 });
  await click('Vincular registro');
  await wait('Registro vinculado');
  await wait('Por revisar · 2');
  await page.locator('.review input[type=radio]').first().check();
  await click('Confirmar pareja');
  await wait('Traspaso confirmado');
  await page.locator('.review').waitFor({ state: 'detached' });
  await click('Movimientos');
  await page.locator('button.row').filter({ hasText: 'Financiación' }).click();
  await wait('Automática · Pago mensual');
  assert.match(await page.locator('dialog').innerText(), /Equipo/);
  assert.doesNotMatch(await page.locator('dialog').innerText(), /Example Lender/);
  for (const width of [1366, 320]) {
    await page.setViewportSize({ width, height: 850 });
    await scan('Pago mensual ' + width);
  }
  await page.keyboard.press('Escape');
  await page.goto(url + '/?settings=1');
  await scan('Configuración');
  assert.deepEqual(issues, []);
  console.log('Browser journeys passed with', scans, 'accessibility scans.');
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  await browser.close();
  server.close();
  await app.close();
  rmSync(root, { recursive: true, force: true });
}

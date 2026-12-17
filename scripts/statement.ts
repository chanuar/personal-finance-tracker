import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { openDatabase } from '../src/server/database/client.ts';
import { storagePaths } from '../src/server/storage.ts';
import { readStatement } from '../src/server/statements/pdf.ts';
import { importStatement } from '../src/server/statements/import.ts';
import { StatementError } from '../src/server/statements/trade-republic.ts';

async function main() {
  const {
    values: { file, apply },
  } = parseArgs({ options: { file: { type: 'string' }, apply: { type: 'boolean' } } });
  const { statements, database } = storagePaths();
  const pdfs = existsSync(statements)
    ? readdirSync(statements, { withFileTypes: true }).filter(
        (entry) => entry.isFile() && /\.pdf$/i.test(entry.name),
      )
    : [];
  const selection = pdfs.filter((entry) => file === undefined || entry.name === file);
  if (!selection.length)
    throw new StatementError('No se encontró el PDF en la carpeta local statements.');
  if (selection.length > 1)
    throw new StatementError('Hay varios extractos. Selecciona uno con --file nombre.pdf.');
  const statement = await readStatement(readFileSync(join(statements, selection[0]!.name)));
  console.log('Extracto validado. Movimientos:', statement.rows.length);
  if (!apply) {
    console.log('Todos los saldos y totales cuadran. No se ha modificado la base de datos.');
    return;
  }
  const missing = 'Faltan migraciones. Ejecuta npm run db:migrate antes de importar.';
  if (!existsSync(database)) throw new StatementError(missing);
  const db = openDatabase(database);
  try {
    if (
      !db.$client
        .prepare("SELECT 1 FROM pragma_table_info('accounts') WHERE name = 'provider_hash'")
        .get()
    )
      throw new StatementError(missing);
    const result = importStatement(db, statement);
    if (result.duplicate) console.log('Este extracto ya estaba importado.');
    else console.log('Nuevos:', result.created, 'Ya registrados:', result.matched);
    if (result.pending) console.log('Pendientes de revisión:', result.pending);
  } finally {
    db.$client.close();
  }
}

try {
  await main();
} catch (error) {
  console.error(
    error instanceof StatementError
      ? error.message
      : 'No se pudo procesar el extracto. Comprueba el PDF, las opciones y el almacenamiento local.',
  );
  process.exitCode = 1;
}

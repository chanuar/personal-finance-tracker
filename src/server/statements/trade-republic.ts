import 'server-only';

import { createHash } from 'node:crypto';

export type Word = { x: number; y: number; text: string };
export type StatementRow = {
  bookingDate: string;
  description: string;
  amountMinor: number;
  balanceMinor: number;
};

export class StatementError extends Error {}

function requireValue(
  condition: unknown,
  message = 'Formato de extracto no reconocido.',
): asserts condition {
  if (!condition) throw new StatementError(message);
}

export function euros(value: string) {
  const match = /^(-?)(\d{1,3}(?:\.\d{3})+|\d+),(\d{2})\s*€$/.exec(value.trim());
  requireValue(match, 'Importe en euros no válido.');
  const cents = Number(match[1] + match[2]!.replaceAll('.', '') + match[3]);
  requireValue(Number.isSafeInteger(cents), 'Importe fuera de rango.');
  return cents;
}

const months = 'ene feb mar abr may jun jul ago sep oct nov dic'.split(' ');

function date(value: string) {
  const match = /^(\d{1,2}) ([a-z]{3,4})\.? (\d{4})$/.exec(value.toLowerCase());
  requireValue(match, 'Fecha no reconocida.');
  const month = months.indexOf(match[2] === 'sept' ? 'sep' : match[2]!) + 1;
  const iso = [match[3], String(month).padStart(2, '0'), match[1]!.padStart(2, '0')].join('-');
  const parsed = new Date(iso);
  requireValue(
    Number.isFinite(parsed.getTime()) && parsed.toISOString().startsWith(iso),
    'Fecha no válida.',
  );
  return iso;
}

function accountHash(page: Word[]) {
  const label = page.find((w) => w.text === 'IBAN');
  requireValue(label);
  const iban = page
    .find((w) => w.x > label.x && Math.abs(w.y - label.y) < 2)
    ?.text.replace(/\s/g, '');
  requireValue(
    iban &&
      /^ES\d{22}$/.test(iban) &&
      BigInt(iban.slice(4) + '1428' + iban.slice(2, 4)) % 97n === 1n,
    'IBAN español no válido.',
  );
  return createHash('sha256').update(iban).digest('hex');
}

function rowsOnPage(page: Word[]): StatementRow[] {
  const type = page.find((w) => w.text === 'TIPO');
  if (!type) {
    requireValue(!page.some((w) => /^\d{1,2} [a-z]{3,4}\.?$/i.test(w.text)));
    return [];
  }
  const header = page.filter((w) => Math.abs(w.y - type.y) < 6);
  const column = (label: string) => {
    const word = header.find((w) => w.text === label);
    requireValue(word);
    return word.x;
  };
  const description = column('DESCRIPCIÓN');
  const incoming = column('ENTRADA DE');
  const outgoing = column('SALIDA DE');
  requireValue(
    column('FECHA') < type.x &&
      type.x < description &&
      description < incoming &&
      incoming < outgoing &&
      outgoing < column('BALANCE'),
  );
  const bottom = page.find((w) => w.text === 'RESUMEN DEL BALANCE')?.y ?? 90;
  const body = page
    .filter((w) => w.y < type.y - 8 && w.y > bottom)
    .sort((a, b) => b.y - a.y || a.x - b.x);
  const anchors = body.filter((w) => Math.abs(w.x - incoming) < 1 || Math.abs(w.x - outgoing) < 1);
  requireValue(anchors.length > 0, 'No se pudieron leer los movimientos de una página.');
  return anchors.map((anchor, i) => {
    const top = ((anchors[i - 1]?.y ?? type.y) + anchor.y) / 2;
    const floor = anchors[i + 1] ? (anchor.y + anchors[i + 1]!.y) / 2 : bottom;
    const row = body.filter((w) => w.y <= top && w.y > floor);
    const cell = (start: number, end: number) =>
      row
        .filter((w) => w.x >= start - 1 && w.x < end - 1)
        .map((w) => w.text)
        .join(' ');
    const bookingDate = date(cell(0, type.x));
    const details = cell(description, incoming);
    const kind = cell(type.x, description);
    requireValue(kind && details, 'Fila sin tipo o descripción.');
    const values = row
      .filter((w) => w.x >= incoming - 1)
      .sort((a, b) => a.x - b.x)
      .map((w) => w.text)
      .join(' ')
      .split(/(?<=€)\s*/);
    requireValue(values.length === 2, 'No se distinguen el importe y el saldo.');
    const amount = euros(values[0]!);
    requireValue(amount > 0, 'Importe de movimiento no válido.');
    return {
      bookingDate,
      description: kind + ' · ' + details,
      amountMinor: Math.abs(anchor.x - incoming) < 1 ? amount : -amount,
      balanceMinor: euros(values[1]!),
    };
  });
}

export function parseStatement(pages: Word[][]) {
  const page = pages[0];
  requireValue(
    page &&
      page.some((w) => w.text.startsWith('TRADE REPUBLIC BANK')) &&
      page.some((w) => w.text === 'TRANSACCIONES DE CUENTA'),
  );
  const period = page
    .find((w) => /^\d{1,2} [a-z]{3,4}\.? \d{4} - /i.test(w.text))
    ?.text.split(' - ');
  requireValue(period?.length === 2);
  const start = date(period[0]!);
  const end = date(period[1]!);
  requireValue(start <= end);
  const summary = page.find((w) => w.text === 'Cuenta corriente');
  requireValue(
    summary &&
      page.some((w) => w.text === 'BALANCE INICIAL') &&
      page.some((w) => w.text === 'BALANCE FINAL'),
  );
  const totals = page
    .filter((w) => w.x > summary.x && Math.abs(w.y - summary.y) < 2)
    .sort((a, b) => a.x - b.x);
  requireValue(totals.length === 4, 'Resumen incompleto.');
  const opening = euros(totals[0]!.text);
  const incoming = euros(totals[1]!.text);
  const outgoing = euros(totals[2]!.text);
  const closing = euros(totals[3]!.text);
  const rows = pages.flatMap(rowsOnPage);
  requireValue(rows.length > 0, 'No hay movimientos legibles.');
  let balance = opening,
    credits = 0,
    debits = 0,
    previous = start;
  for (const [index, row] of rows.entries()) {
    requireValue(
      row.bookingDate >= previous && row.bookingDate <= end,
      'Las fechas no coinciden con el periodo.',
    );
    previous = row.bookingDate;
    balance += row.amountMinor;
    requireValue(
      balance === row.balanceMinor,
      'El saldo no cuadra en el movimiento ' + (index + 1) + '.',
    );
    if (row.amountMinor > 0) credits += row.amountMinor;
    else debits -= row.amountMinor;
  }
  requireValue(
    credits === incoming && debits === outgoing && balance === closing,
    'Los totales no coinciden con el resumen.',
  );
  return { ibanHash: accountHash(page), start, end, rows };
}

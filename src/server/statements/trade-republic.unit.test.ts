import { expect, test, vi } from 'vitest';
import { euros, parseStatement, StatementError, type Word } from './trade-republic';

vi.mock('server-only', () => ({}));

const word = (x: number, y: number, text: string): Word => ({ x, y, text });
function sample() {
  const columns = [
    word(70, 490, 'FECHA'),
    word(100, 490, 'TIPO'),
    word(150, 490, 'DESCRIPCIÓN'),
    word(400, 493, 'ENTRADA DE'),
    word(440, 493, 'SALIDA DE'),
    word(500, 490, 'BALANCE'),
  ];
  return [
    [
      word(70, 740, 'TRADE REPUBLIC BANK'),
      word(410, 710, '01 mar 2026 - 03 mar 2026'),
      word(370, 690, 'IBAN'),
      word(410, 690, 'ES82' + '0'.repeat(20)),
      word(150, 600, 'BALANCE INICIAL'),
      word(470, 600, 'BALANCE FINAL'),
      word(70, 580, 'Cuenta corriente'),
      word(150, 580, '100,00 €'),
      word(260, 580, '25,00 €'),
      word(360, 580, '5,00 €'),
      word(470, 580, '120,00 €'),
      word(70, 530, 'TRANSACCIONES DE CUENTA'),
      ...columns,
      word(70, 464, '01 mar'),
      word(70, 456, '2026'),
      word(100, 460, 'Abono'),
      word(150, 460, 'Prueba'),
      word(400, 460, '25,00 €'),
      word(480, 460, '125,00 €'),
    ],
    [
      ...columns,
      word(70, 464, '02 mar'),
      word(70, 456, '2026'),
      word(100, 460, 'Tarjeta'),
      word(150, 456, 'central'),
      word(150, 464, 'Café'),
      word(440, 460, '5,00 € 120,00 €'),
      word(70, 410, 'RESUMEN DEL BALANCE'),
      word(480, 320, '120,00 €'),
    ],
  ];
}

test('reads euro values in integer cents and rejects ambiguous precision', () => {
  expect(euros('-1.234,56 €')).toBe(-123456);
  expect(euros('0,01 €')).toBe(1);
  for (const text of [
    '3.50 €',
    '1,2 €',
    '1,234 €',
    '12.34,50 €',
    '15,25 USD',
    '90071992547409,92 €',
  ]) {
    expect(() => euros(text)).toThrow(StatementError);
  }
});

test('reads multiple pages by position, joining split descriptions and separating merged balances', () => {
  const parsed = parseStatement(sample());
  expect(parsed.ibanHash).toMatch(/^[a-f0-9]{64}$/);
  expect(parsed.rows).toEqual([
    {
      bookingDate: '2026-03-01',
      description: 'Abono · Prueba',
      amountMinor: 2500,
      balanceMinor: 12500,
    },
    {
      bookingDate: '2026-03-02',
      description: 'Tarjeta · Café central',
      amountMinor: -500,
      balanceMinor: 12000,
    },
  ]);
});

test.each([
  ['100,00 €', '99,00 €'],
  ['125,00 €', '124,00 €'],
  ['25,00 €', '24,00 €'],
  ['5,00 €', '4,00 €'],
  ['120,00 €', '119,00 €'],
  ['01 mar', '31 feb'],
  ['02 mar', '04 mar'],
  ['IBAN', 'OTHER'],
  ['SALIDA DE', 'OTHER'],
])('rejects a statement with an invalid cell (%s)', (from, to) => {
  const pages = sample();
  const cell = pages.flat().find((w) => w.text === from)!;
  cell.text = to;
  expect(() => parseStatement(pages)).toThrow(StatementError);
});

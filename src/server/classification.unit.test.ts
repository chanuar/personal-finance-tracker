import { expect, test, vi } from 'vitest';
import { classify } from './classification';

vi.mock('server-only', () => ({}));

const debit = { amountMinor: -100, kindOverride: null, description: null, counterparty: null };

test.each([
  ['Tarjeta · SuPeRmErCaDo El Arbol', 'Supermercado'],
  ['Tarjeta · CAFETERÍA DEL PARQUE', 'Restauración'],
  ['Hipermercado Norte', 'Supermercado'],
  ['Coffee shop', 'Restauración'],
  ['Pizza Plaza', 'Restauración'],
  ['Spark', null],
  ['Uber Eats', 'Restauración'],
  ['Uber', 'Transporte'],
  ['Lidlandia', null],
  ['Transferencia a Farmacia', null],
  ['Pago con tarjeta', null],
  [null, null],
])('recognizes merchants with word boundaries in %s', (description, suggestion) => {
  expect(classify({ ...debit, description })).toMatchObject({ kind: 'expense', suggestion });
});

test('keeps Bizum separate from purpose on both sides', () => {
  for (const amountMinor of [-100, 100]) {
    expect(classify({ ...debit, description: 'Bizum nómina restaurante', amountMinor })).toEqual({
      kind: amountMinor < 0 ? 'expense' : 'income',
      bizum: true,
      merchant: '',
      suggestion: null,
    });
  }
});

test('respects direction and explicit corrections independently of category', () => {
  const credit = { ...debit, amountMinor: 100 };
  expect(classify({ ...credit, description: 'Nómina' }).suggestion).toBe('Nómina');
  expect(classify({ ...credit, description: 'Abono de dividendos' })).toMatchObject({
    kind: 'income',
    suggestion: 'Dividendo',
  });
  expect(classify({ ...credit, description: 'Bizum dividendo' }).suggestion).toBeNull();
  expect(classify({ ...debit, description: 'Devolución' }).kind).toBe('expense');
  expect(classify({ ...credit, description: 'Operar · Venta', kindOverride: 'income' }).kind).toBe(
    'income',
  );
  expect(() => classify({ ...debit, kindOverride: 'interest' })).toThrow(RangeError);
});

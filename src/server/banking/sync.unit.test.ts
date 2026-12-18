import { expect, test, vi } from 'vitest';
import { minorUnits, postings } from './sync';

vi.mock('server-only', () => ({}));
test('converts decimal strings exactly for each currency and rejects rounding', () => {
  const money = (amount: string, currency = 'EUR') => minorUnits({ amount, currency }, currency);
  expect(money('19.90')).toBe(1990);
  expect(money('-0.01')).toBe(-1);
  expect(money('12.000', 'JPY')).toBe(12);
  expect(money('0.009', 'KWD')).toBe(9);
  for (const invalid of ['1e4', '1.001', '1,00', '90071992547409.92'])
    expect(() => money(invalid)).toThrow();
  expect(() => minorUnits({ amount: '1', currency: 'USD' }, 'EUR')).toThrow();
});

test('uses the debit or credit party and ignores unstable transaction identifiers', () => {
  const entry = {
    booking_date: '2026-03-01',
    status: 'BOOK',
    transaction_amount: { currency: 'EUR', amount: '12.10' },
    credit_debit_indicator: 'DBIT',
    debtor: { name: 'Sender' },
    creditor: { name: 'Recipient' },
    remittance_information: ['Order'],
    note: 'Order',
  };
  const rows = postings([entry, entry, { ...entry, credit_debit_indicator: 'CRDT' }], 'EUR');
  expect(rows[0]).toMatchObject({
    amountMinor: -1210,
    counterparty: 'Recipient',
    description: 'Order',
  });
  expect(rows[2]).toMatchObject({ amountMinor: 1210, counterparty: 'Sender' });
  expect(rows[1]?.sourceKey).not.toBe(rows[0]?.sourceKey);
  expect(postings([{ ...entry, transaction_id: 'changed' }], 'EUR')[0]).toEqual(rows[0]);
  expect(() => postings([{ ...entry, status: 'PDNG' }], 'EUR')).toThrow();
});

test('normalizes signed and unsigned debits but rejects contradictory credits', () => {
  const debit = {
    booking_date: '2026-03-01',
    status: 'BOOK',
    credit_debit_indicator: 'DBIT',
    transaction_amount: { currency: 'EUR', amount: '-3.50' },
  };
  const unsigned = { ...debit, transaction_amount: { currency: 'EUR', amount: '3.50' } };
  const signed = postings([debit], 'EUR');
  expect(signed[0]?.amountMinor).toBe(-350);
  expect(signed).toEqual(postings([unsigned], 'EUR'));
  expect(() => postings([{ ...debit, credit_debit_indicator: 'CRDT' }], 'EUR')).toThrow();
});

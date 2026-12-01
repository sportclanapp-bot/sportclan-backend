/** P2C-1 / P2C-2 (Dipak, 1 Dec 2026) · bulk add: phones read the Indian way; pasted lines (commas or tabs). */
jest.mock('../utils/supabase', () => ({ supabase: { from: jest.fn() } }));
import { normalizePhone, pasteLines } from '../controllers/bulkAdd.controller';

test('phones', () => {
  expect(normalizePhone('98765 43210')).toBe('+919876543210');
  expect(normalizePhone('+91 98765-43210')).toBe('+919876543210');
  expect(normalizePhone('919876543210')).toBe('+919876543210');
  expect(normalizePhone('+44 7700 900123')).toBe('+447700900123');
  expect(normalizePhone('12345')).toBeNull();
  expect(normalizePhone('5876543210')).toBeNull(); // an Indian mobile starts 6–9
  expect(normalizePhone('')).toBeNull();
});

test('lines: commas or tabs, trimmed, blank lines skipped, numbered as pasted', () => {
  expect(pasteLines('Kothrud XI, KXI, 98765 43210\n\n  Baner\tBNR\t9123456789  \r\n')).toEqual([
    { n: 1, raw: 'Kothrud XI, KXI, 98765 43210', fields: ['Kothrud XI', 'KXI', '98765 43210'] },
    { n: 3, raw: 'Baner\tBNR\t9123456789', fields: ['Baner', 'BNR', '9123456789'] },
  ]);
  expect(pasteLines(undefined)).toEqual([]);
});

/** P2C-17 (Dipak, 1 Dec 2026: A) · the organiser's UPI ID and the pay link a captain's UPI app opens. */
jest.mock('../utils/supabase', () => ({ supabase: { from: jest.fn() } }));
import { upiIdOk, upiPayLink, settingsRefusal, storedSettings } from '../utils/tournamentSettings';

test('a UPI ID is name@bank', () => {
  for (const ok of ['kothrudcc@okhdfc', 'ravi.patil-91@ybl', '9876543210@paytm', 'a_b@upi']) expect(upiIdOk(ok)).toBe(true);
  for (const bad of ['kothrudcc', '@okhdfc', 'a@ybl', 'a@', 'a b@ybl', 'ravi@ok hdfc', 'x@1bank', '', null, 12]) expect(upiIdOk(bad as never)).toBe(false);
});

test('the pay link: payee, amount with paise, INR, a short note (encoded)', () => {
  expect(upiPayLink({ vpa: 'kothrudcc@okhdfc', payee: 'Kothrud CC' }, 500, 'Monsoon Cup · Baner XI'))
    .toBe('upi://pay?pa=kothrudcc%40okhdfc&pn=Kothrud%20CC&am=500.00&cu=INR&tn=Monsoon%20Cup%20%C2%B7%20Baner%20XI');
  expect(upiPayLink({ vpa: 'a@ybl' }, 250.5, 'x'.repeat(80))).toBe(`upi://pay?pa=a%40ybl&am=250.50&cu=INR&tn=${'x'.repeat(50)}`);
});

test('settings: stored trimmed; a bad one refused; null takes it off', () => {
  expect(settingsRefusal('cricket', 'league', { upi: { vpa: 'kothrudcc@okhdfc', payee: 'Kothrud CC' } })).toBeNull();
  expect(settingsRefusal('cricket', 'league', { upi: { vpa: 'kothrudcc' } })).not.toBeNull();
  expect(settingsRefusal('cricket', 'league', { upi: { vpa: 'ab@ybl', payee: 'x'.repeat(61) } })).not.toBeNull();
  expect((storedSettings({ upi: { vpa: ' ab@ybl ', payee: ' Ravi ' } } as never, { v: 1 } as never) as { upi?: unknown }).upi).toEqual({ vpa: 'ab@ybl', payee: 'Ravi' });
  expect((storedSettings({ upi: null } as never, { v: 1, upi: { vpa: 'ab@ybl' } } as never) as { upi?: unknown }).upi).toBeUndefined();
});

// Audit A4 (P2C-17: "a UPI ID and/or a QR image")
test('audit A4: an ID and/or a QR — a QR alone, both, neither refused, a QR that isn’t a picture link refused', () => {
  const QR = 'https://pub-x.r2.dev/qr.png';
  expect(settingsRefusal('cricket', 'league', { upi: { qr: QR } })).toBeNull();
  expect(settingsRefusal('cricket', 'league', { upi: { vpa: 'ab@ybl', qr: QR } })).toBeNull();
  expect(settingsRefusal('cricket', 'league', { upi: { payee: 'Ravi' } })).not.toBeNull();
  expect(settingsRefusal('cricket', 'league', { upi: { qr: 'not a link' } })).not.toBeNull();
  expect(settingsRefusal('cricket', 'league', { upi: { vpa: 'bad', qr: QR } })).not.toBeNull();
  expect((storedSettings({ upi: { qr: ` ${QR} `, payee: 'Ravi' } } as never, { v: 1 } as never) as { upi?: unknown }).upi).toEqual({ payee: 'Ravi', qr: QR });
  expect((storedSettings({ upi: { vpa: 'ab@ybl', qr: QR } } as never, { v: 1 } as never) as { upi?: unknown }).upi).toEqual({ vpa: 'ab@ybl', qr: QR });
});

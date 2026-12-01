/** P2C-19 (Dipak, 1 Dec 2026: A) · the "Watch live" link: https only; a match's own wins over the tournament's. */
jest.mock('../utils/supabase', () => ({ supabase: { from: jest.fn() } }));
import { watchUrlOk, watchUrlFor, settingsRefusal } from '../utils/tournamentSettings';

test('https links only, a real host, up to 300 characters', () => {
  for (const ok of ['https://youtube.com/live/abc', 'https://www.facebook.com/kothrudcc/live', 'https://youtu.be/xyz']) expect(watchUrlOk(ok)).toBe(true);
  for (const bad of ['http://youtube.com/live/abc', 'javascript:alert(1)', 'https://localhost/x', 'youtube.com/live', `https://a.com/${'x'.repeat(300)}`, '', null]) expect(watchUrlOk(bad as never)).toBe(false);
});

test('a match’s own link, else the tournament’s, else none', () => {
  const s = { watch: { url: 'https://youtube.com/t', matches: { m1: 'https://youtube.com/final' } } };
  expect(watchUrlFor(s, 'm1')).toBe('https://youtube.com/final');
  expect(watchUrlFor(s, 'm2')).toBe('https://youtube.com/t');
  expect(watchUrlFor(s)).toBe('https://youtube.com/t');
  expect(watchUrlFor({ watch: { matches: { m1: 'https://x.com/a' } } }, 'm2')).toBeNull();
  expect(watchUrlFor(null, 'm1')).toBeNull();
  expect(settingsRefusal('cricket', 'league', { watch: { url: 'https://x.com/a' } })).toBeNull(); // an older app echoing it isn't refused
});

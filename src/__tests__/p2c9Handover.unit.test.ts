/** P2C-9 (Dipak, 1 Dec 2026: A) · the history's words for a handover (organisers only). */
jest.mock('../utils/supabase', () => ({ supabase: { from: jest.fn() } }));
import { changeText, PUBLIC_KINDS } from '../utils/tournamentChanges';
const n = { match: () => null, team: () => 'A team' };
const r = (more: object) => ({ kind: 'handover', reason: null, before: null, after: { to: 'u2', to_name: 'Sneha' }, closed_at: '2026-12-01', outcome: null, match_id: null, ...more });
test('offered, accepted, declined, taken back; never public', () => {
  expect(changeText(r({ closed_at: null }) as never, n)).toBe('Handover offered — waiting for an answer');
  expect(changeText(r({ outcome: 'accepted' }) as never, n)).toBe('Tournament handed over to Sneha');
  expect(changeText(r({ outcome: 'declined' }) as never, n)).toBe('Sneha declined to take the tournament over');
  expect(changeText(r({ outcome: 'cancelled' }) as never, n)).toBe('A handover was taken back');
  expect(PUBLIC_KINDS.has('handover')).toBe(false);
});

/**
 * BG-S1..S6 (board group, 16 Dec 2026) · rankExtrasFor hands every chess table the FIDE reading (standings `fide`):
 * a Swiss with its rounds and the entrants who withdrew (16.1.1); a round robin as pre-set pairings (15.2); nothing
 * for another sport. Read off the tournament row when the caller's object lacks the format or the sport.
 */
import { fakeDb } from './helpers/fakeSupabase';

let db = fakeDb();
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/sportCache', () => ({
  ...jest.requireActual('../utils/sportCache'),
  getSport: jest.fn(async (id: string) => ({ slug: id === 'S-CHESS' ? 'chess' : 'carrom', is_active: true })),
}));
// eslint-disable-next-line import/first
import { rankExtrasFor } from '../utils/rankExtras';

const seed = (format: string, sport = 'S-CHESS') => fakeDb({
  tournaments: [{ id: 'T', format, sport_id: sport, settings: { swiss: { rounds: 7 } }, tiebreaker_rules: [] }],
  tournament_entries: [
    { id: 'e1', tournament_id: 'T', team_id: 'A', seed: 1, status: 'approved' },
    { id: 'e2', tournament_id: 'T', team_id: 'W', seed: 2, status: 'withdrawn' },
    { id: 'e3', tournament_id: 'T', team_id: 'B', seed: 3, status: 'approved' },
  ],
});
const ms = [{ id: 'm1', team_a_id: 'A', team_b_id: 'W' }];

test('a chess Swiss: its 7 rounds and the withdrawn entrant', async () => {
  db = seed('swiss');
  const ex = (await rankExtrasFor({ settings: { swiss: { rounds: 7 } }, tiebreaker_rules: [], sport_id: 'S-CHESS', format: 'swiss' }, ms, 'T'))('');
  expect(ex.fide).toEqual({ pairing: 'swiss', rounds: 7, withdrawn: ['W'] });
});

test('the format and the sport read off the tournament when the caller did not select them', async () => {
  db = seed('swiss');
  const ex = (await rankExtrasFor({ settings: { swiss: { rounds: 7 } }, tiebreaker_rules: [] }, ms, 'T'))('');
  expect(ex.fide).toEqual({ pairing: 'swiss', rounds: 7, withdrawn: ['W'] });
});

test('a chess round robin: pre-set pairings', async () => {
  db = seed('round_robin');
  const ex = (await rankExtrasFor({ settings: {}, tiebreaker_rules: [] }, ms, 'T'))('');
  expect(ex.fide).toEqual({ pairing: 'preset' });
});

test('carrom: no FIDE reading', async () => {
  db = seed('swiss', 'S-CARROM');
  const ex = (await rankExtrasFor({ settings: { swiss: { rounds: 7 } }, tiebreaker_rules: [] }, ms, 'T'))('');
  expect(ex.fide).toBeUndefined();
});

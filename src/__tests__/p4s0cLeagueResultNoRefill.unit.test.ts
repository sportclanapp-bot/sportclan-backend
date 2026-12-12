/**
 * Phase 4 scale fix 0c (12 Dec 2026): a result in a singles / doubles league (4032 fixtures) took
 * 0.5–0.9 s against 0.1 s in a team league: after every result the server filled line-ups — reading
 * every fixture still to play, all their line-ups and every entry's players — though a league result
 * moves nobody into a fixture. It is skipped exactly then (fixtures still to play); the last result
 * (crown or play-offs), a knockout's, a Swiss's still fill them.
 */
import { fakeDb } from './helpers/fakeSupabase';

let db = fakeDb();
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
const mockFill = jest.fn(async () => 0);
jest.mock('../utils/entryLineups', () => ({ ...jest.requireActual('../utils/entryLineups'), fillEntryLineups: (...a: unknown[]) => mockFill(...(a as [])) }));
jest.mock('../utils/notify', () => ({ ...jest.requireActual('../utils/notify'), notifyUsers: jest.fn(async () => undefined), notifyUser: jest.fn(async () => undefined), matchAudienceIds: jest.fn(async () => []) }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: 'badminton' })) }));
// eslint-disable-next-line import/first
import { advanceTournamentWinner } from '../controllers/tournaments.controller';

const T = 'dddddddd-dddd-4ddd-8ddd-000000000001';
const A = 'dddddddd-dddd-4ddd-8ddd-0000000000a1';
const B = 'dddddddd-dddd-4ddd-8ddd-0000000000b1';
const C = 'dddddddd-dddd-4ddd-8ddd-0000000000c1';
const M = (n: number) => `dddddddd-dddd-4ddd-8ddd-00000000010${n}`;
const match = (n: number, a: string, b: string, status: string, extra: object = {}) => ({
  id: M(n), tournament_id: T, team_a_id: a, team_b_id: b, team_a_name: 'A', team_b_name: 'B', status, round: 1, match_no: n,
  winner_team_id: status === 'completed' ? a : null, group_label: null, bracket: null, next_match_id: null, voided_at: null, score_summary: {}, ...extra,
});
const seed = (format: string, matches: object[]) => fakeDb({
  tournaments: [{ id: T, name: 'Pune Open', format, entry_kind: 'singles', status: 'live', settings: {}, sport_id: 's', tiebreaker_rules: [] }],
  tournament_entries: [A, B, C].map((team_id) => ({ tournament_id: T, team_id, status: 'approved' })),
  teams: [A, B, C].map((id) => ({ id, name: id.slice(-2) })),
  matches,
});
beforeEach(() => { mockFill.mockClear(); });

test('a league result with fixtures still to play: no line-up refill', async () => {
  db = seed('league', [match(1, A, B, 'completed'), match(2, A, C, 'scheduled'), match(3, B, C, 'scheduled')]);
  await advanceTournamentWinner(M(1));
  expect(mockFill).not.toHaveBeenCalled();
});

test('a round robin’s too, and a box league’s (nothing moves until its next round)', async () => {
  db = seed('round_robin', [match(1, A, B, 'completed'), match(2, A, C, 'scheduled')]);
  await advanceTournamentWinner(M(1));
  db = seed('box', [match(1, A, B, 'completed'), match(2, A, C, 'scheduled')]);
  await advanceTournamentWinner(M(1));
  expect(mockFill).not.toHaveBeenCalled();
});

test('the league’s last result (crown / play-offs): filled as before', async () => {
  db = seed('league', [match(1, A, B, 'completed'), match(2, A, C, 'completed'), match(3, B, C, 'completed')]);
  await advanceTournamentWinner(M(3));
  expect(mockFill).toHaveBeenCalledWith(T);
});

test('a knockout result (the winner moves on): filled as before', async () => {
  db = seed('knockout', [match(1, A, B, 'completed', { next_match_id: M(2), next_slot: 'A' }), match(2, null as never, C, 'scheduled', { round: 2 })]);
  await advanceTournamentWinner(M(1));
  expect(mockFill).toHaveBeenCalledWith(T);
});

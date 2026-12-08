/**
 * Voided-live (b) · VL-002…004: a voided match in a linked draw (qualifying → main, main → consolation)
 * is not a played match: it neither holds a qualifying draw open, nor names a lucky loser, nor keeps a
 * consolation draw waiting.
 */
import { fakeDb } from './helpers/fakeSupabase';

const V = '2026-12-08T06:00:00Z';
const T = (o: Record<string, unknown>) => ({ name: null, event_label: null, parent_id: 'p', status: 'ongoing', fixtures_generated: true, settings: {}, ...o });
const M = (o: Record<string, unknown>) => ({ round: 1, next_match_id: null, group_label: null, voided_at: null, status: 'completed', winner_team_id: null, team_a_id: null, team_b_id: null, team_a_name: null, team_b_name: null, match_no: 1, ...o });

let db: ReturnType<typeof fakeDb>;
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/notify', () => ({ notifyUsers: jest.fn(async () => undefined) }));
jest.mock('../controllers/tournaments.controller', () => ({ storeAwardsAtCompletion: jest.fn(async () => undefined) }));
import { onKnockoutDecided, luckyLosers, consolationWaiting } from '../utils/drawLinks';

const seed = (matches: Record<string, unknown>[]) => fakeDb({
  tournaments: [
    T({ id: 'q', event_label: 'Qualifying', settings: { qualifying: { into: 'main', rounds: 1 } } }),
    T({ id: 'main', event_label: 'Main' }),
    T({ id: 'cons', event_label: 'Consolation', fixtures_generated: false, settings: { consolation: { from: 'main', kind: 'first_round' } } }),
  ],
  matches, tournament_entries: [], team_members: [],
});

test('VL-002: a voided last-round match does not hold the qualifying draw open', async () => {
  const f = M({ id: 'f1', tournament_id: 'q', team_a_id: 'a', team_b_id: 'b', winner_team_id: 'a' });
  db = seed([f, M({ id: 'v', tournament_id: 'q', match_no: 2, status: 'live', team_a_id: 'c', team_b_id: 'd', voided_at: V })]);
  await onKnockoutDecided(f as never);
  expect(db.tables.tournaments.find((t) => t.id === 'q')!.status).toBe('completed');
});

test('VL-003: a voided final-round match names no lucky loser', async () => {
  db = seed([
    M({ id: 'f1', tournament_id: 'q', team_a_id: 'a', team_b_id: 'b', team_a_name: 'A', team_b_name: 'B', winner_team_id: 'a' }),
    M({ id: 'v', tournament_id: 'q', match_no: 2, team_a_id: 'c', team_b_id: 'd', team_a_name: 'C', team_b_name: 'D', winner_team_id: 'c', voided_at: V }),
  ]);
  expect((await luckyLosers({ id: 'main', parent_id: 'p' })).map((x) => x.name)).toEqual(['B']);
});

test('VL-004: a voided, undecided first-round match does not keep the consolation draw waiting', async () => {
  db = seed([
    M({ id: 'r1', tournament_id: 'main', team_a_id: 'a', team_b_id: 'b', winner_team_id: 'a' }),
    M({ id: 'v', tournament_id: 'main', match_no: 2, status: 'live', team_a_id: 'c', team_b_id: 'd', voided_at: V }),
  ]);
  expect(await consolationWaiting({ id: 'cons', parent_id: 'p', settings: { consolation: { from: 'main', kind: 'first_round' } } })).toBeNull();
  // control: the same match not voided keeps it waiting
  db.tables.matches[1]!.voided_at = null;
  expect(await consolationWaiting({ id: 'cons', parent_id: 'p', settings: { consolation: { from: 'main', kind: 'first_round' } } })).toMatch(/Wait until/);
});

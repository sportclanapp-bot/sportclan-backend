/**
 * Voided-live (b) · VL-032…035: a voided match decides no placing — not as a knockout or play-off final
 * (a replay decides it), not in a league table.
 */
import { fakeDb } from './helpers/fakeSupabase';

const V = '2026-12-08T06:00:00Z';
let db = fakeDb();
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: 'football' })) }));
// eslint-disable-next-line import/first
import { decided, playoffPlacings, knockoutPlacings, placingsFor } from '../controllers/awards.controller';

const m = (o: Record<string, unknown>) => ({ voided_at: null, group_label: null, third_place: false, bracket: null, status: 'completed', round: 1, match_no: 0,
  team_a_id: 'a', team_b_id: 'b', team_a_name: 'A', team_b_name: 'B', winner_team_id: 'a', ...o }) as never;
const line = (ps: Array<{ place: number; name: string }>) => ps.map((p) => `${p.place} ${p.name}`);

test('VL-032: a voided match with a winner is not decided', () => {
  expect(decided(m({ voided_at: V }) as never)).toBe(false);
  expect(decided(m({}) as never)).toBe(true);
});
test('VL-033: a voided play-off Final does not stand in for its replay', () => {
  const ps = playoffPlacings([m({ id: 'v', bracket: 'ko', round: 3, voided_at: V }), m({ id: 'f', bracket: 'ko', round: 3, winner_team_id: 'b' })]);
  expect(line(ps)).toEqual(['1 B', '2 A']);
});
test('VL-034: a voided knockout final does not stand in for its replay', () => {
  const ps = knockoutPlacings([m({ id: 'v', round: 2, voided_at: V }), m({ id: 'f', round: 2, winner_team_id: 'b' })]);
  expect(line(ps)).toEqual(['1 B', '2 A']);
});
test('VL-035: voided league matches are not in the final table', async () => {
  db = fakeDb({
    tournament_entries: ['a', 'b'].map((t) => ({ tournament_id: 'T', team_id: t, status: 'approved', team: { id: t, name: t.toUpperCase() } })),
    matches: [
      m({ id: 'm1', tournament_id: 'T', round: null, winner_team_id: 'a' }),
      m({ id: 'v1', tournament_id: 'T', round: null, winner_team_id: 'b', voided_at: V }),
      m({ id: 'v2', tournament_id: 'T', round: null, winner_team_id: 'b', voided_at: V }),
    ],
    team_members: [],
  });
  const ps = await placingsFor({ id: 'T', format: 'league', status: 'completed', sport_id: 's', settings: { v: 1 } });
  expect(line(ps).slice(0, 2)).toEqual(['1 A', '2 B']);
});

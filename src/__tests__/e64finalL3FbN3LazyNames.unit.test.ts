/**
 * E64 final · L3 FB-N3: the side names were read (a teams read for registered teams) BEFORE anything was refused —
 * every line-up save and every first point of a doubles match read them for text usually thrown away. They are read
 * only when a refusal is returned, and the refusal still names the registered team.
 */
import { fakeDb } from './helpers/fakeSupabase';

let db = fakeDb({});
let teamReads = 0;
jest.mock('../utils/supabase', () => ({ get supabase() { return { ...db.client, from: (t: string) => { if (t === 'teams') teamReads += 1; return db.client.from(t); } }; } }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: 'badminton', is_active: true })) }));
// eslint-disable-next-line import/first
import { teamSheetProblem } from '../controllers/squads.controller';
// eslint-disable-next-line import/first
import { validateScoringEvent } from '../controllers/scoring.controller';
// eslint-disable-next-line import/first
import { standardRules, DOUBLES_PLAYERS } from '../utils/matchRules';

const TA = 'dddddddd-dddd-4ddd-8ddd-0000000fb5a1'; const TB = 'dddddddd-dddd-4ddd-8ddd-0000000fb5b1';
const TEAMS = [{ id: TA, name: 'Shivajinagar Strikers' }, { id: TB, name: 'Deccan Daredevils' }];
const reg = { tournament_id: null, team_a_id: TA, team_b_id: TB, team_a_name: null, team_b_name: null };
const starters = (n: number, side: 'A' | 'B') => Array.from({ length: n }, (_, i) => ({ user_id: `${side}${i}`, team_side: side }));
beforeEach(() => { teamReads = 0; db = fakeDb({ teams: TEAMS }); });

test('a line-up save with nothing to refuse reads no team names', async () => {
  expect(await teamSheetProblem(reg, [...starters(11, 'A'), ...starters(11, 'B')], [], 'football', 11)).toBeNull();
  expect(teamReads).toBe(0);
});
test('a refused line-up still names the registered team (one read)', async () => {
  const p = await teamSheetProblem(reg, starters(12, 'B'), [], 'football', 11);
  expect(p?.error).toBe('Deccan Daredevils have 12 starting — it’s 11 a side. Mark the rest as subs.');
  expect(teamReads).toBe(1);
});

const M = 'aaaaaaaa-aaaa-4aaa-8aaa-0000000fb5n3';
const match = { id: M, sport_id: 's-bd', status: 'scheduled', is_ranked: false, ...reg, rules: { ...standardRules('badminton'), players: DOUBLES_PLAYERS }, score_summary: {} };
const parts = (a: number, b: number) => [...Array.from({ length: a }, (_, i) => ({ match_id: M, user_id: `a${i}`, team_side: 'A' })), ...Array.from({ length: b }, (_, i) => ({ match_id: M, user_id: `b${i}`, team_side: 'B' }))];
const point = { event_type: 'score', payload: { team_side: 'A', value: 1 } };

test('the first point of a doubles match with two a side reads no team names', async () => {
  db = fakeDb({ teams: TEAMS, matches: [match], match_participants: parts(2, 2), match_events: [] });
  expect(await validateScoringEvent(M, match as never, point as never)).toBeNull();
  expect(teamReads).toBe(0);
});
test('a side of one is refused, naming the registered team', async () => {
  db = fakeDb({ teams: TEAMS, matches: [match], match_participants: parts(2, 1), match_events: [] });
  const r = await validateScoringEvent(M, match as never, point as never);
  expect(r?.body?.code).toBe('DOUBLES_TWO_A_SIDE');
  expect(r?.body?.error).toMatch(/Deccan Daredevils/);
  expect(teamReads).toBe(1);
});

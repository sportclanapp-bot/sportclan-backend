/**
 * E64 gaps (phone case follow_notice, 30 Nov 2026): abandoning a match between REGISTERED teams (which store no names
 * on the match — they're attached when read) told its players and followers "Your match was abandoned." — wrong for
 * a follower, and it names no match. The notice now names the teams, as completion and a decision do (G1-001).
 */
import { fakeDb } from './helpers/fakeSupabase';

let db = fakeDb();
const told: Array<{ ids: string[]; title: string; body: string }> = [];
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/notify', () => ({
  ...jest.requireActual('../utils/notify'),
  notifyUser: jest.fn(),
  notifyUsers: jest.fn(async (ids: string[], n: { title: string; body: string }) => { told.push({ ids, title: n.title, body: n.body }); }),
  matchAudienceIds: jest.fn(async () => ['player']),
  matchFollowerIds: jest.fn(async () => ['follower']),
}));
jest.mock('../utils/knockout', () => ({ ...jest.requireActual('../utils/knockout'), isKnockoutBracketMatch: jest.fn(async () => false) }));
// eslint-disable-next-line import/first
import { abandonMatch } from '../controllers/matches.controller';

const res = () => { const r: any = { statusCode: 200, body: null }; r.status = (c: number) => { r.statusCode = c; return r; }; r.json = (b: unknown) => { r.body = b; return r; }; return r; };
const M = '22222222-2222-4222-8222-222222222222';
const TA = '33333333-3333-4333-8333-333333333333';
const TB = '44444444-4444-4444-8444-444444444444';
const req = { userId: 'creator', params: { id: M }, body: { reason: 'Rain' }, header: () => undefined } as any;
const seed = (names: { a: string | null; b: string | null }) => fakeDb({
  matches: [{ id: M, created_by: 'creator', umpire_id: null, scorer_id: null, status: 'live', tournament_id: null, team_a_id: TA, team_b_id: TB, team_a_name: names.a, team_b_name: names.b, score_summary: {}, next_match_id: null, sport_id: 'cricket' }],
  teams: [{ id: TA, name: 'Shivajinagar Strikers' }, { id: TB, name: 'Deccan Daredevils' }],
  team_members: [], match_scoring_leases: [], match_events: [],
});
beforeEach(() => { told.length = 0; });

test('registered teams with no stored names: the notice names them', async () => {
  db = seed({ a: null, b: null });
  const r = res();
  await abandonMatch(req, r);
  expect([r.statusCode, r.body?.error]).toEqual([200, undefined]);
  expect(told.map((t) => [t.title, t.body])).toEqual([['Match abandoned', 'Shivajinagar Strikers vs Deccan Daredevils was abandoned.']]);
  expect(told[0]!.ids.sort()).toEqual(['follower', 'player']);
});
test('stored names are used as they are', async () => {
  db = seed({ a: 'Camp XI', b: 'Gully XI' });
  await abandonMatch(req, res());
  expect(told[0]?.body).toBe('Camp XI vs Gully XI was abandoned.');
});
test('a placeholder stored name beside a real team id gives way to the team\'s name', async () => {
  db = seed({ a: 'TBD', b: 'Deccan Daredevils' });
  await abandonMatch(req, res());
  expect(told[0]?.body).toBe('Shivajinagar Strikers vs Deccan Daredevils was abandoned.');
});
test('one stored name, one registered team', async () => {
  db = seed({ a: 'Camp XI', b: null });
  await abandonMatch(req, res());
  expect(told[0]?.body).toBe('Camp XI vs Deccan Daredevils was abandoned.');
});
test('a missing team row: "Your match", and the abandon still goes through', async () => {
  db = seed({ a: null, b: null }); db.t('teams').splice(0, 1);
  const r = res();
  await abandonMatch(req, r);
  expect(r.statusCode).toBe(200);
  expect(told[0]?.body).toBe('Your match was abandoned.');
});


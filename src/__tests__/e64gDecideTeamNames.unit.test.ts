/**
 * E64 gaps (phone case decide_stands, 30 Nov 2026): deciding a casual match between REGISTERED teams (which store
 * no names on the match — they are attached when read) said "Team A were ahead by 6 runs when play stopped
 * (result stands)". The decision now names the teams, as completion does (audit #81 / #87).
 */
import { fakeDb } from './helpers/fakeSupabase';

const id = (n: number) => `ffffffff-ffff-4fff-8fff-${String(n).padStart(12, '0')}`;
const ORG = id(2); const M = id(10); const TA = id(20); const TB = id(21);
let db = fakeDb({});
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/sportCache', () => ({ getSport: jest.fn(async () => ({ slug: 'cricket' })), normSportSlug: (s: string) => s }));
jest.mock('../utils/knockout', () => ({ isKnockoutBracketMatch: jest.fn(async () => false) }));
jest.mock('../controllers/tournaments.controller', () => ({ advanceTournamentWinner: jest.fn(async () => undefined), tournamentSettingsOf: jest.fn(async () => ({})) }));
const told: string[] = [];
jest.mock('../utils/notify', () => ({ notifyUsers: jest.fn(async (_i: string[], n: { title: string; body: string }) => { told.push(`${n.title} | ${n.body}`); }), matchAudienceIds: jest.fn(async () => ['u']), matchFollowerIds: jest.fn(async () => []) }));
// eslint-disable-next-line import/first
import { decideMatch } from '../controllers/matchDecision.controller';

const run = async (body: object) => {
  const r: any = { statusCode: 200, body: null };
  r.status = jest.fn((c: number) => { r.statusCode = c; return r; });
  r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await decideMatch({ userId: ORG, params: { id: M }, body, query: {} } as any, r);
  return r;
};
const casual = { id: M, sport_id: 'sp', tournament_id: null, created_by: ORG, status: 'abandoned', round: null, group_label: null, next_match_id: null, team_a_id: TA, team_b_id: TB, team_a_name: null, team_b_name: null, format: 'T20', score_summary: { A: { runs: 8, score: 8, balls: 6, wickets: 0 }, B: { runs: 2, score: 2, balls: 2, wickets: 0 } } };
beforeEach(() => { told.length = 0; db = fakeDb({ matches: [{ ...casual }], teams: [{ id: TA, name: 'Shivajinagar Strikers' }, { id: TB, name: 'Deccan Daredevils' }] }); });

test('result stands names the registered team', async () => {
  const r = await run({ decision: 'stands', reason: 'Rain stopped play' });
  expect([r.statusCode, r.body?.error]).toEqual([200, undefined]);
  expect(db.t('matches')[0]!.score_summary.result).toBe('Shivajinagar Strikers were ahead by 6 runs when play stopped (result stands)');
  expect(told[0]).toMatch(/^Shivajinagar Strikers vs Deccan Daredevils \| /);
});
test('awarded names it too', async () => {
  await run({ decision: 'awarded', reason: 'Rain', winner_side: 'B', score: { A: 0, B: 1 } });
  expect(db.t('matches')[0]!.score_summary.result).toMatch(/^Deccan Daredevils awarded the match/);
  expect(told[0]).toMatch(/^Shivajinagar Strikers vs Deccan Daredevils \| .*awarded to Deccan Daredevils/);
});
test('one stored name, one registered team', async () => {
  db = fakeDb({ matches: [{ ...casual, team_a_name: 'Camp XI' }], teams: [{ id: TA, name: 'Shivajinagar Strikers' }, { id: TB, name: 'Deccan Daredevils' }] });
  await run({ decision: 'stands', reason: 'Rain' });
  expect(db.t('matches')[0]!.score_summary.result).toBe('Camp XI were ahead by 6 runs when play stopped (result stands)');
});
test('an empty or placeholder stored name gives way to the team\'s name', async () => {
  db = fakeDb({ matches: [{ ...casual, team_a_name: '', team_b_name: 'TBD' }], teams: [{ id: TA, name: 'Shivajinagar Strikers' }, { id: TB, name: 'Deccan Daredevils' }] });
  await run({ decision: 'awarded', reason: 'Rain', winner_side: 'B', score: { A: 0, B: 1 } });
  expect(db.t('matches')[0]!.score_summary.result).toMatch(/^Deccan Daredevils awarded the match/);
  expect(told[0]).toMatch(/^Shivajinagar Strikers vs Deccan Daredevils \| /);
});
test('a missing team row falls back to the unnamed side\'s words (E64 final h: not "Team A") without failing', async () => {
  db = fakeDb({ matches: [{ ...casual }], teams: [{ id: TB, name: 'Deccan Daredevils' }] });
  const r = await run({ decision: 'stands', reason: 'Rain' });
  expect(r.statusCode).toBe(200);
  expect(db.t('matches')[0]!.score_summary.result).toBe('Home team were ahead by 6 runs when play stopped (result stands)'); // E64 final h
});

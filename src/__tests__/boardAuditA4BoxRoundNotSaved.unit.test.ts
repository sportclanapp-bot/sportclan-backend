/**
 * Board audit round 1, A4 sibling (17 Dec 2026) · a box league's next round whose matches could not be written. Before,
 * the round number moved on and the boxes were re-labelled, the insert's error was ignored, and the answer was ok: a
 * round with no matches, players moved between boxes for nothing, and the next tap said "already started". Now nothing
 * moves until the round is saved: 503 ROUND_NOT_SAVED, the round number back, every entry still in its box; a retry
 * starts it.
 */
import { fakeDb } from './helpers/fakeSupabase';

let failInsert = false;
let db = fakeDb();
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/notify', () => ({ ...jest.requireActual('../utils/notify'), notifyUser: jest.fn(), notifyUsers: jest.fn(async () => undefined), notifyUnlessBlocked: jest.fn(), matchAudienceIds: jest.fn(async () => []) }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), isTournamentOrganiser: jest.fn(async () => true) }));
jest.mock('../utils/entryLineups', () => ({ fillEntryLineups: jest.fn(async () => undefined) }));
// the fake database can't read a json path, so the compare-and-set narrow is off (as the Swiss tests)
jest.mock('../utils/settingsKeys', () => {
  const actual = jest.requireActual('../utils/settingsKeys');
  return { ...actual, writeSettings: (id: string, build: unknown, opts: Record<string, unknown> = {}) => actual.writeSettings(id, build, { ...opts, narrow: undefined }) };
});
// eslint-disable-next-line import/first
import { nextBoxRound } from '../controllers/tournaments.controller';

const g = (k: string, box: string, a: string, b: string, w: string) => ({ id: k, tournament_id: 'T', round: 1, group_label: box, team_a_id: a, team_b_id: b, winner_team_id: w,
  status: 'completed', voided_at: null, score_summary: { team_a_score: w === a ? 2 : 0, team_b_score: w === b ? 2 : 0 }, overs: null });
const ALL = ['S1', 'S2', 'S3', 'S4', 'S5', 'S6'];
const seed = () => {
  failInsert = false;
  db = fakeDb({
    tournaments: [{ id: 'T', name: 'Box', format: 'box', status: 'live', fixtures_generated: true, created_by: 'org', sport_id: 's', settings: { v: 1, box: { round: 1, up: 1, down: 1, size: 3 } }, tiebreaker_rules: [], entry_kind: 'singles', start_date: '2027-01-10' }],
    sports: [{ id: 's', slug: 'badminton' }], tournament_organisers: [], tournament_changes: [], team_members: [],
    tournament_entries: ALL.map((t, i) => ({ id: `e${t}`, tournament_id: 'T', team_id: t, group_label: i < 3 ? '1' : '2', seed: i + 1, status: 'approved', entered_at: '2026-10-01T00:00:00Z', team: { name: t } })),
    teams: ALL.map((id) => ({ id, name: id })),
    // box 1 table S1, S2, S3; box 2 table S4, S5, S6 → S3 down, S4 up
    matches: [g('m1', '1', 'S1', 'S2', 'S1'), g('m2', '1', 'S1', 'S3', 'S1'), g('m3', '1', 'S2', 'S3', 'S2'), g('m4', '2', 'S4', 'S5', 'S4'), g('m5', '2', 'S4', 'S6', 'S4'), g('m6', '2', 'S5', 'S6', 'S5')],
  }, { fail: (t, op) => (failInsert && t === 'matches' && op === 'insert' ? { message: 'insert failed', code: '57014' } : null) });
};
const res = () => { const r: any = { statusCode: 200, body: null }; r.status = (c: number) => { r.statusCode = c; return r; }; r.json = (b: unknown) => { r.body = b; return r; }; return r; };
const boxes = () => Object.fromEntries(db.t('tournament_entries').map((e: any) => [e.team_id, e.group_label]));

test('the matches aren’t saved: 503, round 1 still, nobody moved; a retry starts round 2 and moves S3 down, S4 up', async () => {
  seed();
  failInsert = true;
  const r = res();
  await nextBoxRound({ userId: 'org', params: { id: 'T' }, body: {}, query: {} } as any, r);
  expect([r.statusCode, r.body?.code]).toEqual([503, 'ROUND_NOT_SAVED']);
  expect(r.body.error).toBe('Round 2 couldn’t be started — its matches weren’t saved. Try again.');
  expect(db.t('tournaments')[0]!.settings.box.round).toBe(1);
  expect(boxes()).toEqual({ S1: '1', S2: '1', S3: '1', S4: '2', S5: '2', S6: '2' });
  expect(db.t('matches')).toHaveLength(6);
  failInsert = false;
  const again = res();
  await nextBoxRound({ userId: 'org', params: { id: 'T' }, body: {}, query: {} } as any, again);
  expect(again.statusCode).toBe(200);
  expect(db.t('tournaments')[0]!.settings.box.round).toBe(2);
  expect(boxes()).toEqual({ S1: '1', S2: '1', S4: '1', S3: '2', S5: '2', S6: '2' });
  expect(db.t('matches').filter((m: any) => m.round === 2)).toHaveLength(6);
});

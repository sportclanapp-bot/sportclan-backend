/**
 * Voided-live (b) · VL-096 / 097: a box league's table counts no voided game, and a voided game (even one
 * voided while live) doesn't hold the next round back.
 */
import { fakeDb } from './helpers/fakeSupabase';

const V = '2026-12-08T06:00:00Z';
let db = fakeDb();
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/notify', () => ({ ...jest.requireActual('../utils/notify'), notifyUser: jest.fn(), notifyUsers: jest.fn(async () => undefined), notifyUnlessBlocked: jest.fn(), matchAudienceIds: jest.fn(async () => []) }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), isTournamentOrganiser: jest.fn(async () => true) }));
jest.mock('../utils/settingsKeys', () => ({ ...jest.requireActual('../utils/settingsKeys'), writeSettings: jest.fn(async (_id: string, f: (c: any) => any) => ({ ok: true, settings: f({ v: 1, box: { round: 1, up: 1, down: 1 } }) })) }));
// eslint-disable-next-line import/first
import { boxTables, nextBoxRound } from '../controllers/tournaments.controller';

const g = (k: string, a: string, b: string, w: string | null, o: Record<string, unknown> = {}) => ({ id: k, tournament_id: 'T', round: 1, group_label: '1', team_a_id: a, team_b_id: b, winner_team_id: w,
  status: 'completed', voided_at: null, score_summary: { team_a_score: w === a ? 2 : 0, team_b_score: w === b ? 2 : 0 }, overs: null, ...o });
const seed = (matches: Record<string, unknown>[]) => {
  db = fakeDb({
    tournaments: [{ id: 'T', name: 'Box', format: 'box', status: 'live', fixtures_generated: true, created_by: 'org', sport_id: 's', settings: { v: 1, box: { round: 1, up: 1, down: 1 } }, tiebreaker_rules: [], entry_kind: 'singles', start_date: '2027-01-10' }],
    sports: [{ id: 's', slug: 'badminton' }], tournament_organisers: [], tournament_changes: [], team_members: [],
    tournament_entries: ['S1', 'S2'].map((t, i) => ({ id: `e${t}`, tournament_id: 'T', team_id: t, group_label: '1', seed: i + 1, status: 'approved', entered_at: '2026-10-01T00:00:00Z', team: { name: t } })),
    teams: [{ id: 'S1', name: 'S1' }, { id: 'S2', name: 'S2' }],
    matches,
  });
};

test('VL-096: two voided wins don’t put S2 above S1', async () => {
  seed([g('m1', 'S1', 'S2', 'S1'), g('v1', 'S2', 'S1', 'S2', { voided_at: V }), g('v2', 'S2', 'S1', 'S2', { voided_at: V })]);
  expect(await boxTables('T', { settings: { box: { round: 1 } }, tiebreaker_rules: [] })).toEqual([['S1', 'S2']]);
});
test('VL-097: a game voided while live doesn’t keep the round open', async () => {
  seed([g('m1', 'S1', 'S2', 'S1'), g('v1', 'S2', 'S1', null, { status: 'live', voided_at: V })]);
  const r: any = { statusCode: 200, body: null }; r.status = (c: number) => { r.statusCode = c; return r; }; r.json = (b: unknown) => { r.body = b; return r; };
  await nextBoxRound({ userId: 'org', params: { id: 'T' }, body: {}, query: {} } as any, r);
  expect(r.body?.code).not.toBe('BOX_ROUND_OPEN');
  expect(r.statusCode).toBe(200);
});

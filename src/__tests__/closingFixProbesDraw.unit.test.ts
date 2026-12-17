/**
 * Closing check (18 Dec 2026) · probes for my decision-2 mutants that SURVIVED the builder's tests (harness from
 * boardAudit2D2DrawAllOrNothing). Each passes on 46125a8d as built and is aimed at one survivor:
 *   P2 · CC-D2c  the draw failed after its games were saved (a bye) AND the take-back failed → `partial: true`, the
 *                "Make the draw again" words (never "nothing changed" while games are left)
 *   P4 · CC-D2h  a groups → knockout whose seeding left a first-round bye waiting → the hourly sweep moves it on
 */
import { fakeDb } from './helpers/fakeSupabase';

let hook: ((t: string, op: string) => { message: string } | null) | null = null;
let failArchive = false;
let db = fakeDb();
const mkDb = (seed: Parameters<typeof fakeDb>[0]) => {
  const d = fakeDb(seed, { jsonPaths: true, postgrestArrays: true, fail: (t, op) => hook?.(t, op) ?? null });
  const rpc = d.client.rpc;
  (d.client as { rpc: typeof rpc }).rpc = async (fn: string, args?: Record<string, any>) => (failArchive && fn === 'delete_with_reason' ? { data: null, error: { message: 'delete failed' } } : rpc(fn, args)) as never;
  return d;
};
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/notify', () => ({ ...jest.requireActual('../utils/notify'), notifyUser: jest.fn(), notifyUsers: jest.fn(async () => undefined), notifyUnlessBlocked: jest.fn(), matchAudienceIds: jest.fn(async () => []), matchFollowerIds: jest.fn(async () => []) }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), isTournamentOrganiser: jest.fn(async () => true), swissDeskPeople: jest.fn(async () => []), tournamentOrganiserIds: jest.fn(async () => ['org']) }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: 'tennis' })) }));
jest.mock('../utils/sportSlug', () => ({ sportSlugOf: jest.fn(async () => 'tennis') }));
jest.mock('../utils/entryLineups', () => ({ ...jest.requireActual('../utils/entryLineups'), fillEntryLineups: jest.fn(async () => undefined) }));
jest.mock('../utils/tournamentChat', () => ({ syncTournamentChatMembers: jest.fn(async () => undefined), syncAfterSuccess: jest.fn(), canOpenTournamentChat: jest.fn(async () => false) }));
// eslint-disable-next-line import/first
import { generateFixtures, sweepStalledDraws } from '../controllers/tournaments.controller';

const G = '11111111-1111-4111-8111-111111111111';
const res = () => { const r: any = { statusCode: 200, body: null, setHeader: jest.fn(), on: jest.fn(), once: jest.fn() }; r.status = (c: number) => { r.statusCode = c; return r; }; r.json = (b: unknown) => { r.body = b; return r; }; return r; };
beforeEach(() => { hook = null; failArchive = false; jest.spyOn(console, 'error').mockImplementation(() => undefined); jest.spyOn(console, 'warn').mockImplementation(() => undefined); });
afterEach(() => jest.restoreAllMocks());

test('P2 · CC-D2c: a bye fails after the games are saved and the take-back fails too → partial, "Make the draw again"', async () => {
  db = mkDb({
    tournaments: [{ id: G, name: 'Cup', format: 'knockout', sport_id: 's', created_by: 'org', status: 'upcoming', fixtures_generated: false, is_parent: false, parent_id: null, entry_kind: 'team', settings: { v: 1 }, match_rules: null,
      start_date: '2027-01-10', end_date: '2027-01-30', daily_start_time: '09:00', daily_end_time: '21:00', match_duration_minutes: 60, buffer_minutes: 10, ground_count: 4, ground_names: null, venue: null, city_id: null,
      num_groups: 2, group_size: 4, qualifiers_per_group: 2, updated_at: new Date().toISOString() }],
    tournament_entries: Array.from({ length: 5 }, (_, i) => `T${i + 1}`).map((t, i) => ({ id: `e${t}`, tournament_id: G, team_id: t, seed: i + 1, status: 'approved', entered_at: '2026-10-01T00:00:00Z', group_label: null, club: null, team: { id: t, name: t } })),
    matches: [], tournament_days: [], team_members: [], tournament_organisers: [], tournament_changes: [],
  });
  hook = (t, op) => (t === 'matches' && (op === 'update' || op === 'delete') ? { message: 'write failed' } : null);
  failArchive = true;
  const r = res();
  await generateFixtures({ userId: 'org', params: { id: G }, body: {}, query: {} } as any, r);
  expect(db.t('matches').length).toBeGreaterThan(0); // the games are still there (the take-back failed)
  expect([r.statusCode, r.body.code, r.body.partial]).toEqual([503, 'DRAW_NOT_SAVED', true]);
  expect(r.body.error).toContain('Make the draw again');
});

test('P4 · CC-D2h: groups → knockout seeded with a first-round bye left waiting → the sweep moves it on', async () => {
  const gm = (id: string, label: string, a: string, b: string) => ({ id, tournament_id: G, round: 0, match_no: 0, group_label: label, team_a_id: a, team_b_id: b, team_a_name: a, team_b_name: b, winner_team_id: a, status: 'completed', voided_at: null, score_summary: {}, bracket: null, next_match_id: null, next_slot: null });
  db = mkDb({
    tournaments: [{ id: G, name: 'Groups', format: 'groups_knockout', sport_id: 's', created_by: 'org', status: 'live', fixtures_generated: true, settings: { v: 1 }, tiebreaker_rules: [], num_groups: 2, group_size: 2, qualifiers_per_group: 2 }],
    tournament_entries: [['A', 'a1'], ['A', 'a2'], ['B', 'b1'], ['B', 'b2']].map(([l, t]) => ({ id: `e${t}`, tournament_id: G, team_id: t, group_label: l, club: null, status: 'approved', team: { id: t, name: t } })),
    matches: [gm('g1', 'A', 'a1', 'a2'), gm('g2', 'B', 'b1', 'b2'),
      { id: 'k1', tournament_id: G, round: 1, match_no: 0, group_label: null, bracket: null, team_a_id: 'a1', team_b_id: null, team_a_name: 'a1', team_b_name: 'BYE', status: 'scheduled', voided_at: null, winner_team_id: null, next_match_id: 'f', next_slot: 'A', score_summary: {} },
      { id: 'k2', tournament_id: G, round: 1, match_no: 1, group_label: null, bracket: null, team_a_id: 'b1', team_b_id: 'a2', team_a_name: 'b1', team_b_name: 'a2', status: 'scheduled', voided_at: null, winner_team_id: null, next_match_id: 'f', next_slot: 'B', score_summary: {} },
      { id: 'f', tournament_id: G, round: 2, match_no: 0, group_label: null, bracket: null, team_a_id: null, team_b_id: null, team_a_name: 'TBD', team_b_name: 'TBD', status: 'scheduled', voided_at: null, winner_team_id: null, next_match_id: null, next_slot: null, score_summary: {} }],
    team_members: [], tournament_organisers: [], tournament_changes: [],
  });
  await sweepStalledDraws();
  const k1 = db.t('matches').find((m) => m.id === 'k1')!; const f = db.t('matches').find((m) => m.id === 'f')!;
  expect([k1.status, k1.winner_team_id, f.team_a_id]).toEqual(['completed', 'a1', 'a1']);
});

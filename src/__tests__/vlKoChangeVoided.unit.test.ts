/**
 * Voided-live (b) · VL-091 / 092 (P2C-24): a group result changing who plays a knockout match is refused only
 * when that match has started — a voided one (even live) hasn't, nor has a bye whose next match is voided.
 */
import { fakeDb } from './helpers/fakeSupabase';

const V = '2026-12-08T06:00:00Z';
const id = (n: number) => `d9d9d9d9-d9d9-4d9d-8d9d-${String(n).padStart(12, '0')}`;
const T = id(1); const ORG = id(2);
const A1 = id(10); const A2 = id(11); const B1 = id(12); const B2 = id(13);
let db = fakeDb();
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/notify', () => ({ ...jest.requireActual('../utils/notify'), notifyUser: jest.fn(), notifyUsers: jest.fn(async () => undefined), notifyUnlessBlocked: jest.fn(), matchAudienceIds: jest.fn(async () => []) }));
jest.mock('../utils/tournamentChat', () => ({ syncTournamentChatMembers: jest.fn(), syncAfterSuccess: jest.fn(), canOpenTournamentChat: jest.fn() }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ id: 's-fb', slug: 'football' })) }));
// eslint-disable-next-line import/first
import { knockoutChangeFor } from '../controllers/tournaments.controller';

const G_A = id(100);
const grp = (n: number, g: string, a: string, b: string) => ({ id: id(n), tournament_id: T, round: 0, group_label: g, bracket: null, status: 'completed', team_a_id: a, team_b_id: b, team_a_name: a, team_b_name: b,
  winner_team_id: a, score_summary: { A: { score: 2 }, B: { score: 0 } }, overs: null, voided_at: null, next_match_id: null, match_no: n });
const seed = (k: Record<string, unknown>, extra: Record<string, unknown>[] = []) => {
  db = fakeDb({
    tournaments: [{ id: T, name: 'Cup', format: 'groups_knockout', status: 'live', created_by: ORG, parent_id: null, sport_id: 's-fb', settings: { v: 1 }, tiebreaker_rules: [], qualifiers_per_group: 1, champion_team_id: null, match_rules: null, entry_kind: 'team' }],
    sports: [{ id: 's-fb', slug: 'football' }], tournament_organisers: [], tournament_changes: [], team_members: [],
    tournament_entries: [[A1, 'A'], [A2, 'A'], [B1, 'B'], [B2, 'B']].map(([t, g]) => ({ tournament_id: T, team_id: t, status: 'approved', group_label: g, seed: null, team: { id: t, name: t, short_name: null } })),
    teams: [A1, A2, B1, B2].map((t) => ({ id: t, name: t })),
    matches: [grp(100, 'A', A1, A2), grp(101, 'B', B1, B2),
      { id: id(200), tournament_id: T, round: 1, match_no: 1, group_label: null, bracket: null, status: 'scheduled', voided_at: null, winner_team_id: null, team_a_id: A1, team_b_id: B1, team_a_name: A1, team_b_name: B1, next_match_id: null, next_slot: null, ...k },
      ...extra],
  });
};
const flipA = () => new Map([[G_A, { winner_team_id: A2, score_summary: { A: { score: 0 }, B: { score: 2 } } }]]);

test('VL-091: the knockout match it changes was voided while live — not started, the change goes ahead', async () => {
  seed({ status: 'live', voided_at: V });
  const c = await knockoutChangeFor(T, flipA());
  expect([c.refusal, c.changed]).toEqual([null, [id(200)]]);
  seed({ status: 'live' }); // control: the same match live and not voided refuses
  expect((await knockoutChangeFor(T, flipA())).refusal).toMatch(/has started/);
});
test('VL-092: a bye whose next match was voided while live has not started', async () => {
  const nx = { id: id(300), tournament_id: T, round: 2, match_no: 1, group_label: null, bracket: null, status: 'live', voided_at: V, team_a_id: A1, team_b_id: null, next_match_id: null };
  seed({ team_b_id: null, team_b_name: 'BYE', next_match_id: id(300), next_slot: 'A' }, [nx]);
  expect((await knockoutChangeFor(T, flipA())).refusal).toBeNull();
});

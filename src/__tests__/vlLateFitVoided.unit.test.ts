/**
 * Voided-live (b) · VL-P22 / 072 / 073 / 074 / 075: fitting a late team in (AD-18) reads past voided fixtures —
 * a voided fixture holds no court or team time, gives no bye, sets no first round, no knockout start, no matchday.
 */
import { fakeDb } from './helpers/fakeSupabase';

const V = '2026-12-08T06:00:00Z';
const id = (n: number) => `f1f1f1f1-f1f1-4f1f-8f1f-${String(n).padStart(12, '0')}`;
const T = id(1); const ORG = id(2); const LATE = id(50);
let db = fakeDb();
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/notify', () => ({ ...jest.requireActual('../utils/notify'), notifyUser: jest.fn(), notifyUsers: jest.fn(async () => undefined), matchAudienceIds: jest.fn(async () => []) }));
jest.mock('../utils/sportSlug', () => ({ sportSlugOf: jest.fn(async () => 'football') }));
// eslint-disable-next-line import/first
import { fitLateTeam } from '../controllers/tournaments.controller';

const teams = (ns: number[]) => ns.map((n) => ({ id: id(n), name: `T${n}`, created_by: ORG, kind: 'club', deleted_at: null }));
const fx = (n: number, o: Record<string, unknown>) => ({ id: id(100 + n), tournament_id: T, status: 'scheduled', voided_at: null, winner_team_id: null, score_summary: {}, bracket: null, group_label: null, next_match_id: null, next_slot: null, ground_label: 'Pitch 1', match_no: n, ...o });
const seed = (format: string, matches: Record<string, unknown>[], entries: Array<{ n: number; group?: string; seed?: number }>, extra: Record<string, unknown> = {}) => {
  db = fakeDb({
    tournaments: [{ id: T, name: 'Cup', format, status: 'upcoming', created_by: ORG, parent_id: null, entry_kind: 'team', sport_id: 's-fb', settings: { v: 1 }, fixtures_generated: true,
      start_date: '2027-01-10', end_date: '2027-01-20', registration_deadline: null, max_teams: null, ground_count: 1, ground_names: ['Pitch 1'], match_rules: null, daily_start_time: '10:00:00', daily_end_time: '20:00:00', match_duration_minutes: 60, ...extra }],
    sports: [{ id: 's-fb', slug: 'football', is_active: true }],
    teams: teams([...entries.map((e) => e.n), 50]),
    team_members: [], tournament_organisers: [], tournament_changes: [], tournament_day_windows: [],
    tournament_entries: entries.map((e) => ({ id: id(300 + e.n), tournament_id: T, team_id: id(e.n), status: 'approved', group_label: e.group ?? null, seed: e.seed ?? null })),
    matches,
  });
};
const newRows = () => db.t('matches').filter((m) => m.team_a_id === LATE || m.team_b_id === LATE);

const AT = '2027-01-10T04:30:00.000Z'; // the day's first slot
const pair = (n: number, a: number, b: number | null, o: Record<string, unknown> = {}) => fx(n, { team_a_id: id(a), team_b_id: b ? id(b) : null, team_a_name: `T${a}`, team_b_name: b ? `T${b}` : 'BYE', ...o });

// Only a voided BYE gets this far: any other voided fixture means the draw has started (DRAW_STARTED).
test('VL-075: a voided bye sets no matchday — the late team’s matches are new rounds', async () => {
  seed('round_robin', [pair(1, 10, 11, { round: 1, scheduled_at: '2027-01-11T04:30:00.000Z' }), pair(2, 12, null, { round: 7, scheduled_at: AT, voided_at: V })], [{ n: 10 }, { n: 11 }, { n: 12 }]);
  const r0 = await fitLateTeam(T, LATE, ORG); expect([r0.status, r0.body.code]).toEqual([200, undefined]);
  expect(newRows().filter((m) => Date.parse(m.scheduled_at) < Date.parse('2027-01-11T04:30:00.000Z')).map((m) => m.round)).not.toContain(7);
});
const ko = (extra: Record<string, unknown>[]) => [
  pair(1, 10, null, { round: 1, scheduled_at: AT, next_match_id: id(103), next_slot: 'A' }),
  pair(2, 11, 12, { round: 1, scheduled_at: '2027-01-10T08:30:00.000Z', next_match_id: id(103), next_slot: 'B' }),
  fx(3, { round: 2, team_a_id: id(10), team_b_id: null, team_a_name: 'T10', team_b_name: 'TBD', scheduled_at: '2027-01-12T04:30:00.000Z' }),
  ...extra,
];
const koEntries = [{ n: 10, seed: 1 }, { n: 11, seed: 2 }, { n: 12, seed: 3 }, { n: 13, seed: 4 }];
const lateOpponent = () => { const m = newRows()[0]; return m ? (m.team_a_id === LATE ? m.team_b_id : m.team_a_id) : null; };
test('VL-P22: a voided bye holds no court time — the late team’s match takes its slot', async () => {
  seed('knockout', [
    pair(1, 10, null, { round: 1, scheduled_at: '2027-01-10T06:30:00.000Z', next_match_id: id(103), next_slot: 'A' }),
    pair(2, 11, 12, { round: 1, scheduled_at: '2027-01-10T08:30:00.000Z', next_match_id: id(103), next_slot: 'B' }),
    fx(3, { round: 2, team_a_id: id(10), team_b_id: null, team_a_name: 'T10', team_b_name: 'TBD', scheduled_at: '2027-01-12T04:30:00.000Z' }),
    pair(4, 13, null, { round: 1, scheduled_at: AT, voided_at: V }),
  ], [{ n: 10, seed: 3 }, { n: 11, seed: 1 }, { n: 12, seed: 2 }, { n: 13, seed: 4 }].map((e) => (e.n === 13 ? { ...e, seed: 0 } : e)));
  const r = await fitLateTeam(T, LATE, ORG);
  expect([r.status, r.body.code]).toEqual([200, undefined]);
  expect(newRows()[0]!.scheduled_at).toBe(AT);
});
test('VL-073: a voided bye is not the late team’s place (the weakest seed’s bye that stands is)', async () => {
  seed('knockout', ko([pair(4, 13, null, { round: 1, scheduled_at: '2027-01-10T06:30:00.000Z', voided_at: V })]), koEntries);
  const r = await fitLateTeam(T, LATE, ORG);
  expect(r.status).toBe(200);
  expect(lateOpponent()).toBe(id(10));
});
test('VL-072: a voided fixture in an earlier round does not move the first round (the bye is still found)', async () => {
  seed('knockout', ko([pair(4, 13, null, { round: 0, scheduled_at: '2027-01-10T06:30:00.000Z', voided_at: V })]), koEntries);
  const r = await fitLateTeam(T, LATE, ORG);
  expect([r.status, r.body.code]).toEqual([200, undefined]);
  expect(lateOpponent()).toBe(id(10));
});
test('VL-074: a voided knockout fixture timed early does not close the group stage to a late team', async () => {
  seed('groups_knockout', [
    pair(1, 10, 11, { round: 1, group_label: 'A', scheduled_at: AT }),
    pair(2, 12, 13, { round: 1, group_label: 'B', scheduled_at: '2027-01-10T08:30:00.000Z' }),
    fx(3, { round: 2, team_a_id: null, team_b_id: null, team_a_name: 'Winner A', team_b_name: 'Winner B', scheduled_at: '2027-01-18T04:30:00.000Z' }),
    fx(4, { round: 2, status: 'cancelled', team_a_id: null, team_b_id: null, team_a_name: 'Winner A', team_b_name: 'Winner B', scheduled_at: '2027-01-10T06:30:00.000Z', voided_at: V }),
  ], [{ n: 10, group: 'A' }, { n: 11, group: 'A' }, { n: 12, group: 'B' }, { n: 13, group: 'B' }]);
  const r = await fitLateTeam(T, LATE, ORG);
  expect([r.status, r.body.code]).toEqual([200, undefined]);
  expect(newRows()).toHaveLength(2);
});

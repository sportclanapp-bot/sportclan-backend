/**
 * Closing check B1 (18 Dec 2026) · the hourly sweep repairs byes already stuck (a draw made before the bye's move on was
 * checked), and the knockout's other follow-on writes are all or nothing:
 *  - sweep: a bye marked done whose player never reached the next match → moved on; a bye still waiting (any round, either
 *    draw) → played out; a double elimination's BYE that never reached the back draw → put there; a place already filled
 *    is never overwritten; a failed read changes nothing.
 *  - P2C-24 (a group result changed the knockout's places): a write that fails puts the knockout back as it was.
 *  - a late team fitted into a bye whose team had gone through: the next round's take-out not saved → the bye, the next
 *    round and the entry put back as they were.
 */
import { fakeDb } from './helpers/fakeSupabase';

type Op = 'select' | 'insert' | 'update' | 'delete';
type Q = { cols: string | null; set?: any };
let hook: ((t: string, op: Op, q: Q) => { message: string } | null) | null = null;
let db = fakeDb();
const mkDb = (seed: Parameters<typeof fakeDb>[0]) => { hook = null; return fakeDb(seed, { jsonPaths: true, postgrestArrays: true, fail: (t, op, q) => hook?.(t, op, q) ?? null }); };
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/notify', () => ({ ...jest.requireActual('../utils/notify'), notifyUser: jest.fn(), notifyUsers: jest.fn(async () => undefined), notifyUnlessBlocked: jest.fn(), matchAudienceIds: jest.fn(async () => []), matchFollowerIds: jest.fn(async () => []) }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), isTournamentOrganiser: jest.fn(async () => true), swissDeskPeople: jest.fn(async () => []), tournamentOrganiserIds: jest.fn(async () => ['org']) }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: 'football' })) }));
jest.mock('../utils/sportSlug', () => ({ sportSlugOf: jest.fn(async () => 'football') }));
jest.mock('../utils/entryLineups', () => ({ ...jest.requireActual('../utils/entryLineups'), fillEntryLineups: jest.fn(async () => undefined) }));
jest.mock('../utils/tournamentChat', () => ({ syncTournamentChatMembers: jest.fn(async () => undefined), syncAfterSuccess: jest.fn(), canOpenTournamentChat: jest.fn(async () => false) }));
// eslint-disable-next-line import/first
import { generateFixtures, sweepStalledDraws, drawByeProblems, applyKnockoutChange, fitLateTeam, type DrawByeRow } from '../controllers/tournaments.controller';

const res = () => { const r: any = { statusCode: 200, body: null, setHeader: jest.fn(), on: jest.fn(), once: jest.fn() }; r.status = (c: number) => { r.statusCode = c; return r; }; r.json = (b: unknown) => { r.body = b; return r; }; return r; };
beforeEach(() => { hook = null; jest.spyOn(console, 'error').mockImplementation(() => undefined); jest.spyOn(console, 'warn').mockImplementation(() => undefined); });
afterEach(() => jest.restoreAllMocks());
const G = '11111111-1111-4111-8111-111111111111';
const drawn = async (n: number, settings: Record<string, unknown> = {}) => {
  db = mkDb({
    tournaments: [{ id: G, name: 'Cup', format: 'knockout', sport_id: 's', created_by: 'org', status: 'upcoming', fixtures_generated: false, is_parent: false, parent_id: null, entry_kind: 'team', settings: { v: 1, ...settings }, match_rules: null,
      start_date: '2027-01-10', end_date: '2027-01-30', daily_start_time: '09:00', daily_end_time: '21:00', match_duration_minutes: 60, buffer_minutes: 10, ground_count: 4, ground_names: null, venue: null, city_id: null, updated_at: new Date().toISOString() }],
    tournament_entries: Array.from({ length: n }, (_, i) => `T${i + 1}`).map((t, i) => ({ id: `e${t}`, tournament_id: G, team_id: t, seed: i + 1, status: 'approved', entered_at: '2026-10-01T00:00:00Z', group_label: null, club: null, team: { id: t, name: t } })),
    matches: [], tournament_days: [], team_members: [], tournament_organisers: [], tournament_changes: [],
  });
  const r = res();
  await generateFixtures({ userId: 'org', params: { id: G }, body: {}, query: {} } as any, r);
  expect(r.statusCode).toBe(200);
};
const rows = () => db.t('matches') as DrawByeRow[];
const row = (id: string) => db.t('matches').find((m) => m.id === id)!;
const byes = () => rows().filter((m) => m.round === 1 && !m.bracket && (m.team_a_name === 'BYE' || m.team_b_name === 'BYE') && !!m.team_a_id !== !!m.team_b_id);
const slotOf = (b: DrawByeRow) => { const nx = row(b.next_match_id!); return b.next_slot === 'A' ? nx.team_a_id : nx.team_b_id; };
/** what a draw made before the closing-check fix could leave: the bye done, its player not in round 2 */
const unmoved = (b: DrawByeRow) => { const nx = row(b.next_match_id!); if (b.next_slot === 'A') Object.assign(nx, { team_a_id: null, team_a_name: 'TBD' }); else Object.assign(nx, { team_b_id: null, team_b_name: 'TBD' }); };

describe('the sweep repairs byes already stuck', () => {
  test('control: a draw whole → nothing to repair, nothing written', async () => {
    await drawn(5);
    const before = JSON.stringify(rows());
    await sweepStalledDraws();
    expect(JSON.stringify(rows())).toBe(before);
  });
  test('three byes done, none in round 2 → all three moved on', async () => {
    await drawn(5);
    for (const b of byes()) unmoved(b);
    expect(drawByeProblems(rows()).map((p) => p.kind)).toEqual(['not_moved_on', 'not_moved_on', 'not_moved_on']);
    await sweepStalledDraws();
    expect(drawByeProblems(rows())).toEqual([]);
    for (const b of byes()) expect(slotOf(b)).toBe(b.winner_team_id);
  });
  test('a bye still waiting → played out and moved on', async () => {
    await drawn(5);
    const b = byes()[0]!;
    unmoved(b); Object.assign(row(b.id), { status: 'scheduled', winner_team_id: null });
    await sweepStalledDraws();
    expect([row(b.id).status, slotOf(b)]).toEqual(['completed', b.team_a_id ?? b.team_b_id]);
  });
  test('its place in round 2 already taken by someone else → never overwritten', async () => {
    await drawn(5);
    const b = byes()[0]!;
    const nx = row(b.next_match_id!);
    if (b.next_slot === 'A') Object.assign(nx, { team_a_id: 'T9', team_a_name: 'T9' }); else Object.assign(nx, { team_b_id: 'T9', team_b_name: 'T9' });
    await sweepStalledDraws();
    expect(slotOf(b)).toBe('T9');
  });
  test('the sweep’s read of the draw fails → nothing changed (a failed read is not "all settled", nor a reason to write)', async () => {
    await drawn(5);
    for (const b of byes()) unmoved(b);
    const before = JSON.stringify(rows());
    hook = (t, op, q) => (t === 'matches' && op === 'select' && (q.cols ?? '').startsWith('id, status, round, match_no, group_label, bracket, third_place') ? { message: 'read failed' } : null);
    await sweepStalledDraws();
    expect(JSON.stringify(rows())).toBe(before);
  });
  test('a double elimination: a bye’s BYE that never reached the back draw → put there, and the back draw’s own bye played out', async () => {
    await drawn(5, { doubleElim: true });
    const b = byes().find((x) => x.loser_next_match_id)!;
    const ln = row(b.loser_next_match_id!);
    const was = { ...ln };
    Object.assign(ln, b.loser_next_slot === 'A' ? { team_a_name: 'TBD' } : { team_b_name: 'TBD' }, { status: was.status === 'cancelled' ? 'scheduled' : was.status });
    expect(drawByeProblems(rows()).length).toBeGreaterThan(0);
    await sweepStalledDraws();
    expect(drawByeProblems(rows())).toEqual([]);
  });
  test('a knockout with a third-place match: a semi-final bye’s BYE not on the third-place match → put there', async () => {
    await drawn(3, { thirdPlace: true });
    const third = rows().find((m) => m.third_place)!;
    Object.assign(row(third.id), { team_a_name: 'TBD', team_b_name: 'TBD', team_a_id: null, team_b_id: null });
    expect(drawByeProblems(rows()).map((p) => p.kind)).toEqual(['third_place_bye']);
    await sweepStalledDraws();
    expect(drawByeProblems(rows())).toEqual([]);
  });
});

describe('P2C-24 · a group result changed the knockout’s places', () => {
  const T = '22222222-2222-4222-8222-222222222222';
  const seed = () => mkDb({
    tournaments: [{ id: T, name: 'G', format: 'groups_knockout', status: 'live', created_by: 'org', settings: { v: 1 } }],
    matches: [
      { id: 'k0', tournament_id: T, round: 1, match_no: 0, group_label: null, team_a_id: 'A', team_b_id: null, team_a_name: 'A', team_b_name: 'BYE', status: 'completed', winner_team_id: 'A', next_match_id: 'f', next_slot: 'A', score_summary: {}, voided_at: null },
      { id: 'k1', tournament_id: T, round: 1, match_no: 1, group_label: null, team_a_id: 'C', team_b_id: 'D', team_a_name: 'C', team_b_name: 'D', status: 'scheduled', winner_team_id: null, next_match_id: 'f', next_slot: 'B', score_summary: {}, voided_at: null },
      { id: 'f', tournament_id: T, round: 2, match_no: 0, group_label: null, team_a_id: 'A', team_b_id: null, team_a_name: 'A', team_b_name: 'TBD', status: 'scheduled', winner_team_id: null, next_match_id: null, next_slot: null, score_summary: {}, voided_at: null },
    ],
    tournament_changes: [], tournament_entries: [], team_members: [],
  });
  const snap = () => db.t('matches').map((m) => [m.id, m.status, m.team_a_id, m.team_b_id, m.team_a_name, m.team_b_name, m.winner_team_id]);
  const change = { plan: [{ id: 'k0', a: { id: 'B', name: 'B' }, b: { id: 'C', name: 'C' } }, { id: 'k1', a: { id: 'A', name: 'A' }, b: null }], changed: ['k0', 'k1'] };
  test('control → both matches changed; the new bye (A) moved on, B v C to play', async () => {
    db = seed();
    await applyKnockoutChange(T, change as never);
    expect(snap()).toEqual([['k0', 'scheduled', 'B', 'C', 'B', 'C', null], ['k1', 'completed', 'A', null, 'A', 'BYE', 'A'], ['f', 'scheduled', null, 'A', 'TBD', 'A', null]]);
  });
  test.each([1, 2, 3, 4])('the knockout’s write #%d fails → thrown, every row back as it was', async (n) => {
    db = seed();
    const before = snap();
    let k = 0;
    hook = (t, op) => (t === 'matches' && op === 'update' && ++k === n ? { message: 'write failed' } : null);
    await expect(applyKnockoutChange(T, change as never)).rejects.toThrow('The knockout wasn’t changed');
    hook = null;
    expect(snap()).toEqual(before);
  });
});

describe('P2C-24 · a read in the new bye\u2019s move on fails', () => {
  const T = '22222222-2222-4222-8222-222222222222';
  test('the read of the next match (a withdrawn side?) fails → thrown, every row back as it was (never a bye moved on unchecked)', async () => {
    db = mkDb({
      tournaments: [{ id: T, name: 'G', format: 'groups_knockout', status: 'live', created_by: 'org', settings: { v: 1 } }],
      matches: [
        { id: 'k0', tournament_id: T, round: 1, match_no: 0, group_label: null, team_a_id: 'A', team_b_id: 'B', team_a_name: 'A', team_b_name: 'B', status: 'scheduled', winner_team_id: null, next_match_id: 'f', next_slot: 'A', score_summary: {}, voided_at: null },
        { id: 'f', tournament_id: T, round: 2, match_no: 0, group_label: null, team_a_id: null, team_b_id: null, team_a_name: 'TBD', team_b_name: 'TBD', status: 'scheduled', winner_team_id: null, next_match_id: null, next_slot: null, score_summary: {}, voided_at: null },
      ],
      tournament_changes: [], tournament_entries: [], team_members: [],
    });
    const before = db.t('matches').map((m) => ({ ...m }));
    hook = (t, op, q) => (t === 'matches' && op === 'select' && q.cols === 'team_a_id, team_b_id, status' ? { message: 'read failed' } : null);
    await expect(applyKnockoutChange(T, { plan: [{ id: 'k0', a: { id: 'A', name: 'A' }, b: null }], changed: ['k0'] } as never)).rejects.toThrow();
    hook = null;
    expect(db.t('matches').map((m) => [m.id, m.status, m.team_a_id, m.team_b_id, m.winner_team_id])).toEqual(before.map((m) => [m.id, m.status, m.team_a_id, m.team_b_id, m.winner_team_id]));
  });
});

describe('a late team takes a bye whose team had gone through', () => {
  const id = (n: number) => `f1f1f1f1-f1f1-4f1f-8f1f-${String(n).padStart(12, '0')}`;
  const T = id(1); const ORG = id(2); const LATE = id(50);
  const seed = () => mkDb({
    tournaments: [{ id: T, name: 'Cup', format: 'knockout', status: 'upcoming', created_by: ORG, parent_id: null, entry_kind: 'team', sport_id: 's-fb', settings: { v: 1 }, fixtures_generated: true,
      start_date: '2027-01-10', end_date: '2027-01-20', registration_deadline: null, max_teams: null, ground_count: 1, ground_names: ['Pitch 1'], match_rules: null, daily_start_time: '10:00:00', daily_end_time: '20:00:00', match_duration_minutes: 60 }],
    sports: [{ id: 's-fb', slug: 'football', is_active: true }],
    teams: [10, 11, 12, 50].map((n) => ({ id: id(n), name: `T${n}`, created_by: ORG, kind: 'club', deleted_at: null })),
    team_members: [], tournament_organisers: [], tournament_changes: [], tournament_day_windows: [], match_participants: [],
    tournament_entries: [10, 11, 12].map((n, i) => ({ id: id(300 + n), tournament_id: T, team_id: id(n), status: 'approved', group_label: null, seed: i + 1 })),
    matches: [
      { id: id(101), tournament_id: T, round: 1, match_no: 1, team_a_id: id(10), team_b_id: null, team_a_name: 'T10', team_b_name: 'BYE', status: 'completed', winner_team_id: id(10), result_type: null, score_summary: {}, scheduled_at: '2027-01-10T04:30:00.000Z', ground_label: 'Pitch 1', next_match_id: id(103), next_slot: 'A', voided_at: null, bracket: null, group_label: null },
      { id: id(102), tournament_id: T, round: 1, match_no: 2, team_a_id: id(11), team_b_id: id(12), team_a_name: 'T11', team_b_name: 'T12', status: 'scheduled', winner_team_id: null, score_summary: {}, scheduled_at: '2027-01-10T08:30:00.000Z', ground_label: 'Pitch 1', next_match_id: id(103), next_slot: 'B', voided_at: null, bracket: null, group_label: null },
      { id: id(103), tournament_id: T, round: 2, match_no: 3, team_a_id: id(10), team_b_id: null, team_a_name: 'T10', team_b_name: 'TBD', status: 'scheduled', winner_team_id: null, score_summary: {}, scheduled_at: '2027-01-12T04:30:00.000Z', ground_label: 'Pitch 1', next_match_id: null, next_slot: null, voided_at: null, bracket: null, group_label: null },
    ],
  });
  const snap = () => db.t('matches').map(({ updated_at: _u, ...m }) => m);
  test('control → the late team plays T10, who comes out of round 2', async () => {
    db = seed();
    const r = await fitLateTeam(T, LATE, ORG);
    expect(r.status).toBe(200);
    expect([row(id(101)).team_b_id, row(id(101)).status, row(id(103)).team_a_id]).toEqual([LATE, 'scheduled', null]);
  });
  test('the take-out of round 2 fails → 503 LATE_NOT_SAVED: the bye, round 2 and the entry as they were', async () => {
    db = seed();
    const before = snap();
    hook = (t, op, q) => (t === 'matches' && op === 'update' && q.set?.team_a_name === 'TBD' ? { message: 'write failed' } : null);
    const r = await fitLateTeam(T, LATE, ORG);
    hook = null;
    expect([r.status, r.body.code, r.body.partial ?? null]).toEqual([503, 'LATE_NOT_SAVED', null]);
    expect(snap()).toEqual(before);
    expect(db.t('tournament_entries').filter((e) => e.team_id === LATE).map((e) => e.status)).toEqual(['rejected']);
  });
  test('the line-up take-out fails → the team put back into round 2 too', async () => {
    db = seed();
    const before = snap();
    hook = (t, op) => (t === 'match_participants' && op === 'select' ? { message: 'read failed' } : null);
    const r = await fitLateTeam(T, LATE, ORG);
    hook = null;
    expect([r.status, r.body.code]).toEqual([503, 'LATE_NOT_SAVED']);
    expect(snap()).toEqual(before);
  });
  test('the line-up take-out fails and the team can’t be put back into round 2 → partial (never "nothing changed")', async () => {
    db = seed();
    hook = (t, op, q) => ((t === 'match_participants' && op === 'select') || (t === 'matches' && op === 'update' && q.set?.team_a_id === id(10) && q.set?.team_a_name === 'T10') ? { message: 'write failed' } : null);
    const r = await fitLateTeam(T, LATE, ORG);
    expect([r.status, r.body.code, r.body.partial]).toEqual([503, 'LATE_NOT_SAVED', true]);
  });
  test('…and the bye’s put-back fails too → partial', async () => {
    db = seed();
    let n = 0;
    hook = (t, op, q) => (t === 'matches' && op === 'update' && (q.set?.team_a_name === 'TBD' || (q.set?.team_b_name === 'BYE' && ++n >= 1)) ? { message: 'write failed' } : null);
    const r = await fitLateTeam(T, LATE, ORG);
    expect([r.status, r.body.code, r.body.partial]).toEqual([503, 'LATE_NOT_SAVED', true]);
  });
});

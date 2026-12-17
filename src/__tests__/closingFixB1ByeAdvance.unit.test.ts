/**
 * Closing check B1 (18 Dec 2026, Dipak's decision 2) · a bye's move into the next round is part of its draw. Every path
 * that makes byes — the draw (knockout, double elimination, a knockout with a third-place match), a Swiss's knockout, the
 * knockout seeded after the groups — checks every read and write of the bye's move on (resolveMatchWinner →
 * advanceTournamentWinner `strict`), reads the draw back (drawByeProblems), and is all or nothing: a bye that isn't moved on
 * fails the draw with a clear error (503 DRAW_NOT_SAVED / the organisers' notice), nothing is kept, and the retry draws
 * it whole. Each failure is injected in ONE step of the move on; every sport for the draw.
 */
import { fakeDb } from './helpers/fakeSupabase';

type Op = 'select' | 'insert' | 'update' | 'delete';
let hook: ((t: string, op: Op, q: { cols: string | null; set?: any }) => { message: string } | null) | null = null;
let db = fakeDb();
let sport = 'badminton';
const notices: Array<{ title: string }> = [];
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/notify', () => ({ ...jest.requireActual('../utils/notify'), notifyUser: jest.fn(), notifyUsers: jest.fn(async () => undefined), notifyUnlessBlocked: jest.fn(), matchAudienceIds: jest.fn(async () => []), matchFollowerIds: jest.fn(async () => []) }));
jest.mock('../utils/organiserNotices', () => ({ tellOrganisers: jest.fn(async (_t: string, _a: unknown, n: { title: string }) => { notices.push(n); }) }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), isTournamentOrganiser: jest.fn(async () => true), swissDeskPeople: jest.fn(async () => []), tournamentOrganiserIds: jest.fn(async () => ['org']) }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: sport })) }));
jest.mock('../utils/sportSlug', () => ({ sportSlugOf: jest.fn(async () => sport) }));
jest.mock('../utils/entryLineups', () => ({ ...jest.requireActual('../utils/entryLineups'), fillEntryLineups: jest.fn(async () => undefined) }));
jest.mock('../utils/tournamentChat', () => ({ syncTournamentChatMembers: jest.fn(async () => undefined), syncAfterSuccess: jest.fn(), canOpenTournamentChat: jest.fn(async () => false) }));
// eslint-disable-next-line import/first
import { generateFixtures, swissAfterResult, advanceTournamentWinner, drawByeProblems, DRAW_BYE_COLS, type DrawByeRow } from '../controllers/tournaments.controller';

const SPORTS = ['cricket', 'football', 'hockey', 'basketball', 'volleyball', 'badminton', 'tennis', 'table-tennis', 'pickleball', 'chess', 'carrom'];
const G = '11111111-1111-4111-8111-111111111111';
const mk = (seed: Parameters<typeof fakeDb>[0]) => fakeDb(seed, { jsonPaths: true, postgrestArrays: true, fail: (t, op, q) => hook?.(t, op, q) ?? null });
const knockout = (n: number, settings: Record<string, unknown> = {}) => mk({
  tournaments: [{ id: G, name: 'Cup', format: 'knockout', sport_id: 's', created_by: 'org', status: 'upcoming', fixtures_generated: false, is_parent: false, parent_id: null, entry_kind: 'team', settings: { v: 1, ...settings }, match_rules: null,
    start_date: '2027-01-10', end_date: '2027-01-30', daily_start_time: '09:00', daily_end_time: '21:00', match_duration_minutes: 60, buffer_minutes: 10, ground_count: 4, ground_names: null, venue: null, city_id: null,
    num_groups: 2, group_size: 4, qualifiers_per_group: 2, updated_at: new Date().toISOString() }],
  tournament_entries: Array.from({ length: n }, (_, i) => `T${i + 1}`).map((t, i) => ({ id: `e${t}`, tournament_id: G, team_id: t, seed: i + 1, status: 'approved', entered_at: '2026-10-01T00:00:00Z', group_label: null, club: null, team: { id: t, name: t } })),
  matches: [], tournament_days: [], team_members: [], tournament_organisers: [], tournament_changes: [],
});
const res = () => { const r: any = { statusCode: 200, body: null, setHeader: jest.fn(), on: jest.fn(), once: jest.fn() }; r.status = (c: number) => { r.statusCode = c; return r; }; r.json = (b: unknown) => { r.body = b; return r; }; return r; };
const draw = async () => { const r = res(); await generateFixtures({ userId: 'org', params: { id: G }, body: {}, query: {} } as any, r); return r; };
const rows = (): DrawByeRow[] => db.t('matches') as DrawByeRow[];
const byes = () => rows().filter((m) => !!m.team_a_id !== !!m.team_b_id && (m.team_a_name === 'BYE' || m.team_b_name === 'BYE'));
/** fail the n-th request that `pick` matches (1 = the first) */
const nth = (n: number, pick: (t: string, op: Op, q: { cols: string | null; set?: any }) => boolean) => {
  let k = 0;
  hook = (t, op, q) => (pick(t, op, q) && ++k === n ? { message: 'injected failure' } : null);
  return () => k;
};
const slotWrite = (t: string, op: Op, q: { set?: any }) => t === 'matches' && op === 'update' && !!q.set && !('status' in q.set) && ('team_a_id' in q.set || 'team_b_id' in q.set);
const byeSlotWrite = (t: string, op: Op, q: { set?: any }) => slotWrite(t, op, q) && (q.set.team_a_name === 'BYE' || q.set.team_b_name === 'BYE');

beforeEach(() => { hook = null; notices.length = 0; sport = 'badminton'; jest.spyOn(console, 'error').mockImplementation(() => undefined); jest.spyOn(console, 'warn').mockImplementation(() => undefined); });
afterEach(() => jest.restoreAllMocks());

const POINTS: Array<[string, (t: string, op: Op, q: { cols: string | null; set?: any }) => boolean]> = [
  ['the write putting the bye’s player in round 2', (t, op, q) => slotWrite(t, op, q)],
  ['the read of round 2’s place', (t, op, q) => t === 'matches' && op === 'select' && /^id, team_[ab]_id, status$/.test(q.cols ?? '')],
  ['the read of the bye itself', (t, op, q) => t === 'matches' && op === 'select' && (q.cols ?? '').startsWith('id, tournament_id, winner_team_id, next_match_id')],
  ['the read of the draw’s format', (t, op, q) => t === 'tournaments' && op === 'select' && q.cols === 'format, settings'],
  ['the read of round 2 for a withdrawn side', (t, op, q) => t === 'matches' && op === 'select' && q.cols === 'team_a_id, team_b_id, status'],
  ['the draw read back', (t, op, q) => t === 'matches' && op === 'select' && q.cols === DRAW_BYE_COLS],
];

describe.each(SPORTS)('%s · a knockout of 5 (3 byes)', (s) => {
  test.each(POINTS)('%s fails → 503 DRAW_NOT_SAVED, nothing kept; the retry draws it whole', async (_what, pick) => {
    sport = s; db = knockout(5);
    const reached = nth(1, pick);
    const r = await draw();
    expect(reached()).toBeGreaterThan(0); // the step was reached
    hook = null;
    expect([r.statusCode, r.body.code, r.body.partial ?? null]).toEqual([503, 'DRAW_NOT_SAVED', null]);
    expect(r.body.error).toBe('The draw wasn’t saved, so nothing changed. Try again.');
    expect(db.t('matches')).toEqual([]);
    expect(db.t('tournaments')[0]!.fixtures_generated).toBe(false);
    const again = await draw();
    expect([again.statusCode, again.body.matchesCreated]).toEqual([200, db.t('matches').length]);
    expect(byes().map((m) => m.status)).toEqual(['completed', 'completed', 'completed']);
    expect(drawByeProblems(rows())).toEqual([]);
  });
});

test('control: the whole 5-in-8 draw → 200, every bye completed and in round 2', async () => {
  db = knockout(5);
  const r = await draw();
  expect(r.statusCode).toBe(200);
  for (const b of byes()) {
    const nx = rows().find((x) => x.id === b.next_match_id)!;
    expect(b.status).toBe('completed');
    expect(b.next_slot === 'A' ? nx.team_a_id : nx.team_b_id).toBe(b.winner_team_id);
  }
});

test('a concurrent write empties a bye\u2019s place right after the move (no error anywhere) → the read back catches it: 503, nothing kept', async () => {
  db = knockout(5);
  let n = 0;
  // the read after the move (the withdrawn-side check) is where another write lands: the place is emptied again
  hook = (t, op, q) => {
    if (t === 'matches' && op === 'select' && q.cols === 'team_a_id, team_b_id, status' && ++n === 1) {
      for (const m of db.t('matches')) if (m.round === 2) Object.assign(m, { team_a_id: null, team_a_name: 'TBD', team_b_id: null, team_b_name: 'TBD' });
    }
    return null;
  };
  const r = await draw();
  hook = null;
  expect(n).toBeGreaterThan(0);
  expect([r.statusCode, r.body.code, db.t('matches').length]).toEqual([503, 'DRAW_NOT_SAVED', 0]);
});

describe('a double elimination of 5 (3 byes: each bye’s BYE goes to the back draw)', () => {
  test('control → 200, settled', async () => {
    db = knockout(5, { doubleElim: true });
    const r = await draw();
    expect(r.statusCode).toBe(200);
    expect(drawByeProblems(rows())).toEqual([]);
    expect(rows().filter((m) => m.bracket === 'back' && (m.team_a_name === 'BYE' || m.team_b_name === 'BYE')).length).toBeGreaterThan(0);
  });
  test.each([1, 2, 3])('the back draw’s BYE write #%d fails → 503, nothing kept; the retry draws it whole', async (n) => {
    db = knockout(5, { doubleElim: true });
    const reached = nth(n, byeSlotWrite);
    const r = await draw();
    expect(reached()).toBeGreaterThanOrEqual(n);
    hook = null;
    expect([r.statusCode, r.body.code]).toEqual([503, 'DRAW_NOT_SAVED']);
    expect(db.t('matches')).toEqual([]);
    const again = await draw();
    expect(again.statusCode).toBe(200);
    expect(drawByeProblems(rows())).toEqual([]);
  });
  test('the read of a back-draw match fails → 503, nothing kept', async () => {
    db = knockout(5, { doubleElim: true });
    const reached = nth(1, (t, op, q) => t === 'matches' && op === 'select' && q.cols === 'id, tournament_id, status, team_a_id, team_b_id, team_a_name, team_b_name, next_match_id, next_slot');
    const r = await draw();
    expect(reached()).toBe(1);
    expect([r.statusCode, r.body.code, db.t('matches').length]).toEqual([503, 'DRAW_NOT_SAVED', 0]);
  });
  test('a match of two BYEs not cancelled → 503, nothing kept', async () => {
    db = knockout(5, { doubleElim: true });
    const reached = nth(1, (t, op, q) => t === 'matches' && op === 'update' && q.set?.status === 'cancelled');
    const r = await draw();
    expect(reached()).toBe(1);
    expect([r.statusCode, r.body.code, db.t('matches').length]).toEqual([503, 'DRAW_NOT_SAVED', 0]);
  });
});

describe('a knockout of 3 with a third-place match (a semi-final bye: its BYE goes to the third-place match)', () => {
  test('control → 200: the third-place match reads BYE on that side', async () => {
    db = knockout(3, { thirdPlace: true });
    const r = await draw();
    expect(r.statusCode).toBe(200);
    const third = rows().find((m) => m.third_place)!;
    expect([third.team_a_name, third.team_b_name]).toContain('BYE');
    expect(drawByeProblems(rows())).toEqual([]);
  });
  test('the third-place BYE write fails → 503, nothing kept; the retry draws it whole', async () => {
    db = knockout(3, { thirdPlace: true });
    const reached = nth(1, byeSlotWrite);
    const r = await draw();
    expect(reached()).toBe(1);
    hook = null;
    expect([r.statusCode, r.body.code, db.t('matches').length]).toEqual([503, 'DRAW_NOT_SAVED', 0]);
    expect((await draw()).statusCode).toBe(200);
    expect(drawByeProblems(rows())).toEqual([]);
  });
});

describe('the draw read back catches a bye left behind by any step (drawByeProblems, pure)', () => {
  const r = (id: string, over: Partial<DrawByeRow>): DrawByeRow => ({ id, status: 'scheduled', round: 1, match_no: 0, group_label: null, bracket: null, third_place: false, voided_at: null,
    team_a_id: null, team_b_id: null, team_a_name: 'TBD', team_b_name: 'TBD', winner_team_id: null, next_match_id: null, next_slot: null, loser_next_match_id: null, loser_next_slot: null, ...over });
  const f = r('f', { round: 2 });
  test('a bye still waiting', () => expect(drawByeProblems([r('b', { team_a_id: 'x', team_a_name: 'X', team_b_name: 'BYE', next_match_id: 'f', next_slot: 'A' }), f]).map((p) => p.kind)).toEqual(['waiting']));
  test('a bye done, its player not in round 2', () => expect(drawByeProblems([r('b', { status: 'completed', winner_team_id: 'x', team_a_id: 'x', team_a_name: 'X', team_b_name: 'BYE', next_match_id: 'f', next_slot: 'A' }), f]).map((p) => p.kind)).toEqual(['not_moved_on']));
  test('…in round 2 → none', () => expect(drawByeProblems([r('b', { status: 'completed', winner_team_id: 'x', team_a_id: 'x', team_a_name: 'X', team_b_name: 'BYE', next_match_id: 'f', next_slot: 'A' }), { ...f, team_a_id: 'x', team_a_name: 'X' }])).toEqual([]));
  test('a double elimination bye whose BYE never reached the back draw', () => expect(drawByeProblems([
    r('b', { status: 'completed', winner_team_id: 'x', team_a_id: 'x', team_a_name: 'X', team_b_name: 'BYE', next_match_id: 'f', next_slot: 'A', loser_next_match_id: 'l', loser_next_slot: 'B' }),
    { ...f, team_a_id: 'x', team_a_name: 'X' }, r('l', { bracket: 'back' }),
  ]).map((p) => p.kind)).toEqual(['loser_bye']));
  test('two BYEs still scheduled; two BYEs cancelled whose BYE never moved on', () => {
    expect(drawByeProblems([r('d', { bracket: 'back', team_a_name: 'BYE', team_b_name: 'BYE' })]).map((p) => p.kind)).toEqual(['double_bye']);
    expect(drawByeProblems([r('d', { bracket: 'back', status: 'cancelled', team_a_name: 'BYE', team_b_name: 'BYE', next_match_id: 'n', next_slot: 'A' }), r('n', { bracket: 'back', round: 2 })]).map((p) => p.kind)).toEqual(['double_bye_not_moved_on']);
  });
  test('a group game, a voided row, a bye taken by a late team → not a draw’s bye', () => {
    expect(drawByeProblems([r('g', { group_label: 'A', team_a_id: 'x', team_a_name: 'X', team_b_name: 'BYE' }), r('v', { voided_at: 'now', team_a_id: 'x', team_a_name: 'X', team_b_name: 'BYE' }), r('l', { team_a_id: 'x', team_b_id: 'y', team_a_name: 'X', team_b_name: 'Y' })])).toEqual([]);
  });
});

// ── a Swiss's knockout ─────────────────────────────────────────────────────────────────────────────────────────────
const T = '33333333-3333-4333-8333-333333333333';
const ORG = '44444444-4444-4444-8444-444444444444';
const pl = (i: number) => `00000000-0000-4000-8000-0000000001${String(i).padStart(2, '0')}`;
const swiss = (settings: Record<string, unknown> = {}) => {
  db = mk({
    tournaments: [{ id: T, name: 'Pune Rapid', sport_id: 's', format: 'swiss', created_by: ORG, status: 'live', fixtures_generated: true, entry_kind: 'singles', parent_id: null, is_parent: false,
      start_date: '2026-12-20', end_date: '2026-12-21', daily_start_time: '10:00', daily_end_time: '20:00', match_duration_minutes: 60, buffer_minutes: 10, ground_count: 3, ground_names: ['Board 1', 'Board 2', 'Board 3'],
      venue: 'Hall', city_id: null, match_rules: null, tiebreaker_rules: ['buchholz'],
      settings: { v: 1, rev: 'r0', ...settings, swiss: { rounds: 1, check: false, paired: 1, knockout: 3, tpn: [1, 2, 3, 4, 5, 6].map(pl) } }, updated_at: '2026-12-16T00:00:00Z' }],
    tournament_entries: [1, 2, 3, 4, 5, 6].map((i) => ({ id: `e${i}`, tournament_id: T, team_id: pl(i), status: 'approved', seed: i, entered_at: `2026-12-0${i}T00:00:00Z`, club: null, team: { id: pl(i), name: `Player ${i}` } })),
    matches: [[1, 4], [5, 2], [3, 6]].map(([a, b], i) => ({ id: `m${i}`, tournament_id: T, team_a_id: pl(a!), team_b_id: pl(b!), team_a_name: `Player ${a}`, team_b_name: `Player ${b}`, winner_team_id: pl(a!), status: 'completed', score_summary: {}, scheduled_at: '2026-12-20T04:30:00Z', round: 1, match_no: i, bracket: null, voided_at: null })),
    sports: [{ id: 's', slug: 'chess' }], swiss_bye_requests: [], teams: [1, 2, 3, 4, 5, 6].map((i) => ({ id: pl(i), name: `Player ${i}` })), team_members: [], tournament_organisers: [],
  });
};
const sw = () => db.t('tournaments')[0]!.settings.swiss;
const ko = () => (db.t('matches') as DrawByeRow[]).filter((m) => m.bracket === 'ko');

describe('a Swiss’s knockout (top 3: a semi-final, a bye, the final)', () => {
  test('control → drawn, its bye’s player in the final', async () => {
    sport = 'chess'; swiss();
    await swissAfterResult(T);
    expect([sw().koDrawn, ko().length]).toEqual([true, 3]);
    expect(drawByeProblems(ko())).toEqual([]);
  });
  test.each(POINTS)('%s fails → the whole knockout taken back, "drawn" cleared, the organisers told; the next try draws it whole', async (_w, pick) => {
    sport = 'chess'; swiss();
    const reached = nth(1, pick);
    await swissAfterResult(T).catch(() => undefined);
    expect(reached()).toBeGreaterThan(0);
    hook = null;
    expect([!!sw().koDrawn, ko().length]).toEqual([false, 0]);
    expect(notices.map((n) => n.title)).toEqual(['The knockout wasn’t drawn']);
    await swissAfterResult(T);
    expect([sw().koDrawn, ko().length]).toEqual([true, 3]);
    expect(drawByeProblems(ko())).toEqual([]);
  });
});

// ── the knockout seeded after the groups ───────────────────────────────────────────────────────────────────────────
const groups3 = () => {
  // three groups of two, the winner of each through: 3 in a bracket of 4 → the top seed has a bye
  const gm = (id: string, label: string, a: string, b: string) => ({ id, tournament_id: G, round: 0, match_no: 0, group_label: label, team_a_id: a, team_b_id: b, team_a_name: a, team_b_name: b, winner_team_id: a, status: 'completed', voided_at: null, score_summary: { A: { score: 2 }, B: { score: 0 } }, bracket: null, next_match_id: null, next_slot: null });
  const k = (id: string, no: number, a: string, b: string, next: string | null, slot: string | null, round = 1) => ({ id, tournament_id: G, round, match_no: no, group_label: null, bracket: null, team_a_id: null, team_b_id: null, team_a_name: a, team_b_name: b, status: 'scheduled', voided_at: null, winner_team_id: null, next_match_id: next, next_slot: slot, score_summary: {} });
  db = mk({
    tournaments: [{ id: G, name: 'Groups', format: 'groups_knockout', sport_id: 's', created_by: 'org', status: 'live', fixtures_generated: true, settings: { v: 1 }, tiebreaker_rules: [], num_groups: 3, group_size: 2, qualifiers_per_group: 1 }],
    tournament_entries: [['A', 'a1'], ['A', 'a2'], ['B', 'b1'], ['B', 'b2'], ['C', 'c1'], ['C', 'c2']].map(([l, t]) => ({ id: `e${t}`, tournament_id: G, team_id: t, group_label: l, club: null, status: 'approved', team: { id: t, name: t } })),
    matches: [gm('ga', 'A', 'a1', 'a2'), gm('gb', 'B', 'b1', 'b2'), gm('gc', 'C', 'c1', 'c2'),
      k('k0', 0, 'Winner A', 'BYE', 'f', 'A'), k('k1', 1, 'Winner B', 'Winner C', 'f', 'B'), k('f', 0, 'TBD', 'TBD', null, null, 2)],
    team_members: [], tournament_organisers: [], tournament_changes: [],
  });
};
const koRows = () => (db.t('matches') as DrawByeRow[]).filter((m) => !m.group_label).map((m) => [m.id, m.status, m.team_a_id, m.team_b_id, m.team_a_name, m.team_b_name, m.winner_team_id]);

describe('the knockout seeded after the groups (one first-round bye)', () => {
  test('control → seeded, the bye’s player in the final', async () => {
    groups3();
    await advanceTournamentWinner('gc');
    expect(drawByeProblems(db.t('matches') as DrawByeRow[])).toEqual([]);
    expect(db.t('matches').find((m) => m.id === 'f')!.team_a_id).toEqual(expect.any(String));
  });
  test.each(POINTS.filter(([w]) => !w.includes('format')))('%s fails → the whole knockout put back as it was (no slot, no bye decided), the organisers told; the next result seeds it whole', async (_w, pick) => {
    groups3();
    const before = koRows();
    const first = _w.includes('bye itself') ? 2 : 1; // the 1st such read is of the group game that was just decided
    const reached = nth(first, pick);
    await advanceTournamentWinner('gc').catch(() => undefined);
    expect(reached()).toBeGreaterThanOrEqual(first);
    hook = null;
    expect(koRows()).toEqual(before);
    expect(notices.map((n) => n.title)).toEqual(['The knockout wasn’t drawn']);
    await advanceTournamentWinner('gc');
    expect(drawByeProblems(db.t('matches') as DrawByeRow[])).toEqual([]);
    expect(db.t('matches').find((m) => m.id === 'f')!.team_a_id).toEqual(expect.any(String));
  });
  test('a first-round place not saved → all put back (the places written so far too)', async () => {
    groups3();
    const before = koRows();
    nth(2, (t, op, q) => t === 'matches' && op === 'update' && !!q.set && 'team_a_id' in q.set && 'team_b_id' in q.set);
    await expect(advanceTournamentWinner('gc')).rejects.toThrow('The knockout wasn’t seeded');
    hook = null;
    expect(koRows()).toEqual(before);
  });
});

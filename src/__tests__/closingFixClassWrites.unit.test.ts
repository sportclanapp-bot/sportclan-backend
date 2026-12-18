/**
 * Closing check B1, swept by class (18 Dec 2026) · a follow-on write after a claim / a match made, whose failure was not
 * checked, outside the draws: the fresh copy of a voided fixture (its feeders, its tournament live again, the claim freed),
 * restoring a replaced fixture, the decider's line-up, a withdrawn team's take-over put back, a tournament of events
 * taken back. Each: the write that fails → nothing left half-done, said plainly; its put-back failing too → said so
 * (`partial: true`), never "nothing changed". Harness from boardAudit2AWrites.
 */
import { fakeDb } from './helpers/fakeSupabase';

type Op = 'select' | 'insert' | 'update' | 'delete';
type Q = { cols: string | null; ins: string[]; set?: any };
let hook: ((t: string, op: Op, q: Q) => { message: string; code?: string } | null) | null = null;
let db = fakeDb();
const mkDb = (seed: Parameters<typeof fakeDb>[0]) => { hook = null; return fakeDb(seed, { jsonPaths: true, fail: (t, op, q) => hook?.(t, op, q) ?? null }); };
const failWhen = (pick: (t: string, op: Op, q: Q) => boolean) => { hook = (t, op, q) => (pick(t, op, q) ? { message: 'write failed', code: '57014' } : null); };
let mockSportCheck: (n: number) => Promise<string | null> = async () => null;
let mockSportChecks = 0;
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/notify', () => ({ ...jest.requireActual('../utils/notify'), notifyUser: jest.fn(), notifyUsers: jest.fn(async () => undefined), notifyUnlessBlocked: jest.fn(), matchAudienceIds: jest.fn(async () => []), matchFollowerIds: jest.fn(async () => []) }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), isTournamentOrganiser: jest.fn(async () => true) }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: 'badminton' })) }));
jest.mock('../utils/sports', () => ({ ...jest.requireActual('../utils/sports'), validateSportForCreate: jest.fn(async () => mockSportCheck(++mockSportChecks)) }));
jest.mock('../utils/blocks', () => ({ ...jest.requireActual('../utils/blocks'), isBlockedBetween: jest.fn(async () => false), blockedUserIds: jest.fn(async () => new Set()), targetUserHidden: jest.fn(async () => false) }));
jest.mock('../utils/entryLineups', () => ({ ...jest.requireActual('../utils/entryLineups'), fillEntryLineups: jest.fn(async () => undefined) }));
jest.mock('../utils/tournamentChat', () => ({ syncTournamentChatMembers: jest.fn(async () => undefined), syncAfterSuccess: jest.fn(), canOpenTournamentChat: jest.fn(async () => false) }));
// eslint-disable-next-line import/first
import { replaceWithdrawnTeam, createTournament } from '../controllers/tournaments.controller';
// eslint-disable-next-line import/first
import { replaceVoidedMatch, undoReplacement } from '../controllers/matchReplace.controller';
// eslint-disable-next-line import/first
import { createDecider } from '../controllers/decider.controller';

const res = () => { const r: any = { statusCode: 200, body: null, setHeader: jest.fn(), on: jest.fn(), once: jest.fn() }; r.status = (c: number) => { r.statusCode = c; return r; }; r.json = (b: unknown) => { r.body = b; return r; }; return r; };
// integration/next (board + p5-sec2 SEC-W-8): a replacement team the organiser doesn't run is replaced when its captain accepts —
// the take-over below is that accepted replay (req.internal.acceptedInvite; no request body can set it)
const run = async (fn: any, userId: string, params: object, body: object = {}) => { const r = res(); await fn({ userId, params, body, query: {}, headers: {}, header: () => undefined, ...(fn === replaceWithdrawnTeam ? { internal: { acceptedInvite: true } } : {}) } as any, r); return r; };
const uid = (n: number) => `00000000-0000-4000-8000-${String(900 + n).padStart(12, '0')}`;
beforeEach(() => { hook = null; mockSportCheck = async () => null; mockSportChecks = 0; jest.spyOn(console, 'error').mockImplementation(() => undefined); });
afterEach(() => jest.restoreAllMocks());

/* ---- the fresh copy of a voided fixture (Replace / a question's Replay) ---- */
const [VM, R1, R2, FIN] = [uid(1), uid(2), uid(3), uid(4)];
const voided = () => mkDb({
  tournaments: [{ id: 't1', created_by: 'org', format: 'knockout', status: 'completed', settings: null }],
  matches: [
    { id: VM, sport_id: 's', tournament_id: 't1', status: 'completed', voided_at: '2026-12-01T00:00:00Z', replaced_by: null, round: 1, match_no: 0, team_a_id: 'A', team_b_id: 'B', team_a_name: 'A', team_b_name: 'B', winner_team_id: 'A', next_match_id: FIN, next_slot: 'A', loser_next_match_id: null, score_summary: {} },
    // two earlier matches fed the voided one (a later round's fixture): they must feed whichever copy stands
    { id: R1, sport_id: 's', tournament_id: 't1', status: 'completed', voided_at: null, replaced_by: null, round: 0, match_no: 0, team_a_id: 'A', team_b_id: 'C', winner_team_id: 'A', next_match_id: VM, next_slot: 'A', loser_next_match_id: null, score_summary: {} },
    { id: R2, sport_id: 's', tournament_id: 't1', status: 'completed', voided_at: null, replaced_by: null, round: 0, match_no: 1, team_a_id: 'B', team_b_id: 'D', winner_team_id: 'B', next_match_id: VM, next_slot: 'B', loser_next_match_id: VM, score_summary: {} },
    { id: FIN, sport_id: 's', tournament_id: 't1', status: 'scheduled', voided_at: null, replaced_by: null, round: 2, match_no: 0, team_a_id: null, team_b_id: null, winner_team_id: null, next_match_id: null, loser_next_match_id: null, score_summary: {} },
  ],
  match_participants: [{ id: 'p1', match_id: VM, user_id: 'ua', team_side: 'A', role: 'player' }, { id: 'p2', match_id: VM, user_id: 'ub', team_side: 'B', role: 'player' }],
});
const ids = () => db.t('matches').map((m) => m.id);
const feeders = () => db.t('matches').filter((m) => m.id === R1 || m.id === R2).map((m) => [m.next_match_id, m.loser_next_match_id]);
const feedersUpdate = (t: string, op: Op, q: Q) => t === 'matches' && op === 'update' && !!q.set && ('next_match_id' in q.set || 'loser_next_match_id' in q.set);

describe('the fresh copy of a voided fixture', () => {
  test('control → made: the feeders point at the copy, the tournament live again', async () => {
    db = voided();
    const r = await run(replaceVoidedMatch, 'org', { id: VM });
    expect(r.statusCode).toBe(200);
    const copy = r.body.match.id;
    expect(feeders()).toEqual([[copy, null], [copy, copy]]);
    expect(db.t('tournaments')[0]!.status).toBe('live');
  });
  test.each([
    ['the feeders’ next-match write', (t: string, op: Op, q: Q) => feedersUpdate(t, op, q) && 'next_match_id' in q.set],
    ['the feeders’ loser-next-match write', (t: string, op: Op, q: Q) => feedersUpdate(t, op, q) && 'loser_next_match_id' in q.set],
    ['the tournament made live again', (t: string, op: Op, q: Q) => t === 'tournaments' && op === 'update' && q.set?.status === 'live'],
  ])('%s fails → 503 REPLACE_NOT_SAVED: the copy and its line-up out, the feeders on the original, the claim freed; a retry makes it whole', async (_w, pick) => {
    db = voided();
    let once = false;
    failWhen((t, op, q) => !once && pick(t, op, q) && (once = true));
    const r = await run(replaceVoidedMatch, 'org', { id: VM });
    hook = null;
    expect([r.statusCode, r.body.code, r.body.partial ?? null]).toEqual([503, 'REPLACE_NOT_SAVED', null]);
    expect(ids()).toEqual([VM, R1, R2, FIN]);
    expect(feeders()).toEqual([[VM, null], [VM, VM]]);
    expect(db.t('matches')[0]!.replaced_by).toBeNull();
    expect(db.t('match_participants').map((p) => p.id)).toEqual(['p1', 'p2']);
    const again = await run(replaceVoidedMatch, 'org', { id: VM });
    expect(again.statusCode).toBe(200);
    expect(feeders()).toEqual([[again.body.match.id, null], [again.body.match.id, again.body.match.id]]);
  });
  test('the line-up copy fails and the claim can’t be freed → partial, "Restore the match, then void it again" (never "try again")', async () => {
    db = voided();
    failWhen((t, op, q) => (t === 'match_participants' && op === 'insert') || (t === 'matches' && op === 'update' && q.set && 'replaced_by' in q.set && q.set.replaced_by === null));
    const r = await run(replaceVoidedMatch, 'org', { id: VM });
    expect([r.statusCode, r.body.code, r.body.partial]).toEqual([503, 'REPLACE_NOT_SAVED', true]);
    expect(r.body.error).toContain('Restore the match, then void it again');
  });
  test('the copy’s insert fails and the claim can’t be freed → partial (never a 500 "try again" that finds "already replaced")', async () => {
    db = voided();
    failWhen((t, op, q) => (t === 'matches' && op === 'insert') || (t === 'matches' && op === 'update' && q.set && 'replaced_by' in q.set && q.set.replaced_by === null));
    const r = await run(replaceVoidedMatch, 'org', { id: VM });
    expect([r.statusCode, r.body.code, r.body.partial]).toEqual([503, 'REPLACE_NOT_SAVED', true]);
  });
});

describe('restoring a replaced fixture (undoReplacement)', () => {
  const replaced = async () => { db = voided(); const r = await run(replaceVoidedMatch, 'org', { id: VM }); return r.body.match.id as string; };
  const orig = () => db.t('matches').find((m) => m.id === VM)!;
  test('control → the copy cancelled, the feeders back on the original, the original freed', async () => {
    const copy = await replaced();
    expect(await undoReplacement({ ...orig() })).toBeNull();
    expect([orig().replaced_by, db.t('matches').find((m) => m.id === copy)!.status]).toEqual([null, 'cancelled']);
    expect(feeders()).toEqual([[VM, null], [VM, VM]]);
  });
  test.each([
    ['the original freed', (t: string, op: Op, q: Q) => t === 'matches' && op === 'update' && q.set && 'replaced_by' in q.set && q.set.replaced_by === null && !('status' in q.set)],
    ['the feeders moved back', (t: string, op: Op, q: Q) => feedersUpdate(t, op, q)],
  ])('%s fails → 503 RESTORE_NOT_SAVED, the copy put back as it was (scheduled, the feeders on it)', async (_w, pick) => {
    const copy = await replaced();
    let once = false;
    failWhen((t, op, q) => !once && pick(t, op, q) && (once = true));
    const out = await undoReplacement({ ...orig() });
    hook = null;
    expect([out?.status, out?.body.code, out?.body.partial ?? null]).toEqual([503, 'RESTORE_NOT_SAVED', null]);
    const c = db.t('matches').find((m) => m.id === copy)!;
    expect([c.status, c.replaced_by, orig().replaced_by]).toEqual(['scheduled', null, copy]);
    expect(feeders()).toEqual([[copy, null], [copy, copy]]);
  });
  test('…and the put-back fails too → partial', async () => {
    await replaced();
    failWhen((t, op, q) => feedersUpdate(t, op, q) || (t === 'matches' && op === 'update' && q.set?.status === 'scheduled'));
    const out = await undoReplacement({ ...orig() });
    expect([out?.status, out?.body.partial]).toEqual([503, true]);
  });
});

/* ---- a decider's line-up ---- */
const [DT, DA, DB] = [uid(40), uid(41), uid(42)];
test('the decider’s line-up isn’t saved → the match taken out, 500 "try again"; a retry makes one with its line-up', async () => {
  db = mkDb({
    tournaments: [{ id: DT, name: 'RR', status: 'live', format: 'round_robin', sport_id: 's', settings: null, champion_team_id: null, match_rules: null, entry_kind: 'singles' }],
    tournament_entries: [DA, DB].map((t) => ({ id: `e${t}`, tournament_id: DT, team_id: t, status: 'approved', group_label: null })),
    teams: [DA, DB].map((id) => ({ id, name: id })), team_members: [{ id: 'tm1', team_id: DA, user_id: 'ua' }, { id: 'tm2', team_id: DB, user_id: 'ub' }], matches: [], match_participants: [],
  });
  failWhen((t, op) => t === 'match_participants' && op === 'insert');
  const r = await run(createDecider, 'org', { id: DT }, { team_ids: [DA, DB] });
  hook = null;
  expect(r.statusCode).toBe(500);
  expect(db.t('matches')).toHaveLength(0);
  expect(db.t('tournaments')[0]!.settings?.deciders ?? []).toEqual([]);
  const again = await run(createDecider, 'org', { id: DT }, { team_ids: [DA, DB] });
  expect(again.statusCode).toBe(201);
  expect(db.t('match_participants').map((p) => [p.match_id, p.user_id])).toEqual([[again.body.match_id, 'ua'], [again.body.match_id, 'ub']]);
});

/* ---- a withdrawn team's take-over put back ---- */
const [TID, W, X, Y, R] = [uid(51), uid(52), uid(53), uid(54), uid(55)];
const fx = (id: string, a: string, b: string) => ({ id, tournament_id: TID, team_a_id: a, team_b_id: b, team_a_name: `n-${a}`, team_b_name: `n-${b}`, status: 'abandoned', winner_team_id: a === W ? b : a, score_summary: { walkover: true, withdrawal: true }, result_type: 'walkover', round: 1, group_label: null, voided_at: null });
test('a take-over that fails and whose put-back fails too → 503 REPLACE_NOT_SAVED, partial (never "nothing changed")', async () => {
  db = mkDb({
    tournaments: [{ id: TID, name: 'League', format: 'league', sport_id: 's', created_by: 'org', status: 'live', settings: null, entry_kind: 'team', max_teams: 8, fixtures_generated: true, parent_id: null }],
    teams: [W, X, Y, R].map((id) => ({ id, name: `n-${id}`, sport_id: 's', kind: 'club', deleted_at: null })),
    tournament_entries: [W, X, Y].map((t, i) => ({ id: `e${i}`, tournament_id: TID, team_id: t, status: t === W ? 'withdrawn' : 'approved', seed: i + 1, group_label: null, team: { name: `n-${t}` } })),
    matches: [fx('m1', W, X), fx('m2', Y, W)], team_members: [], tournament_changes: [],
  });
  let n = 0;
  failWhen((t, op) => t === 'matches' && op === 'update' && ++n >= 2); // the 2nd fixture's move, and the 1st's put-back
  const r = await run(replaceWithdrawnTeam, 'org', { id: TID, entryId: 'e0' }, { team_id: R });
  expect([r.statusCode, r.body.code, r.body.partial]).toEqual([503, 'REPLACE_NOT_SAVED', true]);
});

/* ---- a tournament of events: the parent taken back ---- */
const EVENTS = [{ label: 'MS', entry_kind: 'singles', format: 'knockout', max_teams: 8 }, { label: 'WS', entry_kind: 'singles', format: 'knockout', max_teams: 8 }];
test('an event refused after the parent is in, and the parent can’t be taken back → 503 EVENTS_NOT_SAVED, partial, says what to do', async () => {
  db = mkDb({ tournaments: [], chats: [], chat_participants: [] });
  mockSportCheck = async (n) => (n === 4 ? 'This sport is not available' : null);
  failWhen((t, op) => t === 'tournaments' && op === 'delete');
  const r = await run(createTournament, uid(60), {}, { sport_id: 's', name: 'Open Meet', venue: 'Hall', start_date: '2027-01-01', end_date: '2027-01-02', events: EVENTS, idempotency_key: uid(61) });
  expect([r.statusCode, r.body.code, r.body.partial]).toEqual([503, 'EVENTS_NOT_SAVED', true]);
  expect(r.body.error).toBe('The tournament wasn’t fully made and couldn’t be taken back just now. If it shows with no events, delete it, then make it again.');
});

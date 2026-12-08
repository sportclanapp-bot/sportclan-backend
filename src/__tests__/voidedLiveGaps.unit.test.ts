/**
 * Voided-live gaps (Dipak, 8 Dec 2026, item a): a voided match is never treated as live.
 *  1. A completion that read the match just before a void landed: finalize_match (185) applies nothing and the
 *     server answers 409 MATCH_VOIDED — no rating, record or result notice.
 *  2. A void whose match was completed between its read and its claim voids nothing (409 MATCH_CHANGED): its
 *     record walk-back read none of the completion's records.
 *  3. A live push (a goal, a wicket, the start) taken just before the void is not sent after it.
 *  4. The match page's scorer signal for viewers says nothing ('unknown') for a voided match.
 */
import fs from 'fs';
import path from 'path';
import { fakeDb } from './helpers/fakeSupabase';

let db = fakeDb({});
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
const mockNotify = jest.fn(async (..._a: unknown[]) => undefined);
jest.mock('../utils/notify', () => ({
  ...jest.requireActual('../utils/notify'),
  notifyUser: jest.fn(async () => undefined), notifyUnlessBlocked: jest.fn(async () => undefined),
  notifyUsers: (...a: unknown[]) => mockNotify(...a),
  matchAudienceIds: jest.fn(async () => ['p1', 'p2']), matchFollowerIds: jest.fn(async () => []),
}));
jest.mock('../utils/scoringLease', () => ({ ...jest.requireActual('../utils/scoringLease'), checkLease: jest.fn(async () => ({ ok: true })) }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: 'football', is_active: true })) }));
jest.mock('../utils/sports', () => ({ ...jest.requireActual('../utils/sports'), isSportInactive: jest.fn(async () => false) }));

// eslint-disable-next-line import/first
import { completeMatch, voidMatch } from '../controllers/matches.controller';
// eslint-disable-next-line import/first
import { fanoutMatchStart } from '../controllers/scoring.controller';
// eslint-disable-next-line import/first
import { getMatchLiveStatus } from '../utils/liveStatus';

const res = () => { const r: any = { statusCode: 200, body: null }; r.status = (c: number) => { r.statusCode = c; return r; }; r.json = (b: unknown) => { r.body = b; return r; }; return r; };
const M = '22222222-2222-4222-8222-222222222222';
const TA = '22222222-2222-4222-8222-0000000000a1';
const TB = '22222222-2222-4222-8222-0000000000b1';
const base = (over: Record<string, unknown> = {}) => fakeDb({
  sports: [{ id: 's', slug: 'football' }],
  matches: [{ id: M, sport_id: 's', tournament_id: null, created_by: 'org', umpire_id: null, scorer_id: null, status: 'live', is_ranked: true, voided_at: null,
    team_a_id: TA, team_b_id: TB, team_a_name: 'Lions', team_b_name: 'Tigers', score_summary: { A: { score: 2 }, B: { score: 1 } }, scheduled_at: new Date().toISOString(), completed_at: null, ...over }],
  teams: [{ id: TA, name: 'Lions' }, { id: TB, name: 'Tigers' }],
  match_participants: [{ match_id: M, user_id: 'p1', team_side: 'A' }, { match_id: M, user_id: 'p2', team_side: 'B' }],
  match_followers: [{ match_id: M, user_id: 'f1' }],
  notifications: [],
  rating_history: [],
  user_sport_profiles: [
    { user_id: 'p1', sport_id: 's', rating: 1200, matches_played: 0, wins: 0, losses: 0, draws: 0 },
    { user_id: 'p2', sport_id: 's', rating: 1200, matches_played: 0, wins: 0, losses: 0, draws: 0 },
  ],
  users: [{ id: 'org', name: 'Org' }],
});
const matchRow = () => db.t('matches').find((m: any) => m.id === M)!;
const resultNotices = () => mockNotify.mock.calls.filter((c) => (c[1] as { type?: string })?.type === 'match_result');
beforeEach(() => { mockNotify.mockClear(); db = base(); });

test('1 · voided while the completion was on its way: 409 MATCH_VOIDED, nothing applied, no result notice', async () => {
  db = base({ is_ranked: false }); // a friendly: no line-up needed to record it
  // The completion's own read sees a live, not-voided match; the void lands before finalize_match takes the row lock.
  (db.client as any).rpc = async (fn: string) => {
    if (fn !== 'finalize_match') return { data: null, error: null };
    matchRow().voided_at = new Date().toISOString();
    return { data: { applied: false, voided: true, match: { ...matchRow() } }, error: null };
  };
  const r = res();
  await completeMatch({ userId: 'org', params: { id: M }, body: { winner_team_id: TA } } as any, r);
  expect([r.statusCode, r.body?.code]).toEqual([409, 'MATCH_VOIDED']);
  expect(matchRow().status).toBe('live');
  expect(resultNotices()).toHaveLength(0);
});

test('1b · migration 185: finalize_match reads voided_at under its row lock and applies nothing for a voided match', () => {
  const sql = fs.readFileSync(path.join(__dirname, '..', '..', 'supabase', 'migrations', '185_finalize_match_refuses_voided.sql'), 'utf8');
  expect(sql).toMatch(/SELECT status, voided_at INTO v_status, v_voided FROM matches WHERE id = p_match_id FOR UPDATE;/);
  expect(sql).toMatch(/IF v_voided IS NOT NULL THEN\s+SELECT \* INTO v_match FROM matches WHERE id = p_match_id;\s+RETURN jsonb_build_object\('applied', false, 'voided', true/);
  // the check comes before anything is written
  expect(sql.indexOf('IF v_voided IS NOT NULL')).toBeLessThan(sql.indexOf('INSERT INTO rating_history'));
  expect(sql.indexOf('IF v_voided IS NOT NULL')).toBeLessThan(sql.indexOf("SET status = 'completed'"));
});

test('2 · a void whose live match was completed in between voids nothing (409 MATCH_CHANGED)', async () => {
  // The void reads the match live; its result lands (status completed, the records written) before the claim.
  const from = db.client.from.bind(db.client);
  (db.client as any).from = (t: string) => {
    const q: any = from(t);
    if (t === 'matches') {
      const upd = q.update.bind(q);
      q.update = (p: Record<string, unknown>) => {
        if (p.voided_at && matchRow().status === 'live') {
          Object.assign(matchRow(), { status: 'completed', winner_team_id: TA, completed_at: new Date().toISOString() });
          db.t('rating_history').push({ match_id: M, user_id: 'p1', delta: 16 }, { match_id: M, user_id: 'p2', delta: -16 });
        }
        return upd(p);
      };
    }
    return q;
  };
  const r = res();
  await voidMatch({ userId: 'org', params: { id: M }, body: { reason: 'Scored in error' } } as any, r);
  expect([r.statusCode, r.body?.code]).toEqual([409, 'MATCH_CHANGED']);
  expect([matchRow().voided_at, matchRow().status]).toEqual([null, 'completed']);
});

test('2b · a plain void of a live match still works', async () => {
  const r = res();
  await voidMatch({ userId: 'org', params: { id: M }, body: { reason: 'Scored in error' } } as any, r);
  expect(r.statusCode).toBe(200);
  expect(matchRow().voided_at).not.toBeNull();
});

test('3 · a voided match sends no live push (the start here; goals / wickets / quarters share the same fan-out)', async () => {
  matchRow().voided_at = new Date().toISOString();
  await fanoutMatchStart(M, 'org');
  expect(mockNotify).not.toHaveBeenCalled();
  // not voided → the same call sends it (the check can fail)
  matchRow().voided_at = null;
  await fanoutMatchStart(M, 'org');
  expect(mockNotify).toHaveBeenCalledTimes(1);
  expect(mockNotify.mock.calls[0]![1]).toEqual(expect.objectContaining({ type: 'match_start' }));
});

test('4 · the viewers’ scorer signal for a voided live match is unknown (not quiet / may be offline / scoring)', async () => {
  db = base({ created_by: 'org' });
  db.t('match_events').push({ match_id: M, created_at: new Date().toISOString() });
  const live = await getMatchLiveStatus({ id: M, status: 'live', created_by: 'org', voided_at: null } as any);
  expect(live.scorer_signal).toBe('scoring');
  const voided = await getMatchLiveStatus({ id: M, status: 'live', created_by: 'org', voided_at: new Date().toISOString() } as any);
  expect(voided.scorer_signal).toBe('unknown');
});

test('4b · the match page passes the match’s voided_at to the scorer signal', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'controllers', 'matches.controller.ts'), 'utf8');
  expect(src).toMatch(/const \{ data: match, error \} = await supabase\.from\('matches'\)\.select\('\*'\)\.eq\('id', id\)\.maybeSingle\(\);[\s\S]{0,6000}getMatchLiveStatus\(match as /);
});

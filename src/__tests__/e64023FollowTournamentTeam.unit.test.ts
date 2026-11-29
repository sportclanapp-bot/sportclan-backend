/**
 * E64-023: viewers follow a tournament and a team. Only a match had 🔔 Follow; a parent who
 * wanted the Pune cup's results and her son's team's had nothing to press, and the organiser's
 * announcements reached entrants and officials only.
 *  - follow / unfollow / am-I-following (soft: unfollowed_at, one row, idempotent)
 *  - tournament followers: each match result, the champion, announcements (once each)
 *  - team followers: the team's match results
 *  - the Matches switch, blocks, unfollowed and deleted people are respected
 *  - before migration 178 nothing crashes (503 'not available yet'; nobody is a follower)
 *  - no caps: past 1000 followers, sent in chunks
 */
import fs from 'fs';
import path from 'path';
import { fakeDb } from './helpers/fakeSupabase';

const id = (n: number) => `e6402300-aaaa-4aaa-8aaa-${String(n).padStart(12, '0')}`;
const T = id(1); const ORG = id(2); const IN = id(3); const F1 = id(4); const F2 = id(5); const F3 = id(6); const BLK = id(7); const VIEW = id(8);
const TEAM = id(20); const PRIV = id(21); const GONE = id(22); const OTHER = id(23);
const ROOT = id(30); const EV1 = id(31); const EV2 = id(32);

let db = fakeDb();
let client: any = db.client;
jest.mock('../utils/supabase', () => ({ get supabase() { return client; } }));
jest.mock('../utils/expoPush', () => ({ sendPushToTokens: jest.fn(async () => undefined) }));
// eslint-disable-next-line import/first
import { followTournament, unfollowTournament, followTeam, unfollowTeam } from '../controllers/follows.controller';
// eslint-disable-next-line import/first
import { followFields, followerIds, tournamentFollowerIds, resultFollowerIds, teamFollowerIds, notifyFollowers, addOnce, isMissingTable } from '../utils/follows';
// eslint-disable-next-line import/first
import { postAnnouncement } from '../controllers/announcements.controller';
// eslint-disable-next-line import/first
import { allowedRecipients } from '../utils/notify';

const now = new Date().toISOString();
function seed(extra: Record<string, any[]> = {}) {
  db = fakeDb({
    tournaments: [
      { id: T, name: 'Pune Premier Gully Cup', created_by: ORG, parent_id: null, is_parent: false },
      { id: ROOT, name: 'Thane Open', created_by: ORG, parent_id: null, is_parent: true },
      { id: EV1, name: 'Thane Open', created_by: ORG, parent_id: ROOT, is_parent: false },
      { id: EV2, name: 'Thane Open', created_by: ORG, parent_id: ROOT, is_parent: false },
    ],
    teams: [
      { id: TEAM, name: 'Undri United', is_public: true, deleted_at: null },
      { id: PRIV, name: 'Secret XI', is_public: false, deleted_at: null },
      { id: GONE, name: 'Old Boys', is_public: true, deleted_at: now, deleted_reason: 'captain_disband' },
      { id: OTHER, name: 'Baner Bulls', is_public: true, deleted_at: null },
    ],
    tournament_organisers: [], tournament_officials: [], tournament_announcements: [],
    tournament_entries: [{ id: 'x1', tournament_id: T, team_id: TEAM, status: 'approved' }],
    team_members: [{ team_id: TEAM, user_id: IN }, { team_id: PRIV, user_id: IN }],
    users: [ORG, IN, F1, F2, F3, BLK, VIEW].map((u) => ({ id: u, name: u.slice(-2), deleted_at: null, notification_preferences: u === F3 ? { matches: false } : {} })),
    user_blocks: [{ blocker_id: BLK, blocked_id: ORG }],
    tournament_followers: [], team_followers: [], notifications: [], push_tokens: [],
    ...extra,
  });
  client = db.client;
}
const res = () => {
  const r: any = { statusCode: 200, body: null };
  r.status = jest.fn((c: number) => { r.statusCode = c; return r; });
  r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  return r;
};
const call = async (fn: any, userId: string | undefined, targetId: string, body: object = {}) => {
  const r = res();
  await fn({ userId, params: { id: targetId }, body, query: {} } as any, r);
  return r;
};
const flush = () => new Promise((r) => setTimeout(r, 20));
const follow = (table: string, col: string, target: string, user: string, unfollowed: string | null = null) =>
  db.t(table).push({ id: `${table}-${target}-${user}`, [col]: target, user_id: user, created_at: now, unfollowed_at: unfollowed });

/** A client whose follower tables aren't there yet (migration 178 not applied). */
function withoutTables() {
  const real = db.client;
  const gone: any = new Proxy({}, {
    get: (_t, k) => (k === 'then'
      ? (ok: (v: unknown) => unknown) => Promise.resolve(ok({ data: null, count: null, error: { code: 'PGRST205', message: "Could not find the table 'public.tournament_followers' in the schema cache" } }))
      : () => gone),
  });
  client = { ...real, from: (n: string) => (n === 'tournament_followers' || n === 'team_followers' ? gone : real.from(n)) };
}

beforeEach(() => seed());

describe('follow a tournament', () => {
  test('follow → following, counted; unfollow is a soft flag; following again reuses the row', async () => {
    let r = await call(followTournament, VIEW, T);
    expect(r.body).toEqual({ is_following: true, follower_count: 1 });
    r = await call(followTournament, VIEW, T); // a second tap
    expect(r.body).toEqual({ is_following: true, follower_count: 1 });
    expect(db.t('tournament_followers')).toHaveLength(1);
    r = await call(unfollowTournament, VIEW, T);
    expect(r.body).toEqual({ is_following: false, follower_count: 0 });
    expect(db.t('tournament_followers')).toHaveLength(1); // the row stays
    expect(db.t('tournament_followers')[0]!.unfollowed_at).toBeTruthy();
    expect(db.log.some((l) => l.op === 'delete')).toBe(false); // never a hard delete
    r = await call(followTournament, VIEW, T);
    expect(r.body).toEqual({ is_following: true, follower_count: 1 });
    expect(db.t('tournament_followers')).toHaveLength(1);
    expect(db.t('tournament_followers')[0]!.unfollowed_at).toBeNull();
  });
  test('unfollowing what you never followed is fine', async () => {
    const r = await call(unfollowTournament, VIEW, T);
    expect(r.body).toEqual({ is_following: false, follower_count: 0 });
    expect(db.t('tournament_followers')).toHaveLength(0);
  });
  test('unknown tournament 404; signed out 401', async () => {
    expect((await call(followTournament, VIEW, id(99))).statusCode).toBe(404);
    expect((await call(followTournament, VIEW, 'nope')).statusCode).toBe(404);
    expect((await call(followTournament, undefined, T)).statusCode).toBe(401);
  });
  test('the detail page fields: is_following and the count', async () => {
    follow('tournament_followers', 'tournament_id', T, F1);
    follow('tournament_followers', 'tournament_id', T, F2, now); // unfollowed
    expect(await followFields('tournament', T, F1)).toEqual({ is_following: true, follower_count: 1 });
    expect(await followFields('tournament', T, F2)).toEqual({ is_following: false, follower_count: 1 });
  });
  test('getTournament puts them on the tournament', () => {
    const src = fs.readFileSync(path.join(__dirname, '../controllers/tournaments.controller.ts'), 'utf8');
    const body = src.slice(src.indexOf('export async function getTournament('), src.indexOf('// POST /tournaments/:id/entries/direct'));
    expect(body).toContain("followFields('tournament', String(id), userId)");
    expect(body).toContain('Object.assign(tournament as object, follow)');
  });
});

describe('follow a team', () => {
  test('a public team: follow and unfollow', async () => {
    expect((await call(followTeam, VIEW, TEAM)).body).toEqual({ is_following: true, follower_count: 1 });
    expect((await call(unfollowTeam, VIEW, TEAM)).body).toEqual({ is_following: false, follower_count: 0 });
    expect(db.t('team_followers')[0]!.unfollowed_at).toBeTruthy();
  });
  test('a private team: its members only', async () => {
    const r = await call(followTeam, VIEW, PRIV);
    expect(r.statusCode).toBe(403);
    expect(db.t('team_followers')).toHaveLength(0);
    expect((await call(followTeam, IN, PRIV)).body).toEqual({ is_following: true, follower_count: 1 });
  });
  test('a disbanded team can be unfollowed but not followed', async () => {
    follow('team_followers', 'team_id', GONE, VIEW);
    const r = await call(followTeam, F1, GONE);
    expect(r.statusCode).toBe(410);
    expect(r.body.code).toBe('TEAM_DISBANDED');
    expect((await call(unfollowTeam, VIEW, GONE)).body).toEqual({ is_following: false, follower_count: 0 });
  });
  test('unknown team 404', async () => {
    expect((await call(followTeam, VIEW, id(98))).statusCode).toBe(404);
  });
  test('getTeam puts them on the team', () => {
    const src = fs.readFileSync(path.join(__dirname, '../controllers/teams.controller.ts'), 'utf8');
    const body = src.slice(src.indexOf('export async function getTeam('), src.indexOf('const isCaptain ='));
    expect(body).toContain("followFields('team', id, userId)");
    expect(body).toContain('Object.assign(team as object, follow)');
  });
  test('the routes are there', () => {
    const t = fs.readFileSync(path.join(__dirname, '../routes/tournaments.routes.ts'), 'utf8');
    expect(t).toContain("router.post('/:id/follow', authenticateToken, followTournament)");
    expect(t).toContain("router.delete('/:id/follow', authenticateToken, unfollowTournament)");
    const m = fs.readFileSync(path.join(__dirname, '../routes/teams.routes.ts'), 'utf8');
    expect(m).toContain("router.post('/:id/follow', authenticateToken, followTeam)");
    expect(m).toContain("router.delete('/:id/follow', authenticateToken, unfollowTeam)");
  });
});

describe('before migration 178 (no tables)', () => {
  test('follow answers 503 not available yet; nothing throws', async () => {
    withoutTables();
    const r = await call(followTournament, VIEW, T);
    expect(r.statusCode).toBe(503);
    expect(r.body.code).toBe('FOLLOW_UNAVAILABLE');
    expect((await call(unfollowTeam, VIEW, TEAM)).statusCode).toBe(503);
  });
  test('the detail pages leave the fields out (the app hides the button); nobody is a follower', async () => {
    withoutTables();
    expect(await followFields('tournament', T, VIEW)).toEqual({});
    expect(await followFields('team', TEAM, VIEW)).toEqual({});
    expect(await tournamentFollowerIds(T)).toEqual([]);
    expect(await teamFollowerIds([TEAM])).toEqual([]);
  });
  test('an announcement still goes to the entrants', async () => {
    withoutTables();
    const r = await call(postAnnouncement, ORG, T, { body: 'Toss at 8.' });
    expect(r.statusCode).toBe(201);
    await flush();
    expect(db.t('notifications').map((n) => n.user_id)).toEqual([IN]);
  });
  test('isMissingTable knows both errors', () => {
    expect(isMissingTable({ code: '42P01' })).toBe(true);
    expect(isMissingTable({ code: 'PGRST205' })).toBe(true);
    expect(isMissingTable({ code: '23505' })).toBe(false);
    expect(isMissingTable(null)).toBe(false);
  });
});

describe('who is a follower', () => {
  test('unfollowed people are left out', async () => {
    follow('tournament_followers', 'tournament_id', T, F1);
    follow('tournament_followers', 'tournament_id', T, F2, now);
    expect(await followerIds('tournament', [T])).toEqual([F1]);
  });
  test('every follower, past 1000 rows', async () => {
    seed();
    db = fakeDb({ tournament_followers: Array.from({ length: 2345 }, (_, i) => ({ id: `r${String(i).padStart(5, '0')}`, tournament_id: T, user_id: `u${i}`, unfollowed_at: null })) }, { maxRows: 1000 });
    client = db.client;
    expect((await followerIds('tournament', [T])).length).toBe(2345);
  });
  test("an event's result: its followers and the whole tournament's, not a sibling event's", async () => {
    follow('tournament_followers', 'tournament_id', EV1, F1);
    follow('tournament_followers', 'tournament_id', ROOT, F2);
    follow('tournament_followers', 'tournament_id', EV2, F3);
    expect((await tournamentFollowerIds(EV1)).sort()).toEqual([F1, F2].sort());
    // A notice on the whole tournament reaches every event's followers.
    expect((await tournamentFollowerIds(ROOT, { wholeFamily: true })).sort()).toEqual([F1, F2, F3].sort());
  });
  test("a match result: the tournament's and both teams' followers, once each", async () => {
    follow('tournament_followers', 'tournament_id', T, F1);
    follow('team_followers', 'team_id', TEAM, F1);
    follow('team_followers', 'team_id', OTHER, F2);
    follow('team_followers', 'team_id', OTHER, F3, now);
    expect((await resultFollowerIds({ tournament_id: T, team_a_id: TEAM, team_b_id: OTHER })).sort()).toEqual([F1, F2].sort());
    expect(await resultFollowerIds({ tournament_id: null, team_a_id: null, team_b_id: null })).toEqual([]);
  });
  test('addOnce adds only who is missing', () => {
    expect(addOnce(['a', 'b'], ['b', 'c', 'c', ''])).toEqual(['a', 'b', 'c']);
  });
  test('completeMatch adds them to the result audience', () => {
    const src = fs.readFileSync(path.join(__dirname, '../controllers/matches.controller.ts'), 'utf8');
    const start = src.indexOf('export async function completeMatch');
    const body = src.slice(start, src.indexOf('\nexport ', start + 10));
    const at = body.indexOf("type: 'match_result'");
    expect(body.slice(0, at)).toContain('addOnce(audience, await resultFollowerIds(match))');
  });
});

describe('telling followers', () => {
  test('the Matches switch, the already-told and the deleted', async () => {
    db.t('users').push({ id: id(50), deleted_at: now, notification_preferences: {} });
    const told = await notifyFollowers([F1, F3, IN, id(50)], [IN], { type: 'tournament_champion', title: 'Tournament complete', body: 'Undri United won the cup.', data: { tournamentId: T } });
    await flush();
    expect(told).toBe(2); // F1 and the deleted id pass the switch; the deleted one is dropped by notifyUsers
    expect(db.t('notifications').map((n) => n.user_id)).toEqual([F1]);
  });
  test('thousands of followers: every one told, the switch read for each (not only the first 1000)', async () => {
    const many = Array.from({ length: 2100 }, (_, i) => `f${String(i).padStart(5, '0')}`);
    db = fakeDb({
      users: many.map((u, i) => ({ id: u, deleted_at: null, notification_preferences: i === 1800 ? { matches: false } : {} })),
      notifications: [], push_tokens: [], user_blocks: [],
    }, { maxRows: 1000 });
    client = db.client;
    await notifyFollowers(many, [], { type: 'tournament_announcement', title: '📣 Cup', body: 'Rain delay.', data: { tournamentId: T } });
    const got = new Set(db.t('notifications').map((n) => n.user_id));
    expect(got.size).toBe(2099);
    expect(got.has(many[1800]!)).toBe(false);
  });
  test('allowedRecipients reads the switches a chunk at a time', async () => {
    const many = Array.from({ length: 1500 }, (_, i) => `p${String(i).padStart(5, '0')}`);
    db = fakeDb({ users: many.map((u, i) => ({ id: u, notification_preferences: i === 1200 ? { matches: false } : {} })) }, { maxRows: 1000 });
    client = db.client;
    const ok = await allowedRecipients(many, 'match_result');
    expect(ok).toHaveLength(1499);
    expect(ok).not.toContain(many[1200]);
  });
});

describe('announcements reach followers', () => {
  test('once each: an entrant who follows is told once; unfollowed, switched off, blocked and the organiser are not', async () => {
    for (const u of [IN, F1, F3, BLK, ORG]) follow('tournament_followers', 'tournament_id', T, u);
    follow('tournament_followers', 'tournament_id', T, F2, now);
    const r = await call(postAnnouncement, ORG, T, { body: 'Final moved to 4 pm on Baner 1.' });
    expect(r.statusCode).toBe(201);
    await flush();
    const to = db.t('notifications').filter((n) => n.type === 'tournament_announcement').map((n) => n.user_id).sort();
    expect(to).toEqual([IN, F1].sort());
    expect(r.body.told).toBe(1 + 3); // the entrant + three followers who weren't entrants (before their own filters)
  });
});

describe('the champion reaches followers', () => {
  test('a knockout final crowns: entrants told as before, followers once, the switch minded', async () => {
    const ko = (o: object) => ({ tournament_id: T, group_label: null, voided_at: null, sport_id: 's', score_summary: {}, third_place: false, bracket: null, ...o });
    seed({
      sports: [{ id: 's', slug: 'cricket' }],
      tournaments: [{ id: T, name: 'Pune Premier Gully Cup', created_by: ORG, format: 'knockout', status: 'live', settings: {}, champion_team_id: null, parent_id: null, is_parent: false }],
      tournament_entries: [
        { id: 'x1', tournament_id: T, team_id: TEAM, status: 'approved' },
        { id: 'x2', tournament_id: T, team_id: OTHER, status: 'approved' },
      ],
      team_members: [{ team_id: TEAM, user_id: IN }, { team_id: OTHER, user_id: F2 }],
      matches: [ko({ id: 'fin', round: 1, match_no: 1, team_a_id: TEAM, team_b_id: OTHER, team_a_name: 'Undri United', team_b_name: 'Baner Bulls', status: 'completed', winner_team_id: TEAM, next_match_id: null })],
    });
    for (const u of [IN, F1, F3]) follow('tournament_followers', 'tournament_id', T, u);
    follow('tournament_followers', 'tournament_id', T, VIEW, now);
    const { advanceTournamentWinner } = await import('../controllers/tournaments.controller');
    await advanceTournamentWinner('fin');
    await flush();
    const champ = db.t('notifications').filter((n) => n.type === 'tournament_champion');
    const by = (u: string) => champ.filter((n) => n.user_id === u);
    expect(by(IN).map((n) => n.body)).toEqual(['🏆 You won Pune Premier Gully Cup!']); // once, as a player
    expect(by(F2).map((n) => n.body)).toEqual(['Undri United won Pune Premier Gully Cup.']);
    expect(by(F1).map((n) => n.body)).toEqual(['Undri United won Pune Premier Gully Cup.']);
    expect(by(F3)).toEqual([]); // Matches switched off
    expect(by(VIEW)).toEqual([]); // unfollowed
  });
});

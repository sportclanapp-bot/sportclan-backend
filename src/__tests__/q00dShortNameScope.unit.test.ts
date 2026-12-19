/**
 * QUEUE 00d · AD-SHORTNAME-SCOPE (Dipak, 19 Dec 2026): a team's SHORT name must be unique only within one tournament
 * (the tournament and all its events / brackets). Across tournaments, sports and the whole app the same short name is
 * allowed; full names may always repeat. An existing team keeps its own short name (F-R1-15).
 *  - bulk-teams paste: a captain the organiser doesn't know (the invitation path, SEC-W-2c) is not short-name checked
 *    at paste (their masked line used to read only "Can’t be added" — the 3 racket run_swiss / run_team_league kits);
 *    a known captain's new team still is (its words as before);
 *  - the accept of a new-team entry invitation checks it: SHORT_NAME_TAKEN, nothing made, the invitation stays
 *    waiting, and the captain accepts again with another short name ({ short_name });
 *  - add one team, Create team: nothing checks a short name across tournaments / the app.
 */
import { fakeDb } from './helpers/fakeSupabase';

const id = (n: number) => `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, '0')}`;
const ORG = id(1); const CAP = id(2); const OTHER = id(3); const KNOWN = id(4);
const T1 = id(10); const T2 = id(11); const P = id(12); const E1 = id(13); const E2 = id(14); const SPORT = id(30); const SPORT2 = id(31);
const TA = id(50); const TB = id(51); const TC = id(52);
const tournament = (tid: string, extra: Record<string, unknown> = {}) => ({ id: tid, name: `Cup ${tid.slice(-2)}`, status: 'upcoming', sport_id: SPORT, max_teams: null, created_by: ORG, settings: { v: 1 }, start_date: '2026-12-20', entry_kind: 'team', fixtures_generated: false, format: 'league', parent_id: null, is_parent: false, entry_code: 'CUP', ...extra });
const user = (u: string, name: string, i: number) => ({ id: u, name, username: name.toLowerCase(), phone: `+9198000000${String(i).padStart(2, '0')}`, discoverability: 'everyone', deleted_at: null, suspended_at: null });
const users = [user(ORG, 'Org', 1), user(CAP, 'Cap', 2), user(OTHER, 'Oth', 3), user(KNOWN, 'Kno', 4)];
const empty = { tournament_entries: [], tournament_invites: [], tournament_officials: [], tournament_organisers: [], user_blocks: [], follow_relationships: [], tournament_changes: [], team_join_requests: [], team_bans: [] };
const team = (tid: string, name: string, short: string | null, by = OTHER, sport = SPORT) => ({ id: tid, name, short_name: short, sport_id: sport, deleted_at: null, created_by: by, kind: 'club', join_code: `J${tid.slice(-3)}` });
const member = (tid: string, u: string, role = 'captain', t?: ReturnType<typeof team>) => ({ id: `m-${tid.slice(-3)}-${u.slice(-3)}`, team_id: tid, user_id: u, role, ...(t ? { team: { id: t.id, name: t.name, sport_id: t.sport_id, deleted_at: null, short_name: t.short_name } } : {}) });
const entry = (tour: string, t: ReturnType<typeof team>, n: number) => ({ id: `e${n}`, tournament_id: tour, team_id: t.id, status: 'approved', team: { name: t.name, short_name: t.short_name } });
const invite = (n: number, tour: string, name: string, short: string | null) => ({ id: id(900 + n), kind: 'entry', tournament_id: tour, user_id: CAP, team_id: null, team_name: name, short_name: short, role: null, jersey_number: null, position: null, invited_by: ORG, status: 'pending', options: null, created_at: '2026-12-19T00:00:00Z', decided_at: null });

let db = fakeDb({});
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/notify', () => ({
  notifyUsers: jest.fn(async () => undefined), notifyUser: jest.fn(), notifyUnlessBlocked: jest.fn(), matchAudienceIds: jest.fn(async () => []), matchFollowerIds: jest.fn(async () => []), allowedRecipients: jest.fn(async () => []), sendPushToUsers: jest.fn(),
}));
jest.mock('../utils/tournamentChat', () => ({ syncTournamentChatMembers: jest.fn(), syncTournamentChatsForTeam: jest.fn(), syncAfterSuccess: jest.fn(), canOpenTournamentChat: jest.fn(async () => false) }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: 'badminton', name: 'Badminton' })) }));
jest.mock('../utils/testContent', () => ({ hideTestFor: jest.fn(async () => false), excludeTest: (q: unknown) => q, testUserIdSet: jest.fn(async () => new Set()) }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), isTournamentOrganiser: jest.fn(async (_t: string, u: string) => u === ORG), userIsAdmin: jest.fn(async () => false), logAdminAction: jest.fn() }));
jest.mock('../utils/sports', () => ({ ...jest.requireActual('../utils/sports'), validateSportForCreate: jest.fn(async () => null) }));
// eslint-disable-next-line import/first
import { answerInvite } from '../controllers/tournamentInvites.controller';
// eslint-disable-next-line import/first
import { bulkTeams } from '../controllers/bulkAdd.controller';
// eslint-disable-next-line import/first
import { directAddTeam } from '../controllers/tournaments.controller';
// eslint-disable-next-line import/first
import { createTeam } from '../controllers/teams.controller';

const run = async (fn: any, userId: string, body: object = {}, params: Record<string, string> = { id: T1 }) => {
  const r: any = { statusCode: 200, body: null, setHeader: jest.fn(), on: jest.fn(), once: jest.fn() };
  r.status = jest.fn((c: number) => { r.statusCode = c; return r; });
  r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await fn({ userId, params, query: {}, body, headers: {} } as any, r);
  return r;
};
const accept = (n: number, body: object = {}) => run(answerInvite, CAP, body, { inviteId: id(900 + n), action: 'accept' });
const TAKEN = (s: string) => ({ error: `Short name ${s} is already taken in this tournament — pick another.`, code: 'SHORT_NAME_TAKEN', short_name: s });
const corA = team(TA, 'Corp A', 'COR');

describe('accept of a new-team entry invitation', () => {
  test('another tournament has a team with the same short name → allowed: the team is made with it and entered', async () => {
    db = fakeDb({ ...empty, users, tournaments: [tournament(T1), tournament(T2)], teams: [corA], team_members: [member(TA, OTHER)],
      tournament_entries: [entry(T2, corA, 1)], tournament_invites: [invite(1, T1, 'Corp B', 'COR')] });
    const r = await accept(1);
    expect(r.statusCode).toBe(200);
    const made = db.t('teams').filter((t) => t.name === 'Corp B');
    expect(made).toEqual([expect.objectContaining({ short_name: 'COR', created_by: CAP })]);
    expect(db.t('tournament_entries')).toContainEqual(expect.objectContaining({ tournament_id: T1, team_id: made[0]!.id, status: 'approved' }));
    expect(db.t('tournament_invites')[0]!.status).toBe('accepted');
  });

  test('the same tournament has it → SHORT_NAME_TAKEN, nothing made, the invitation stays; accepting again with another short name enters the team', async () => {
    db = fakeDb({ ...empty, users, tournaments: [tournament(T1)], teams: [corA], team_members: [member(TA, OTHER)],
      tournament_entries: [entry(T1, corA, 1)], tournament_invites: [invite(2, T1, 'Corp B', 'COR')] });
    const r = await accept(2);
    expect(r.statusCode).toBe(409);
    expect(r.body).toEqual(TAKEN('COR'));
    expect(db.t('teams')).toHaveLength(1);
    expect(db.t('tournament_entries')).toHaveLength(1);
    expect(db.t('tournament_invites')[0]!.status).toBe('pending');
    // a taken one again (any case) → refused again; a bad one → 400; both leave it waiting
    const again = await accept(2, { short_name: 'cor' });
    expect([again.statusCode, again.body]).toEqual([409, TAKEN('COR')]);
    const bad = await accept(2, { short_name: 'TOOLONG' });
    expect([bad.statusCode, bad.body?.code]).toEqual([400, 'INVALID_SHORT_NAME']);
    expect(db.t('tournament_invites')[0]!.status).toBe('pending');
    const ok = await accept(2, { short_name: 'cpb' });
    expect(ok.statusCode).toBe(200);
    const made = db.t('teams').filter((t) => t.name === 'Corp B');
    expect(made).toEqual([expect.objectContaining({ short_name: 'CPB', created_by: CAP })]);
    expect(db.t('tournament_entries')).toContainEqual(expect.objectContaining({ tournament_id: T1, team_id: made[0]!.id, status: 'approved' }));
    expect(db.t('tournament_invites')[0]!.status).toBe('accepted');
  });

  test('the other short name is checked as Create team checks it: bad language → 400, nothing made, still waiting', async () => {
    db = fakeDb({ ...empty, users, tournaments: [tournament(T1)], teams: [corA], team_members: [member(TA, OTHER)],
      tournament_entries: [entry(T1, corA, 1)], tournament_invites: [invite(9, T1, 'Corp B', 'COR')] });
    const r = await accept(9, { short_name: 'ass' });
    expect([r.statusCode, r.body]).toEqual([400, { error: 'PROFANITY_DETECTED', detected_words: ['ass'] }]);
    expect(db.t('teams')).toHaveLength(1);
    expect(db.t('tournament_invites')[0]!.status).toBe('pending');
  });

  test('a clash is case-blind: a team stored as "Cor" takes COR', async () => {
    const lower = team(TA, 'Corp A', 'Cor');
    db = fakeDb({ ...empty, users, tournaments: [tournament(T1)], teams: [lower], team_members: [member(TA, OTHER)],
      tournament_entries: [entry(T1, lower, 1)], tournament_invites: [invite(3, T1, 'Corp B', 'COR')] });
    const r = await accept(3);
    expect([r.statusCode, r.body]).toEqual([409, TAKEN('COR')]);
  });

  test('"this tournament" is all its events: a team in a sibling event with that short name → taken', async () => {
    db = fakeDb({ ...empty, users, tournaments: [tournament(P, { is_parent: true }), tournament(E1, { parent_id: P }), tournament(E2, { parent_id: P })], teams: [corA], team_members: [member(TA, OTHER)],
      tournament_entries: [entry(E2, corA, 1)], tournament_invites: [invite(4, E1, 'Corp B', 'COR')] });
    const r = await accept(4);
    expect([r.statusCode, r.body]).toEqual([409, TAKEN('COR')]);
    expect(db.t('teams')).toHaveLength(1);
  });

  test('a withdrawn / rejected team’s short name is free again', async () => {
    db = fakeDb({ ...empty, users, tournaments: [tournament(T1)], teams: [corA], team_members: [member(TA, OTHER)],
      tournament_entries: [{ ...entry(T1, corA, 1), status: 'withdrawn' }], tournament_invites: [invite(5, T1, 'Corp B', 'COR')] });
    expect((await accept(5)).statusCode).toBe(200);
  });

  test('the captain’s OWN team of that name keeps its own short name, even one used in this tournament (F-R1-15)', async () => {
    const mine = team(TB, 'Corp B', 'COR', CAP);
    db = fakeDb({ ...empty, users, tournaments: [tournament(T1)], teams: [corA, mine], team_members: [member(TA, OTHER), member(TB, CAP, 'captain', mine)],
      tournament_entries: [entry(T1, corA, 1)], tournament_invites: [invite(6, T1, 'Corp B', 'COR')] });
    const r = await accept(6);
    expect(r.statusCode).toBe(200);
    expect(db.t('teams')).toHaveLength(2);
    expect(db.t('tournament_entries')).toContainEqual(expect.objectContaining({ tournament_id: T1, team_id: TB, status: 'approved' }));
  });

  test('two invitations in one tournament with one short name: the first accept takes it, the second is asked for another', async () => {
    db = fakeDb({ ...empty, users, tournaments: [tournament(T1)], teams: [], team_members: [],
      tournament_invites: [invite(7, T1, 'Corp A', 'COR'), { ...invite(8, T1, 'Corp B', 'COR'), user_id: OTHER }] });
    expect((await accept(7)).statusCode).toBe(200);
    const second = await run(answerInvite, OTHER, {}, { inviteId: id(908), action: 'accept' });
    expect([second.statusCode, second.body]).toEqual([409, TAKEN('COR')]);
  });
});

describe('bulk-teams paste', () => {
  const tA = team(TA, 'Corp A', 'COR');
  test('an unknown captain’s line is not short-name checked (invitation path, no leak) and applies as an invitation with its short name', async () => {
    db = fakeDb({ ...empty, users, tournaments: [tournament(T1)], teams: [tA], team_members: [member(TA, OTHER)], tournament_entries: [entry(T1, tA, 1)] });
    const pv = await run(bulkTeams, ORG, { text: 'Corp B, COR, +919800000002' });
    expect(pv.statusCode).toBe(200);
    expect(pv.body.lines[0]).toEqual(expect.objectContaining({ status: 'new_team', on_sportclan: true, captain: null, team_id: null }));
    expect(pv.body.lines[0].error).toBeUndefined();
    const ap = await run(bulkTeams, ORG, { text: 'Corp B, COR, +919800000002', apply: true });
    expect([ap.statusCode, ap.body.invited]).toEqual([200, 1]);
    expect(db.t('tournament_invites')).toEqual([expect.objectContaining({ kind: 'entry', user_id: CAP, team_name: 'Corp B', short_name: 'COR', status: 'pending' })]);
  });

  test('unknown captains sharing one short name in one list (the kits’ “COR” ×16): every line goes ahead', async () => {
    db = fakeDb({ ...empty, users, tournaments: [tournament(T1)], teams: [], team_members: [] });
    const pv = await run(bulkTeams, ORG, { text: 'Corp B, COR, +919800000002\nCorp C, COR, +919800000003' });
    expect(pv.body.lines.map((l: { status: string }) => l.status)).toEqual(['new_team', 'new_team']);
  });

  test('a known captain’s new team: taken in this tournament → the line’s error (as before)', async () => {
    db = fakeDb({ ...empty, users, tournaments: [tournament(T1)], teams: [tA], team_members: [member(TA, OTHER)], tournament_entries: [entry(T1, tA, 1)],
      follow_relationships: [{ follower_id: ORG, following_id: KNOWN }] });
    const pv = await run(bulkTeams, ORG, { text: 'Kno XI, COR, +919800000004' });
    expect(pv.body.lines[0]).toEqual(expect.objectContaining({ status: 'error', error: 'The short name COR is already Corp A’s here — pick another.' }));
  });

  test('a known captain’s new team: taken in a sibling event → the line’s error; taken only in another tournament → goes ahead', async () => {
    db = fakeDb({ ...empty, users, tournaments: [tournament(P, { is_parent: true }), tournament(E1, { parent_id: P }), tournament(E2, { parent_id: P }), tournament(T2)], teams: [tA], team_members: [member(TA, OTHER)],
      tournament_entries: [entry(E2, tA, 1)], follow_relationships: [{ follower_id: ORG, following_id: KNOWN }] });
    const sib = await run(bulkTeams, ORG, { text: 'Kno XI, COR, +919800000004' }, { id: E1 });
    expect(sib.body.lines[0]).toEqual(expect.objectContaining({ status: 'error', error: 'The short name COR is already Corp A’s here — pick another.' }));
    const other = await run(bulkTeams, ORG, { text: 'Kno XI, COR, +919800000004' }, { id: T2 });
    expect(other.body.lines[0]).toEqual(expect.objectContaining({ status: 'new_team', short_name: 'COR', captain: { id: KNOWN, name: 'Kno' } }));
  });
});

describe('nothing checks a short name across tournaments or the app', () => {
  test('add one team: a team whose short name another tournament’s team has is entered', async () => {
    const mine = team(TB, 'Org XI', 'COR', ORG);
    db = fakeDb({ ...empty, users, tournaments: [tournament(T1), tournament(T2)], teams: [team(TA, 'Corp A', 'COR'), mine], team_members: [member(TA, OTHER), member(TB, ORG)],
      tournament_entries: [entry(T2, team(TA, 'Corp A', 'COR'), 1)] });
    const r = await run(directAddTeam, ORG, { team_id: TB });
    expect(r.statusCode).toBe(200);
    expect(db.t('tournament_entries')).toContainEqual(expect.objectContaining({ tournament_id: T1, team_id: TB, status: 'approved' }));
  });

  test('Create team: a short name other teams have (any sport) is kept', async () => {
    db = fakeDb({ ...empty, users, teams: [team(TA, 'Corp A', 'COR'), team(TC, 'Corp C', 'COR', OTHER, SPORT2)], team_members: [] });
    const r = await run(createTeam, CAP, { sport_id: SPORT, name: 'Corp B', short_name: 'COR' });
    expect(r.statusCode).toBe(200);
    expect(db.t('teams').filter((t) => t.short_name === 'COR')).toHaveLength(3);
  });
});

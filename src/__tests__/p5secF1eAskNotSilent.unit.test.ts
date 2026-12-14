/**
 * Phase 5 security F-1e (re-audit round 5 N3, 14 Dec 2026). F-1c made the rewrite of a waiting ask a compare-and-set
 * (`askToConfirmFit`): a miss — the ask answered or rewritten meanwhile — tries again. After three misses in a row the
 * loop ended with nothing written and nothing said, while the add still answered "sent" (the re-auditor: very unlikely,
 * three racing writes on one invitation). An invitation that couldn't be made at all (blocked, not saved) was dropped
 * the same way. Now whoever asked is told: 503 TRY_AGAIN "That didn't go through just now — try again." (or the
 * invitation's own refusal), never "sent" about an ask that wasn't.
 */
import { fakeDb } from './helpers/fakeSupabase';

const ORG = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001';
const ORG2 = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000002';
const OLD = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000003'; // private DOB 2009-01-01: 18 on 2027-03-03
const P24 = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000024';
const P57 = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000057';
const EV = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000008';
const mkDb = (category: Record<string, unknown>, orgShowsDob = false) => fakeDb({
  users: [
    { id: ORG, name: 'Org', username: 'org', gender: 'male', dob: '1980-01-01', show_dob: orgShowsDob },
    { id: ORG2, name: 'Ona', username: 'ona', gender: 'male', dob: '1985-01-01', show_dob: true },
    { id: OLD, name: 'Olu', username: 'olu', gender: 'male', dob: '2009-01-01', show_dob: false },
    { id: P24, name: 'Pat', username: 'p24', gender: 'male', dob: '2002-06-01', show_dob: true },
    { id: P57, name: 'Pim', username: 'p57', gender: 'male', dob: '1970-01-01', show_dob: true },
  ],
  tournaments: [{ id: EV, name: 'Ev', status: 'upcoming', sport_id: 'sp', max_teams: 16, created_by: ORG, settings: { v: 1, category }, start_date: '2027-03-03', entry_kind: 'doubles', fixtures_generated: false, format: 'knockout', registration_deadline: null, is_parent: false, parent_id: null }],
  tournament_entries: [], tournament_pair_invites: [], tournament_invites: [],
  teams: [], team_members: [], user_sport_profiles: [], follow_relationships: [],
});
let db = mkDb({ minAge: 17 });
/** a hook on the database: `onFrom(table)` before a call, `onUpdate(table, payload)` when an update is built */
const hook: { onFrom: ((t: string) => void) | null; onUpdate: ((t: string, set: any) => void) | null } = { onFrom: null, onUpdate: null };
jest.mock('../utils/supabase', () => ({ get supabase() {
  return new Proxy(db.client, { get: (o: any, k) => (k === 'from' ? (t: string) => {
    if (hook.onFrom) hook.onFrom(t);
    const b = o.from(t);
    const up = b.update;
    b.update = (set: any) => { if (hook.onUpdate) hook.onUpdate(t, set); return up(set); };
    return b;
  } : o[k]) });
} }));
jest.mock('../utils/notify', () => ({ notifyUnlessBlocked: jest.fn(), notifyUser: jest.fn(), notifyUsers: jest.fn(), matchAudienceIds: jest.fn(async () => []), matchFollowerIds: jest.fn(async () => []), allowedRecipients: jest.fn(async () => []), sendPushToUsers: jest.fn() }));
jest.mock('../utils/blocks', () => ({ ...jest.requireActual('../utils/blocks'), isBlockedBetween: jest.fn(async () => false), blockedUserIds: jest.fn(async () => new Set()) }));
jest.mock('../utils/tournamentChat', () => ({ syncTournamentChatMembers: jest.fn(), syncAfterSuccess: jest.fn(), canOpenTournamentChat: jest.fn(async () => false), syncTournamentChatsForTeam: jest.fn() }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: 'badminton' })) }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), isTournamentOrganiser: jest.fn(async (_t: string, u: string) => u === ORG || u === ORG2), canManageTournament: jest.fn(async (_t: string, u: string) => u === ORG || u === ORG2), logAdminAction: jest.fn() }));
// eslint-disable-next-line import/first
import { addPlayersEntry } from '../controllers/pairEntries.controller';
// eslint-disable-next-line import/first
import { answerInvite, listMyInvites } from '../controllers/tournamentInvites.controller';
// eslint-disable-next-line import/first
import { askToConfirmFit } from '../utils/eligibilityLock';
// eslint-disable-next-line import/first
import { notifyUsers } from '../utils/notify';

const run = async (fn: any, userId: string, body: object = {}, params: Record<string, string> = { id: EV }) => {
  const r: any = { statusCode: 200, body: null, setHeader: jest.fn(), on: jest.fn(), once: jest.fn() };
  r.status = jest.fn((c: number) => { r.statusCode = c; return r; });
  r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await fn({ userId, params, query: {}, body, headers: {} } as any, r);
  return r;
};
const asks = (u = OLD) => db.t('tournament_invites').filter((i: any) => i.kind === 'eligibility' && i.user_id === u && i.status === 'pending') as any[];
const shown = async (u = OLD) => (await run(listMyInvites, u)).body.invites.find((i: any) => i.kind === 'eligibility');
const entered = () => db.t('tournament_entries').map((e: any) => db.t('team_members').filter((m: any) => m.team_id === e.team_id)
  .map((m: any) => (db.t('users').find((u: any) => u.id === m.user_id) as any).name).sort().join('+'));
const told = (u: string) => (notifyUsers as jest.Mock).mock.calls.filter((c) => Array.isArray(c[0]) && c[0].includes(u)).map((c) => `${c[1].title}: ${c[1].body}`);
/** what a co-organiser's add of OLD + P24 writes into her waiting ask (askToConfirmFit's rewrite), done in one step */
const rewriteByOrg2 = () => {
  const a = asks()[0];
  a.options = { replay: 'players', user_ids: [OLD, P24], pair: [OLD, P24].sort(), rev: Number(a.options?.rev ?? 0) + 1 };
  a.invited_by = ORG2;
};
beforeEach(() => { (notifyUsers as jest.Mock).mockClear(); hook.onFrom = null; hook.onUpdate = null; });
/** every rewrite of her waiting ask is raced: another write bumps its version just before the compare-and-set lands */
const raceRewrites = (times: number) => {
  let n = 0;
  hook.onUpdate = (t, set) => {
    if (t !== 'tournament_invites' || set?.options?.rev == null || n >= times) return;
    n++;
    const a = asks()[0];
    a.options = { ...(a.options ?? {}), rev: Number(a.options?.rev ?? 0) + 1 };
  };
  return () => n;
};

test('three rewrites missed in a row: the add is told to try again, not "sent"', async () => {
  db = mkDb({ minAge: 17 });
  await run(addPlayersEntry, ORG, { user_ids: [OLD, P57] });
  const missed = raceRewrites(3);
  const r = await run(addPlayersEntry, ORG2, { user_ids: [OLD, P24] });
  hook.onUpdate = null;
  expect(missed()).toBe(3);
  expect(r.statusCode).toBe(503);
  expect(r.body).toEqual({ error: 'That didn’t go through just now — try again.', code: 'TRY_AGAIN' });
  expect(r.body.invited).toBeUndefined();
  expect(told(ORG).join(' ')).not.toMatch(/won’t complete/);
});

test('the helper itself: three misses answer TRY_AGAIN; two misses then a hit ask as before (null)', async () => {
  db = mkDb({ minAge: 17 });
  await run(addPlayersEntry, ORG, { user_ids: [OLD, P57] });
  const t = db.t('tournaments')[0] as any;
  raceRewrites(3);
  expect(await askToConfirmFit(t, [OLD], ORG2, { replay: 'players', user_ids: [OLD, P24] }, [OLD, P24].sort())).toMatchObject({ status: 503, body: { code: 'TRY_AGAIN' } });
  const missed = raceRewrites(2);
  expect(await askToConfirmFit(t, [OLD], ORG2, { replay: 'players', user_ids: [OLD, P24] }, [OLD, P24].sort())).toBeNull();
  hook.onUpdate = null;
  expect(missed()).toBe(2);
  expect(asks()).toHaveLength(1);
  expect(asks()[0].invited_by).toBe(ORG2);
  expect(asks()[0].options.user_ids).toEqual([OLD, P24]);
});

test('kept: an ask with nothing to rewrite, or a fresh one, answers null (sent)', async () => {
  db = mkDb({ minAge: 17 });
  const t = db.t('tournaments')[0] as any;
  expect(await askToConfirmFit(t, [OLD], ORG, { replay: 'players', user_ids: [OLD, P57] }, [OLD, P57].sort())).toBeNull();
  expect(await askToConfirmFit(t, [OLD], ORG, { replay: 'players', user_ids: [OLD, P57] }, [OLD, P57].sort())).toBeNull(); // nothing sent twice
  expect(asks()).toHaveLength(1);
  const r = await run(addPlayersEntry, ORG, { user_ids: [OLD, P24] });
  expect(r.statusCode).toBe(200);
  expect(r.body.invited).toBe(true);
});

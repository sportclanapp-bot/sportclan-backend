/**
 * Phase 5 security F-1c (re-audit round 4 N2, 14 Dec 2026). F-1b kept another person's pair-only ask from wiping an
 * organiser's waiting add, and made an accept complete exactly the version shown. Two silent drops were left:
 *  1. the organiser's OWN pair-only ask (his late entry, replacement, approval or draw naming her with another partner)
 *     rewrote his own waiting add — the add was gone and nobody told him (the re-auditor's aud4ProbeSeen test 3);
 *  2. an accept racing a rewrite: the accept replayed the version it read (right for consent) but closed the row
 *     whatever it now said — a co-organiser's newer add written meanwhile was consumed unseen, and the replaced
 *     organiser had been told "won't complete" about an add that did complete. The mirror race (the rewrite landing
 *     after the accept closed the row) wrote into a closed row: the newer add never asked her.
 * Now a pair-only ask never drops a waiting add (anyone's); the accept and decline close by compare-and-set on the
 * version answered (who asks, `options.rev`) — a rewritten request stays waiting for her (the replaced organiser hears
 * his add went through after all; a decline of the old version is 409 INVITE_CHANGED); a rewrite is a compare-and-set
 * too — answered meanwhile, the newer add asks her afresh, and nobody is told "won't complete".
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

test('PROBE aud4 (seen, 3): the organiser’s own pair-only ask (a draw / approval) keeps his own waiting add', async () => {
  db = mkDb({ minAge: 17 });
  await run(addPlayersEntry, ORG, { user_ids: [OLD, P24] });
  const before = JSON.stringify(asks()[0].options);
  (notifyUsers as jest.Mock).mockClear();
  await askToConfirmFit(db.t('tournaments')[0] as any, [OLD], ORG, undefined, [OLD, P57].sort());
  expect(asks()).toHaveLength(1);
  expect(asks()[0].options.replay).toBe('players');
  expect(JSON.stringify(asks()[0].options)).toBe(before); // unchanged: no rev, so what she was shown still accepts
  expect((await run(answerInvite, OLD, { seen: (await shown()).seen }, { inviteId: asks()[0].id, action: 'accept' })).statusCode).toBe(200);
  expect(entered()).toEqual(['Olu+Pat']); // his add completes
});

test('an accept racing a co-organiser’s rewrite: what she saw is done, the newer add stays waiting for her, and the replaced organiser hears it went through', async () => {
  db = mkDb({ pairAgeMin: 40 });
  await run(addPlayersEntry, ORG, { user_ids: [OLD, P57] });
  const sh = await shown();
  const inviteId = asks()[0].id;
  let fired = false;
  hook.onFrom = (t) => { if (t === 'tournament_entries' && !fired) { fired = true; rewriteByOrg2(); } }; // during her accept's replay
  const r = await run(answerInvite, OLD, { seen: sh.seen }, { inviteId, action: 'accept' });
  hook.onFrom = null;
  expect(fired).toBe(true);
  expect(r.statusCode).toBe(200);
  expect(entered()).toEqual(['Olu+Pim']); // the version she was shown
  const w = asks();
  expect(w).toHaveLength(1); // ORG2's add is not consumed
  expect(w[0].invited_by).toBe(ORG2);
  expect(w[0].options.user_ids).toEqual([OLD, P24]);
  expect(told(ORG).join(' ')).toMatch(/went through/);
  expect(told(ORG).join(' ')).not.toMatch(/\b(18|24|57|\d\d years?)\b|older|younger|birth/);
});

test('a decline racing a rewrite declines nothing it wasn’t shown: 409 INVITE_CHANGED, the newer add stays', async () => {
  db = mkDb({ minAge: 17 });
  await run(addPlayersEntry, ORG, { user_ids: [OLD, P57] });
  const inviteId = asks()[0].id;
  let fired = false;
  hook.onFrom = (t) => { if (t === 'users' && !fired) { fired = true; rewriteByOrg2(); } }; // between her read and the close
  const r = await run(answerInvite, OLD, {}, { inviteId, action: 'decline' });
  hook.onFrom = null;
  expect(fired).toBe(true);
  expect(r.statusCode).toBe(409);
  expect(r.body.code).toBe('INVITE_CHANGED');
  expect(asks()).toHaveLength(1);
  expect(asks()[0].invited_by).toBe(ORG2);
});

test('a rewrite racing an accept (the accept closed the row first): the newer add asks her afresh; nobody hears “won’t complete”', async () => {
  db = mkDb({ minAge: 17 });
  await run(addPlayersEntry, ORG, { user_ids: [OLD, P57] });
  const first = asks()[0];
  (notifyUsers as jest.Mock).mockClear();
  let fired = false;
  hook.onUpdate = (t, set) => { if (t === 'tournament_invites' && set?.options?.rev != null && !fired) { fired = true; first.status = 'accepted'; } }; // her accept closes it just before the rewrite lands
  await run(addPlayersEntry, ORG2, { user_ids: [OLD, P24] });
  hook.onUpdate = null;
  expect(fired).toBe(true);
  const w = asks();
  expect(w).toHaveLength(1);
  expect(w[0].id).not.toBe(first.id);
  expect(w[0].invited_by).toBe(ORG2);
  expect(w[0].options.user_ids).toEqual([OLD, P24]);
  expect(told(OLD).length).toBe(1); // she is asked about the newer add
  expect(told(ORG).join(' ')).not.toMatch(/won’t complete/);
});

// Re-audit round 5 N2.2 (the re-auditor's surviving mutant N2-a): the SAME organiser rewrites her waiting ask (his
// newer add: `rev` bumped, `invited_by` unchanged) while she answers the older version — only the version filter tells
// the two apart.
const rewriteBySameOrg = () => {
  const a = asks()[0];
  a.options = { replay: 'players', user_ids: [OLD, P24], pair: [OLD, P24].sort(), rev: Number(a.options?.rev ?? 0) + 1 };
};
test('an accept racing the same organiser’s rewrite: what she saw is done, his newer add stays waiting for her', async () => {
  db = mkDb({ pairAgeMin: 40 });
  await run(addPlayersEntry, ORG, { user_ids: [OLD, P57] });
  const sh = await shown();
  const inviteId = asks()[0].id;
  let fired = false;
  hook.onFrom = (t) => { if (t === 'tournament_entries' && !fired) { fired = true; rewriteBySameOrg(); } };
  const r = await run(answerInvite, OLD, { seen: sh.seen }, { inviteId, action: 'accept' });
  hook.onFrom = null;
  expect(fired).toBe(true);
  expect(r.statusCode).toBe(200);
  expect(r.body.newer).toBe(true);
  expect(entered()).toEqual(['Olu+Pim']);
  const w = asks();
  expect(w).toHaveLength(1); // his newer add is not consumed
  expect(w[0].invited_by).toBe(ORG);
  expect(w[0].options.user_ids).toEqual([OLD, P24]);
});
test('a decline racing the same organiser’s rewrite: 409 INVITE_CHANGED, his newer add stays', async () => {
  db = mkDb({ minAge: 17 });
  await run(addPlayersEntry, ORG, { user_ids: [OLD, P57] });
  const inviteId = asks()[0].id;
  let fired = false;
  hook.onFrom = (t) => { if (t === 'users' && !fired) { fired = true; rewriteBySameOrg(); } };
  const r = await run(answerInvite, OLD, {}, { inviteId, action: 'decline' });
  hook.onFrom = null;
  expect(fired).toBe(true);
  expect(r.statusCode).toBe(409);
  expect(r.body.code).toBe('INVITE_CHANGED');
  expect(asks()).toHaveLength(1);
  expect(asks()[0].options.user_ids).toEqual([OLD, P24]);
});

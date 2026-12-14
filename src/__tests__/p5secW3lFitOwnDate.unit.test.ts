/**
 * Phase 5 security, re-audit round 8 B1 (SEC-W-3l): an event's "I fit this event" record is bound to the person's OWN
 * birth date. It was bound to nothing of hers (only a pair record bound the partner's): her own free change inside the
 * 7 days (E1), an approved change before its re-check ran (E2), or an approved change whose re-check failed (E3) left
 * the record standing, and the organiser's next check read her NEW private date — approved at 32, refused at 47.
 * Now any change of her date lapses the record by itself: the organiser's check asks her again (409 CONFIRM_FIT, the
 * same whatever the new date), and her own act decides. The auditor's probe `aud8ProbeEventOwnDate`, as regressions.
 */
import { fakeDb } from './helpers/fakeSupabase';

const ORG = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001';
const Q = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000002';
const ADMIN = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000099';
process.env.ADMIN_USER_IDS = ADMIN; // re-audit round 10 N10-3: only a server-whitelisted super-admin decides a DOB request
const EV = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000008';
const DAY = 86_400_000;
let failInvitesUpdate = false;
let onNotify: ((title: string) => Promise<void>) | null = null;
const mk = (createdAgoDays: number) => fakeDb({
  users: [
    { id: ORG, name: 'Org', username: 'org', gender: 'male', dob: '1980-01-01', show_dob: false, created_at: new Date(Date.now() - 400 * DAY).toISOString() },
    { id: Q, name: 'Kiran', username: 'kiran', gender: 'male', dob: '1990-06-01', show_dob: false, created_at: new Date(Date.now() - createdAgoDays * DAY).toISOString() },
  ],
  tournaments: [{ id: EV, name: 'Ev', status: 'upcoming', sport_id: 'sp', max_teams: 16, created_by: ORG, settings: { v: 1, entry: 'approval', category: { underAge: 40 } }, start_date: '2027-03-03', entry_kind: 'singles', fixtures_generated: false, format: 'knockout', registration_deadline: null, is_parent: false, parent_id: null }],
  tournament_entries: [], tournament_invites: [], tournament_pair_invites: [], teams: [], team_members: [], user_sport_profiles: [], follow_relationships: [],
  dob_change_requests: [], tie_fit_asks: [], match_participants: [], matches: [],
});
let db = mk(2);
jest.mock('../utils/supabase', () => ({ get supabase() {
  return { ...db.client, from: (t: string) => { const b = db.client.from(t); if (t !== 'tournament_invites' || !failInvitesUpdate) return b; const up = b.update; b.update = (...a: unknown[]) => { const q = up(...a); q.then = (res: any) => Promise.resolve(res({ data: null, error: { message: 'boom' } })); return q; }; return b; } };
} }));
jest.mock('../utils/notify', () => ({ notifyUnlessBlocked: jest.fn(), notifyUser: jest.fn(), notifyUsers: jest.fn(async (_to: string[], n: { title: string }) => { if (onNotify) await onNotify(n.title); }), matchAudienceIds: jest.fn(async () => []), matchFollowerIds: jest.fn(async () => []), allowedRecipients: jest.fn(async () => []), sendPushToUsers: jest.fn() }));
jest.mock('../utils/blocks', () => ({ ...jest.requireActual('../utils/blocks'), isBlockedBetween: jest.fn(async () => false), blockedUserIds: jest.fn(async () => new Set()) }));
jest.mock('../utils/tournamentChat', () => ({ syncTournamentChatMembers: jest.fn(), syncAfterSuccess: jest.fn(), canOpenTournamentChat: jest.fn(async () => false), syncTournamentChatsForTeam: jest.fn() }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: 'badminton' })) }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), isTournamentOrganiser: jest.fn(async (_t: string, u: string) => u === ORG), canManageTournament: jest.fn(async (_t: string, u: string) => u === ORG), logAdminAction: jest.fn() }));
// eslint-disable-next-line import/first
import { enterSelf, addPlayersEntry } from '../controllers/pairEntries.controller';
// eslint-disable-next-line import/first
import { answerInvite } from '../controllers/tournamentInvites.controller';
// eslint-disable-next-line import/first
import { updateEntry } from '../controllers/tournaments.controller';
// eslint-disable-next-line import/first
import { updateMe } from '../controllers/users.controller';
// eslint-disable-next-line import/first
import { requestDobChange, adminDecideDobRequest } from '../controllers/dobChange.controller';
// eslint-disable-next-line import/first
import { fitConfirmed } from '../utils/eligibilityLock';

const run = async (fn: any, userId: string, body: object = {}, params: Record<string, string> = { id: EV }) => {
  const r: any = { statusCode: 200, body: null, setHeader: jest.fn(), on: jest.fn(), once: jest.fn() };
  r.status = jest.fn((c: number) => { r.statusCode = c; return r; });
  r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await fn({ userId, params, query: {}, body, headers: {} } as any, r);
  return r;
};
const orgApproves = async () => {
  const e = (db.t('tournament_entries') as any[])[0];
  const r = await run(updateEntry, ORG, { status: 'approved' }, { id: EV, entryId: e.id });
  return `${r.statusCode}:${r.body?.code ?? (r.statusCode === 200 ? 'approved' : r.body?.error)}`;
};
const entered = async () => { const r = await run(enterSelf, Q, {}); return `enter:${r.statusCode}`; };

const E1 = async (newDob: string) => {
  db = mk(2); failInvitesUpdate = false; onNotify = null;
  const a = await entered();
  const p = await run(updateMe, Q, { dob: newDob }, {});
  return `${a} patch:${p.statusCode} org:${await orgApproves()}`;
};
const E2 = async (newDob: string) => {
  db = mk(90); failInvitesUpdate = false;
  const a = await entered();
  const rq = await run(requestDobChange, Q, { dob: newDob }, {});
  let seen = '-';
  // the organiser acts the moment the date is written: inside the approval, before (or without) any re-check
  const realUpdate = db.client.from;
  (db.client as any).from = (t: string) => {
    const b = realUpdate(t);
    if (t !== 'users') return b;
    const up = b.update;
    b.update = (...args: unknown[]) => { const q = up(...args); const then = q.then.bind(q); q.then = (res: any, rej: any) => then(async (v: any) => { if ((args[0] as { dob?: string })?.dob && seen === '-') { (db.client as any).from = realUpdate; seen = await orgApproves(); } return res(v); }, rej); return q; };
    return b;
  };
  const ap = await run(adminDecideDobRequest, ADMIN, {}, { id: rq.body?.pending?.id, action: 'approve' });
  (db.client as any).from = realUpdate;
  onNotify = null;
  return `${a} req:${rq.statusCode} approve:${ap.statusCode} org(in window):${seen}`;
};
const E3 = async (newDob: string, pass: 'first' | 'second') => {
  db = mk(90); onNotify = null;
  const a = await entered();
  const rq = await run(requestDobChange, Q, { dob: newDob }, {});
  // the re-check fails — round 8 N6: its first pass runs before the date is written (nothing changes), its second after
  if (pass === 'first') failInvitesUpdate = true;
  else {
    const realFrom = db.client.from;
    (db.client as any).from = (t: string) => { const b = realFrom(t); if (t === 'users') { const up = b.update; b.update = (...args: unknown[]) => { if ((args[0] as { dob?: string })?.dob) { failInvitesUpdate = true; (db.client as any).from = realFrom; } return up(...args); }; } return b; };
  }
  const ap = await run(adminDecideDobRequest, ADMIN, {}, { id: rq.body?.pending?.id, action: 'approve' });
  failInvitesUpdate = false;
  const dob = (db.t('users') as any[]).find((u) => u.id === Q).dob;
  return `${a} approve:${ap.statusCode}/${ap.body?.code ?? ''} dob:${dob === newDob ? 'new' : 'old'} org(later):${await orgApproves()}`;
};

describe('SEC-W-3l: a fit record holds only while her own birth date is the one it was made on', () => {
  beforeEach(() => { failInvitesUpdate = false; onNotify = null; });

  test('E1 (aud8): her own free change inside 7 days lapses the record — the organiser\'s check asks her, 32 and 47 alike', async () => {
    const a = await E1('1995-01-01'); const b = await E1('1980-01-01');
    expect(a).toBe('enter:200 patch:200 org:409:CONFIRM_FIT');
    expect(b).toBe(a);
  });

  test('E2 (aud8): the organiser acts inside an approval (date written, nothing re-checked yet) — asked, 32 and 47 alike', async () => {
    const a = await E2('1995-01-01'); const b = await E2('1980-01-01');
    expect(a).toMatch(/org\(in window\):409:CONFIRM_FIT$/);
    expect(b).toBe(a);
  });

  test('E3 (aud8): an approval whose re-check failed — the organiser later is still told nothing of the new date', async () => {
    // the first pass fails: nothing changed (round 8 N6) — the organiser's check reads the old date, the same for both
    const a1 = await E3('1995-01-01', 'first'); const b1 = await E3('1980-01-01', 'first');
    expect(a1).toBe('enter:200 approve:500/RECHECK_UNFINISHED dob:old org(later):200:approved');
    expect(b1).toBe(a1);
    // the second pass fails after the write: the new date is never read for her
    const a2 = await E3('1995-01-01', 'second'); const b2 = await E3('1980-01-01', 'second');
    expect(a2).toMatch(/dob:new org\(later\):409:CONFIRM_FIT$/);
    expect(b2).toBe(a2);
  });

  test('a record made before this round (no own fingerprint) counts as lapsed', async () => {
    db = mk(2);
    expect(await entered()).toBe('enter:200');
    for (const r of db.t('tournament_invites') as any[]) { const { own: _o, ...rest } = r.options ?? {}; void _o; r.options = Object.keys(rest).length ? rest : null; }
    expect((await fitConfirmed(EV, [Q], null, () => '1990-06-01')).has(Q)).toBe(false);
    expect(await orgApproves()).toBe('409:CONFIRM_FIT');
  });

  test('her confirm of an organiser\'s ask is recorded on her own date: counted while it stands, lapsed by her change', async () => {
    db = mk(2);
    const add = await run(addPlayersEntry, ORG, { user_ids: [Q] });
    expect(add.body?.confirm_fit).toBe(true);
    const ask = (db.t('tournament_invites') as any[]).find((r) => r.kind === 'eligibility' && r.user_id === Q && r.status === 'pending');
    const acc = await run(answerInvite, Q, {}, { inviteId: ask.id, action: 'accept' });
    expect(acc.statusCode).toBe(200);
    const dobOf = () => (db.t('users') as any[]).find((u) => u.id === Q).dob;
    expect((await fitConfirmed(EV, [Q], null, dobOf)).has(Q)).toBe(true);
    expect((await run(updateMe, Q, { dob: '1995-01-01' }, {})).statusCode).toBe(200);
    expect((await fitConfirmed(EV, [Q], null, dobOf)).has(Q)).toBe(false);
  });

  test('kept: with her date unchanged the record still counts — the organiser approves without asking', async () => {
    db = mk(2);
    expect(await entered()).toBe('enter:200');
    const rec = (db.t('tournament_invites') as any[]).find((r) => r.kind === 'eligibility' && r.status === 'accepted');
    expect(typeof rec?.options?.own).toBe('string');
    expect(JSON.stringify(rec.options)).not.toContain('1990');
    expect((await fitConfirmed(EV, [Q], null, () => '1990-06-01')).has(Q)).toBe(true);
    expect((await fitConfirmed(EV, [Q], null, () => '1990-06-02')).has(Q)).toBe(false);
    expect(await orgApproves()).toBe('200:approved');
  });
});

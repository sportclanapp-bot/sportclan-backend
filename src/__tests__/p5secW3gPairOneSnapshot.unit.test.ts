/**
 * Phase 5 security B1-a-2 (re-audit round 4 B2, 14 Dec 2026). Under a pair's combined-age rule a confirmation counts for
 * the pair only while the partner's birth date is the one it was given with (a fingerprint). The check read the players
 * once (`people`, the dates it checks) — and `fitConfirmed` → `dobsOf` read them AGAIN for the fingerprints. A save of
 * her own date landing between the two let a record bound to date X count while the pair's check read the other
 * player's private date against date Y, her choice; each refusal left the ask open for another try (the re-auditor's
 * aud4ProbeOrgPairRace: the organiser in the pair, his private age read on every try).
 * The same split sat in the confirm itself (`confirmFit` read her, then `fitConfirmed` re-read her), in a partner
 * request's accept, and in a team's entry (`categoryRefusalFor`: the captain moving his own date).
 * Now `fitConfirmed` / `recordFit` never read a birth date: they take the caller's one read (`dobOf`), and a confirm's
 * replay takes the confirm's read (`internal.fitDobs`). Whenever a save lands after the first read, nothing changes.
 */
import { fakeDb } from './helpers/fakeSupabase';

const ORG = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001';
const KID = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000002'; // private DOB 2010-03-04: 16 on 2027-03-03
const PAR = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000003'; // a partner requester with a private DOB (the secret)
const CAP = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000004'; // a team captain (moves his own date)
const MATE = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000005'; // his team-mate with a private DOB (the secret)
const EV = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000008';
const TC = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000123';
const X = '2010-03-04';
const mkDb = (kind: string | null) => fakeDb({
  users: [
    { id: ORG, name: 'Org', username: 'org', gender: 'male', dob: '1980-01-01', show_dob: false },
    { id: KID, name: 'Kiran', username: 'kiran', gender: 'male', dob: X, show_dob: false },
    { id: PAR, name: 'Par', username: 'par', gender: 'male', dob: '1990-06-01', show_dob: false },
    { id: CAP, name: 'Cap', username: 'cap', gender: 'male', dob: X, show_dob: false },
    { id: MATE, name: 'Mate', username: 'mate', gender: 'male', dob: '1990-06-01', show_dob: false },
  ],
  tournaments: [{ id: EV, name: 'Ev', status: 'upcoming', sport_id: 'sp', max_teams: 16, created_by: ORG, settings: { v: 1, category: { pairAgeMin: 60 } }, start_date: '2027-03-03', entry_kind: kind, fixtures_generated: false, format: 'knockout', registration_deadline: null, is_parent: false, parent_id: null }],
  tournament_entries: [], tournament_pair_invites: [], tournament_invites: [],
  teams: [{ id: TC, name: 'Caps', sport_id: 'sp', kind: null, deleted_at: null }],
  team_members: [{ id: 'm1', team_id: TC, user_id: CAP, role: 'captain' }, { id: 'm2', team_id: TC, user_id: MATE, role: 'player' }],
  user_sport_profiles: [], follow_relationships: [],
});
let db = mkDb('doubles');
const setDob = (u: string, d: string) => { (db.t('users').find((x: any) => x.id === u) as any).dob = d; };
/** a concurrent profile save of `who`'s own birth date: at the event's entries read (the re-auditor's window), or at the
 *  k-th database call after the request's first birth-date read (any window) */
const race = { who: KID, to: null as string | null, atEntries: false, k: 0, n: 0, seenDob: false, users: 0 };
jest.mock('../utils/supabase', () => ({ get supabase() {
  return new Proxy(db.client, { get: (o: any, key) => (key === 'from' ? (t: string) => {
    if (t === 'users') race.users++;
    if (race.to && race.atEntries && t === 'tournament_entries') { setDob(race.who, race.to); race.to = null; }
    if (race.to && race.k && race.seenDob && ++race.n === race.k) { setDob(race.who, race.to); race.to = null; }
    const b = o.from(t);
    if (t === 'users') { const sel = b.select; b.select = (c?: string, x?: unknown) => { if (String(c ?? '').includes('dob')) race.seenDob = true; return sel(c, x); }; }
    return b;
  } : o[key]) });
} }));
jest.mock('../utils/notify', () => ({ notifyUnlessBlocked: jest.fn(), notifyUser: jest.fn(), notifyUsers: jest.fn(), matchAudienceIds: jest.fn(async () => []), matchFollowerIds: jest.fn(async () => []), allowedRecipients: jest.fn(async () => []), sendPushToUsers: jest.fn() }));
jest.mock('../utils/blocks', () => ({ ...jest.requireActual('../utils/blocks'), isBlockedBetween: jest.fn(async () => false), blockedUserIds: jest.fn(async () => new Set()) }));
jest.mock('../utils/tournamentChat', () => ({ syncTournamentChatMembers: jest.fn(), syncAfterSuccess: jest.fn(), canOpenTournamentChat: jest.fn(async () => false), syncTournamentChatsForTeam: jest.fn() }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: 'badminton' })) }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), isTournamentOrganiser: jest.fn(async (_t: string, u: string) => u === ORG), canManageTournament: jest.fn(async (_t: string, u: string) => u === ORG), logAdminAction: jest.fn() }));
// eslint-disable-next-line import/first
import { addPlayersEntry, createPairInvite, answerPairInvite } from '../controllers/pairEntries.controller';
// eslint-disable-next-line import/first
import { createEntry } from '../controllers/tournaments.controller';
// eslint-disable-next-line import/first
import { answerInvite } from '../controllers/tournamentInvites.controller';
// eslint-disable-next-line import/first
import { fitConfirmed, recordFit, dobPrint } from '../utils/eligibilityLock';

const run = async (fn: any, userId: string, body: object = {}, params: Record<string, string> = { id: EV }) => {
  const r: any = { statusCode: 200, body: null, setHeader: jest.fn(), on: jest.fn(), once: jest.fn() };
  r.status = jest.fn((c: number) => { r.statusCode = c; return r; });
  r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await fn({ userId, params, query: {}, body, headers: {} } as any, r);
  return r;
};
const entries = () => db.t('tournament_entries').filter((e: any) => e.tournament_id === EV);
const fitAsk = (user: string) => db.t('tournament_invites').find((i: any) => i.kind === 'eligibility' && i.user_id === user && i.status === 'pending') as any;
const arm = (who: string, to: string, k: number) => Object.assign(race, { who, to, atEntries: false, k, n: 0, seenDob: false });
const disarm = () => Object.assign(race, { to: null, atEntries: false, k: 0, n: 0, seenDob: false });
beforeEach(disarm);

// The re-auditor's probe (aud4ProbeOrgPairRace), as a regression test.
const scanRace = async (orgDob: string, withRace = true) => {
  db = mkDb('doubles');
  setDob(ORG, orgDob);
  const add = await run(addPlayersEntry, ORG, { user_ids: [ORG, KID] });
  const out: string[] = [`add:${add.statusCode}${add.body?.confirm_fit ? 'cf' : ''}`];
  for (const y of [2004, 2000, 1996, 1992, 1988, 1984]) {
    const ask = fitAsk(KID);
    if (!ask) { out.push(`${y}:noask`); break; }
    setDob(KID, `${y}-01-01`); // she saves Y (adult) ...
    if (withRace) Object.assign(race, { who: KID, to: X, atEntries: true }); // ... and a second save back to X lands mid-check
    const r = await run(answerInvite, KID, {}, { inviteId: ask.id, action: 'accept' });
    disarm();
    setDob(KID, X);
    out.push(`${y}:${r.statusCode}${entries().length ? 'E' : ''}`);
    if (r.statusCode === 200) break;
  }
  return out.join(' ');
};
test('PROBE aud4 organiser in the pair + a mid-check save of her own date: his private age isn’t read (scans equal, and equal to the no-race control)', async () => {
  const a = await scanRace('1990-06-01'); const b = await scanRace('1975-06-01');
  const c = await scanRace('1990-06-01', false);
  expect(a).toBe(b);
  expect(a).toBe(c);
});

/** one try for each of her dates Y, with the save back to `to` landing at the k-th call after the first birth-date read
 *  of the request: every decision is on that first read, so the outcomes never depend on Y — nor on the secret age */
const sweep = async (one: (y: string, k: number) => Promise<string>) => {
  const ys = ['2021-01-01', '2011-01-01', '1996-01-01']; // 5, 15, 30: they split a 36- and a 51-year-old at 60 combined
  const bad: string[] = []; const all: string[] = [];
  for (let k = 1; k <= 60; k++) {
    const outs = [];
    for (const y of ys) outs.push(await one(y, k));
    if (new Set(outs).size !== 1) bad.push(`k=${k}: ${outs.join(' | ')}`);
    all.push(`k=${k}: ${outs.join(' | ')}`);
  }
  return { bad, all };
};
test('a confirm: wherever the save lands after her first read, the outcome never depends on the date she chose', async () => {
  const byAge: string[][] = [];
  for (const orgDob of ['1990-06-01', '1975-06-01']) {
    const { bad, all } = await sweep(async (y, k) => {
      db = mkDb('doubles'); setDob(ORG, orgDob);
      await run(addPlayersEntry, ORG, { user_ids: [ORG, KID] });
      setDob(KID, y); arm(KID, X, k);
      const r = await run(answerInvite, KID, {}, { inviteId: fitAsk(KID).id, action: 'accept' });
      disarm();
      return `${r.statusCode}${entries().length ? 'E' : ''}`;
    });
    expect(bad).toEqual([]);
    byAge.push(all);
  }
  expect(byAge[0]).toEqual(byAge[1]);
});
test('a partner request’s accept: wherever the save lands, the requester’s private age isn’t read against her chosen date', async () => {
  const byAge: string[][] = [];
  for (const parDob of ['1990-06-01', '1975-06-01']) {
    const { bad, all } = await sweep(async (y, k) => {
      db = mkDb('doubles'); setDob(PAR, parDob);
      const sent = await run(createPairInvite, PAR, { invitee_id: KID }); // his record is bound to her date X
      const inv = (db.t('tournament_pair_invites') as any[]).find((i) => i.inviter_id === PAR && i.status === 'pending');
      if (!inv) return `send:${sent.statusCode}`;
      setDob(KID, y); arm(KID, X, k);
      const r = await run(answerPairInvite, KID, {}, { id: EV, inviteId: inv.id, action: 'accept' });
      disarm();
      return `${r.statusCode}${entries().length ? 'E' : ''}`;
    });
    expect(bad).toEqual([]);
    byAge.push(all);
  }
  expect(byAge[0]).toEqual(byAge[1]);
});
test('a team’s entry: the captain moving his own date mid-check doesn’t have his team-mate’s private age read', async () => {
  const byAge: string[][] = [];
  for (const mateDob of ['1990-06-01', '1975-06-01']) {
    const { bad, all } = await sweep(async (y, k) => {
      db = mkDb(null); setDob(MATE, mateDob);
      // the team-mate confirmed this pair with the captain's date X
      db.t('tournament_invites').push({ id: 'aaaaaaaa-aaaa-4aaa-8aaa-0000000000f1', kind: 'eligibility', tournament_id: EV, user_id: MATE, team_id: null, role: null, invited_by: MATE, status: 'accepted', options: { own: dobPrint(EV, MATE, mateDob), pair: [CAP, MATE].sort(), dobs: { [CAP]: dobPrint(EV, CAP, X) } } }); // round 8 B1: her own date too
      setDob(CAP, y); arm(CAP, X, k);
      const r = await run(createEntry, CAP, { team_id: TC });
      disarm();
      return `${r.statusCode}:${r.body?.code ?? ''}${entries().length ? 'E' : ''}`;
    });
    expect(bad).toEqual([]);
    byAge.push(all);
  }
  expect(byAge[0]).toEqual(byAge[1]);
});
// (called loosely typed: the same test runs on the parent, whose functions took no birth dates)
test('fitConfirmed and recordFit read no birth date of their own (they take the caller’s one read)', async () => {
  db = mkDb('doubles');
  const pair = [ORG, KID].sort();
  race.users = 0;
  await (fitConfirmed as any)(EV, [KID], pair, (u: string) => (u === ORG ? '1980-01-01' : X));
  await (recordFit as any)({ id: EV, settings: db.t('tournaments')[0].settings, start_date: '2027-03-03' }, KID, pair, (u: string) => (u === ORG ? '1980-01-01' : X));
  expect(race.users).toBe(0);
  const rec = (db.t('tournament_invites') as any[]).find((i) => i.user_id === KID && i.status === 'accepted');
  expect(rec.options.dobs[ORG]).toBe(dobPrint(EV, ORG, '1980-01-01')); // bound to the values it was given
});

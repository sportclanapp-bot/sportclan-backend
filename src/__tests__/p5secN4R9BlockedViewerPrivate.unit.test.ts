/**
 * Phase 5 security, re-audit round 9 N4 (AD-DOB-N4, decided 15 Dec 2026 by the decision rule — reversible, Dipak to
 * confirm): someone a player BLOCKED (or who blocked her) could still read age verdicts on her "public" date. "Private"
 * was `show_dob !== true` everywhere; a player who shows her date but blocked her captain is "User not found" to him,
 * yet his entry check read her date and named the age verdict — the auditor's probe aud9ProbeBlockedPublicDate:
 *   v27: 200:ok   vs   v37: 200:CATEGORY … Vani is over the age limit   (blocked=true)
 * (An organiser's add, a partner request or a bulk paste across a block is refused before any age check — 403 BLOCKED /
 * hidden — so the paths left were a team's roster, a team tie and the prize suggestions; all go through the helper.)
 * Now a blocked viewer (either way) is someone the date is private from — decided in ONE place (utils/privateAttrs
 * dobPrivacyFor, the round-9 N7 module every such decision goes through): the private words show instead of the age
 * words, the same whatever her date. A failed block read counts every date as private (fails closed).
 */
import { fakeDb } from './helpers/fakeSupabase';

const C = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001';
const V = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000002';
const ORG = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000003';
const T = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000010';
const EV = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000008';
const M = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000020';
const TB = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000011';
let db = fakeDb({});
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/notify', () => ({ notifyUnlessBlocked: jest.fn(), notifyUser: jest.fn(), notifyUsers: jest.fn(async () => undefined), matchAudienceIds: jest.fn(async () => []), matchFollowerIds: jest.fn(async () => []), allowedRecipients: jest.fn(async () => []), sendPushToUsers: jest.fn() }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), isTournamentOrganiser: jest.fn(async (_t: string, u: string) => u === ORG), canManageTournament: jest.fn(async (_t: string, u: string) => u === ORG), logAdminAction: jest.fn() }));
jest.mock('../utils/teamAuth', () => ({ ...jest.requireActual('../utils/teamAuth'), isTeamManager: jest.fn(async (t: string, u: string) => t === T && u === C) }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: 'badminton', is_active: true })) }));
jest.mock('../utils/tournamentChat', () => ({ syncTournamentChatMembers: jest.fn(), syncAfterSuccess: jest.fn(), canOpenTournamentChat: jest.fn(async () => false), syncTournamentChatsForTeam: jest.fn() }));
// eslint-disable-next-line import/first
import { entryCheck, createEntry } from '../controllers/tournaments.controller';
// eslint-disable-next-line import/first
import { getPrizes } from '../controllers/categoryPrizes.controller';
// eslint-disable-next-line import/first
import { setTieLineup } from '../controllers/tieLineup.controller';
// eslint-disable-next-line import/first
import { dobPrivacyFor } from '../utils/privateAttrs';

const run = async (fn: any, userId: string, body: object = {}, params: Record<string, string> = {}) => {
  const r: any = { statusCode: 200, body: null, setHeader: jest.fn(), on: jest.fn(), once: jest.fn() }; r.status = jest.fn((c: number) => { r.statusCode = c; return r; }); r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await fn({ userId, params, query: {}, body, headers: {} } as any, r); return r;
};
type Block = 'none' | 'she-blocked-him' | 'he-blocked-her';
const blocks = (b: Block, me: string, him: string) => (b === 'none' ? [] : b === 'she-blocked-him' ? [{ id: 'b1', blocker_id: me, blocked_id: him }] : [{ id: 'b1', blocker_id: him, blocked_id: me }]);

/** The auditor's probe: captain C's entry check of his team, Vani (shows her date) on it, an under-30 event. */
const entryVerdict = async (vDob: string, b: Block) => {
  db = fakeDb({
    users: [{ id: C, name: 'Cap', gender: 'male', dob: '2001-01-01', show_dob: true }, { id: V, name: 'Vani', gender: 'female', dob: vDob, show_dob: true }],
    user_blocks: blocks(b, V, C),
    teams: [{ id: T, name: 'T', sport_id: 'sp', deleted_at: null }],
    team_members: [{ id: 'm1', team_id: T, user_id: C, role: 'captain' }, { id: 'm2', team_id: T, user_id: V, role: 'player' }],
    tournaments: [{ id: EV, name: 'Ev', status: 'upcoming', sport_id: 'sp', max_teams: 16, created_by: 'zzzzzzzz-zzzz-4zzz-8zzz-000000000000', settings: { v: 1, category: { underAge: 30 } }, start_date: '2027-03-03', entry_kind: 'team', fixtures_generated: false, format: 'knockout', registration_deadline: null, is_parent: false, parent_id: null }],
    tournament_entries: [], tournament_invites: [], user_sport_profiles: [],
  });
  const r = await run(entryCheck, C, { team_ids: [T] }, { id: EV });
  return `${r.statusCode}:${r.body?.teams?.[0]?.code ?? 'ok'}:${r.body?.teams?.[0]?.reason ?? ''}`;
};

test('aud9 B (regression): a captain the player blocked — or who blocked her — reads no age verdict on her "public" date', async () => {
  for (const b of ['she-blocked-him', 'he-blocked-her'] as const) {
    const young = await entryVerdict('2000-01-01', b); const old = await entryVerdict('1990-01-01', b);
    expect(young).toBe(old); // the same answer whatever her date
    expect(old).toBe('200:CONFIRM_FIT:Vani confirms they fit this event when it’s entered.'); // round 10 N10-5: neutral words
  }
  // kept: with no block her shown date is read as before
  expect(await entryVerdict('1990-01-01', 'none')).toMatch(/^200:CATEGORY:/);
  expect(await entryVerdict('2000-01-01', 'none')).toBe('200:ok:');
});

test('the captain\'s own entry of his team (categoryRefusalFor): a team-mate who blocked him reads no verdict either', async () => {
  const enter = async (vDob: string, b: Block) => {
    await entryVerdict(vDob, b); // the same event / team
    const r = await run(createEntry, C, { team_id: T }, { id: EV });
    return `${r.statusCode}:${r.body?.code ?? (r.body?.confirm_fit ? 'confirm' : 'entered')}`;
  };
  for (const b of ['she-blocked-him', 'he-blocked-her'] as const) {
    const young = await enter('2000-01-01', b); const old = await enter('1990-01-01', b);
    expect(young).toBe(old);
    expect(old).not.toMatch(/CATEGORY/);
  }
  expect(await enter('1990-01-01', 'none')).toBe('400:CATEGORY'); // kept
});

/** Prize suggestions (anyone may look): Vani (shows her date) is in an under-30 prize's reach only by her date. */
const prizes = async (vDob: string, b: Block) => {
  const P = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000b11';
  const game = (id: string, round: number, a: string, z: string, w: string) => ({ id, tournament_id: P, round, team_a_id: a, team_b_id: z, winner_team_id: w, status: 'completed', score_summary: {}, voided_at: null, bracket: null, group_label: null });
  db = fakeDb({
    tournaments: [{ id: P, sport_id: 'S-CHESS', format: 'swiss', start_date: '2027-03-03', created_by: ORG, tiebreaker_rules: [], settings: { v: 1, swiss: { rounds: 1, paired: 1 }, prizes: { categories: [{ key: 'u30', name: 'Under 30', who: { underAge: 30 }, prizes: [{ place: 1, label: 'Medal' }] }] } } }],
    tournament_entries: [{ id: 'e1', tournament_id: P, team_id: 'TV', status: 'approved', entered_at: '1' }, { id: 'e2', tournament_id: P, team_id: 'TC', status: 'approved', entered_at: '2' }],
    teams: [{ id: 'TV', name: 'Vani' }, { id: 'TC', name: 'Cap' }],
    team_members: [{ id: 'm1', team_id: 'TV', user_id: V }, { id: 'm2', team_id: 'TC', user_id: C }],
    users: [{ id: V, name: 'Vani', gender: 'female', dob: vDob, show_dob: true }, { id: C, name: 'Cap', gender: 'male', dob: '1960-01-01', show_dob: true }],
    user_blocks: blocks(b, V, C),
    matches: [game('g1', 1, 'TV', 'TC', 'TV')],
  });
  const r = await run(getPrizes, C, {}, { id: P });
  return JSON.stringify(r.body?.suggested ?? r.body);
};

test('prize suggestions: a viewer she blocked (or who blocked her) sees no suggestion made off her "public" date', async () => {
  for (const b of ['she-blocked-him', 'he-blocked-her'] as const) {
    const young = await prizes('2000-01-01', b); const old = await prizes('1990-01-01', b);
    expect(young).toBe(old); // her date suggests nothing to him
    expect(young).not.toMatch(/"name":"Vani"/);
  }
  expect(await prizes('2000-01-01', 'none')).toMatch(/"name":"Vani"/); // kept: no block — her shown date counts
  expect(await prizes('1990-01-01', 'none')).not.toMatch(/"name":"Vani"/);
});

/** Captain C pairs himself with Vani in a team tie's "pairs N+" doubles. */
const tieSet = async (pairAgeMin: number, b: Block) => {
  db = fakeDb({
    teams: [{ id: T, name: 'Lions' }, { id: TB, name: 'Tigers' }],
    team_members: [{ id: 'm1', team_id: T, user_id: C }, { id: 'm2', team_id: T, user_id: V }],
    users: [{ id: C, name: 'Cap', username: 'cap', dob: '1990-01-01', show_dob: true }, { id: V, name: 'Vani', username: 'vani', dob: '2010-03-04', show_dob: true }],
    user_blocks: blocks(b, V, C),
    match_participants: [], match_tie_trumps: [], tournaments: [], tie_fit_asks: [],
    matches: [{ id: M, sport_id: 's-bd', tournament_id: null, status: 'scheduled', rules: { tie: { rubbers: [{ key: 'R1', label: 'Doubles 1', players: 2, pairAgeMin }], win: 'first' } }, team_a_id: T, team_b_id: TB, team_a_name: null, team_b_name: null, umpire_id: null, created_by: C, tie_toss: null }],
  });
  const r = await run(setTieLineup, C, { side: 'A', lineup: { R1: [C, V] } }, { id: M });
  return { seen: JSON.stringify({ s: r.statusCode, b: r.body }), saved: db.t('match_participants').length, asks: db.t('tie_fit_asks').length };
};

test('a team tie: a partner who blocked the setter (or whom he blocked) confirms the pairing herself — no PAIR_AGE off her date', async () => {
  for (const b of ['she-blocked-him', 'he-blocked-her'] as const) {
    const hi = await tieSet(200, b); const lo = await tieSet(20, b);
    expect(hi.seen).toBe(lo.seen);
    expect(hi.seen).not.toMatch(/PAIR_AGE/);
    expect([hi.saved, hi.asks]).toEqual([0, 1]);
  }
  expect((await tieSet(200, 'none')).seen).toMatch(/PAIR_AGE/); // kept: no block — her shown date is read
});

test('the one place: private toward a blocked viewer either way, only toward that viewer; a failed block read counts every date as private', async () => {
  const O = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000099';
  db = fakeDb({ user_blocks: [{ id: 'b1', blocker_id: V, blocked_id: C }, { id: 'b2', blocker_id: O, blocked_id: ORG }] });
  const shown = (id: string) => ({ id, show_dob: true });
  const toC = await dobPrivacyFor([C], [V, O]);
  expect([toC(shown(V)), toC(shown(O)), toC({ id: O, show_dob: false })]).toEqual([true, false, true]);
  const toOrg = await dobPrivacyFor([ORG], [V, O]);
  expect([toOrg(shown(V)), toOrg(shown(O))]).toEqual([false, true]); // he blocked by O
  const toBoth = await dobPrivacyFor([ORG, C], [V, O]);
  expect([toBoth(shown(V)), toBoth(shown(O))]).toEqual([true, true]);
  // a failed read: fails closed
  const broken: any = { select: () => broken, in: () => broken, order: () => broken, range: () => broken, then: (ok: (v: unknown) => unknown) => Promise.resolve(ok({ data: null, error: { code: 'XX000' } })) };
  const from = db.client.from; (db.client as any).from = (t: string) => (t === 'user_blocks' ? broken : from(t));
  const failed = await dobPrivacyFor([C], [O]);
  expect(failed(shown(O))).toBe(true);
});

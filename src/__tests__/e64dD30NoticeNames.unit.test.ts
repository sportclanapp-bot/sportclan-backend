/**
 * E64 decisions D-30 · notices. A match between REGISTERED teams stores no names on its row (team_a_name /
 * team_b_name null — they're attached when read), so every notice built from the stored names fell back:
 * "Your match has been cancelled", "A match you played in was voided", officiating offers "for a match",
 * "A match: play not sent in time", "Team A vs Team B — see who plays each rubber", "null is looking for
 * players", "TBD vs TBD — please come to Court 1". They name the teams now (the shared matchSideNames:
 * one teams read, only when a side needs it); the old words stay only for a side with no name at all.
 */
import { fakeDb } from './helpers/fakeSupabase';

let db = fakeDb({});
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
type Sent = { to: string[]; type: string; title: string; body: string };
const sent: Sent[] = [];
jest.mock('../utils/notify', () => ({
  ...jest.requireActual('../utils/notify'),
  notifyUsers: jest.fn(async (ids: string[], n: any) => { sent.push({ to: [...ids], type: n.type, title: n.title, body: n.body }); }),
  notifyUser: jest.fn(async (n: any) => { sent.push({ to: [n.userId], type: n.type, title: n.title, body: n.body }); }),
  notifyUnlessBlocked: jest.fn(async (_a: string, n: any) => { sent.push({ to: [n.userId], type: n.type, title: n.title, body: n.body }); }),
  matchAudienceIds: jest.fn(async () => ['eeeeeeee-eeee-4eee-8eee-000000000001']),
}));
jest.mock('../utils/teamAuth', () => ({ ...jest.requireActual('../utils/teamAuth'), isTeamManager: jest.fn(async (t: string, u: string) => (t === 'dddddddd-dddd-4ddd-8ddd-000000000001' && u === 'bbbbbbbb-bbbb-4bbb-8bbb-000000000001') || (t === 'dddddddd-dddd-4ddd-8ddd-000000000002' && u === 'bbbbbbbb-bbbb-4bbb-8bbb-000000000004')) }));
jest.mock('../utils/tournamentChat', () => ({ syncTournamentChatMembers: jest.fn(), syncAfterSuccess: jest.fn(), canOpenTournamentChat: jest.fn(async () => false), syncMatchChatMembers: jest.fn(async () => undefined) }));
// eslint-disable-next-line import/first
import { cancelMatch, voidMatch, unvoidMatch, answerUmpireOffer, selfAssignUmpire, setMatchOfficials } from '../controllers/matches.controller';
// eslint-disable-next-line import/first
import { setMatchAssistants } from '../controllers/matchOfficials.controller';
// eslint-disable-next-line import/first
import { recordUnsentPlayForFinalMatch } from '../utils/discrepancy';
// eslint-disable-next-line import/first
import { callToCourt } from '../controllers/courtBoard.controller';
// eslint-disable-next-line import/first
import { setTieLineup } from '../controllers/tieLineup.controller';
// eslint-disable-next-line import/first
import { runSmartMatchNotifications } from '../controllers/features.controller';

const ME = 'bbbbbbbb-bbbb-4bbb-8bbb-000000000001';
const UMP = 'bbbbbbbb-bbbb-4bbb-8bbb-000000000002';
const SCO = 'bbbbbbbb-bbbb-4bbb-8bbb-000000000003';
const PLAYER = 'eeeeeeee-eeee-4eee-8eee-000000000001';
const M = 'cccccccc-cccc-4ccc-8ccc-000000000001';
const T = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001';
const TA = 'dddddddd-dddd-4ddd-8ddd-000000000001'; const TB = 'dddddddd-dddd-4ddd-8ddd-000000000002';
const NAMES = 'Shivajinagar Strikers vs Deccan Daredevils';
const res = () => { const r: any = { statusCode: 200, setHeader: jest.fn(), on: jest.fn(), once: jest.fn() }; r.status = (c: number) => { r.statusCode = c; return r; }; r.json = (b: unknown) => { r.body = b; return r; }; return r; };
const call = async (fn: (q: any, r: any) => Promise<unknown>, body: object = {}, userId = ME, params: object = { id: M }) => {
  const r = res();
  await fn({ userId, params, body, query: {}, headers: { 'x-client-features': 'officiate-offer' }, get: () => undefined, header: () => undefined } as never, r);
  return r;
};
const DONE = new Date(Date.now() - 3600_000).toISOString();
const match = (extra: object = {}) => ({
  id: M, sport_id: 'cr', tournament_id: null, created_by: ME, status: 'scheduled', umpire_id: null, scorer_id: null, umpire_offer_by: null, is_ranked: false, is_open: false,
  team_a_id: TA, team_b_id: TB, team_a_name: null, team_b_name: null, scheduled_at: null, ground_label: null, voided_at: null, round: null, group_label: null, score_summary: {}, winner_team_id: null, completed_at: null, updated_at: DONE, ...extra,
});
function seed(m: object, extra: Record<string, any[]> = {}) {
  db = fakeDb({
    sports: [{ id: 'cr', slug: 'cricket', name: 'Cricket', is_active: true }],
    users: [ME, UMP, SCO, PLAYER].map((id, i) => ({ id, name: ['Rohan', 'Deepak', 'Joseph', 'Ravi'][i], deleted_at: null })),
    user_account_types: [{ user_id: UMP, account_type: 'umpire' }],
    teams: [{ id: TA, name: 'Shivajinagar Strikers' }, { id: TB, name: 'Deccan Daredevils' }],
    matches: [match(m)], match_participants: [], match_officials: [], match_events: [], match_scoring_leases: [], notifications: [], result_discrepancies: [],
    tournaments: [{ id: T, created_by: ME, parent_id: null, name: 'Pune Cup', sport_id: 'cr' }], tournament_organisers: [],
    ...extra,
  });
}
const last = (type: string) => sent.filter((s) => s.type === type).pop();
beforeEach(() => { sent.length = 0; });

test('cancel: "<A> vs <B> has been cancelled", not "Your match"', async () => {
  seed({});
  const r = await call(cancelMatch);
  expect(r.statusCode).toBe(200);
  expect(last('match_cancelled')?.body).toBe(`${NAMES} has been cancelled by the organiser`);
});

test('void and restore: the teams, not "A match you played in"', async () => {
  seed({ status: 'completed', completed_at: DONE });
  const v = await call(voidMatch, { reason: 'Wrong teams entered' });
  expect(v.statusCode).toBe(200);
  await new Promise((ok) => setImmediate(ok));
  expect(last('match_voided')?.body).toContain(NAMES);
  expect(last('match_voided')?.body).not.toContain('A match you played in');
  const u = await call(unvoidMatch, {});
  expect(u.statusCode).toBe(200);
  await new Promise((ok) => setImmediate(ok));
  expect(last('match_restored')?.body).toBe(`${NAMES} counts again.`);
});

test('officiating: an offer, taking it up, declining and accepting name the match', async () => {
  seed({});
  const offer = await call(selfAssignUmpire, {}, UMP);
  expect(offer.statusCode).toBe(200);
  expect(last('match_umpire_offer')?.body).toContain(`for ${NAMES}.`);
  const no = await call(answerUmpireOffer, { accept: false });
  expect(no.statusCode).toBe(200);
  expect(last('match_umpire_offer_declined')?.body).toBe(`Your offer to be the umpire for ${NAMES} was declined.`);
  await call(selfAssignUmpire, {}, UMP);
  const yes = await call(answerUmpireOffer, { accept: true });
  expect(yes.statusCode).toBe(200);
  expect(last('match_official_named')?.body).toContain(`for ${NAMES}`);
});

test('officiating: the creator taking the seat… and an official named / taken off on the sheet', async () => {
  seed({});
  const r = await call(setMatchOfficials, { umpire_id: UMP, scorer_id: SCO });
  expect(r.statusCode).toBe(200);
  expect(sent.filter((s) => s.type === 'match_official_assigned').map((s) => s.body)).toEqual([
    `You’ve been named umpire for ${NAMES}. You can score it in the app.`,
    `You’ve been named scorer for ${NAMES}. You can score it in the app.`,
  ]);
  await call(setMatchOfficials, { umpire_id: null });
  expect(last('match_official_removed')?.body).toBe(`You’ve been taken off as umpire for ${NAMES}. You can’t score it any more.`);
});

test('an assistant official named (third umpire…): the match by its teams', async () => {
  seed({});
  const r = await call(setMatchAssistants, { assignments: [{ role: 'third_umpire', user_id: SCO }] });
  expect(r.statusCode).toBe(200);
  expect(last('match_official_assigned')?.body).toBe(`You’ve been named third umpire for ${NAMES}.`);
});

test('play not sent in time: "<A> vs <B>: play not sent in time", not "A match: …"', async () => {
  seed({ status: 'completed' });
  await recordUnsentPlayForFinalMatch(M, 2);
  expect(last('match_decided')?.title).toBe(`${NAMES}: play not sent in time`);
});

test('a court call: "<A> vs <B> — please come to …", not "TBD vs TBD"', async () => {
  seed({ tournament_id: T });
  const r = await call(callToCourt, { court: 'Court 1' });
  expect(r.statusCode).toBe(200);
  await new Promise((ok) => setImmediate(ok));
  expect(last('match_called')?.body).toBe(`${NAMES} — please come to Court 1.`);
});

test('a side with no name at all keeps the old words', async () => {
  seed({ team_a_id: null, team_b_id: null });
  await call(cancelMatch);
  expect(last('match_cancelled')?.body).toBe('Your match has been cancelled by the organiser');
});

test('typed names: no teams read', async () => {
  seed({ team_a_id: null, team_b_id: null, team_a_name: 'Camp XI', team_b_name: 'Hill Boys' });
  const from = jest.spyOn(db.client, 'from');
  await call(cancelMatch);
  expect(last('match_cancelled')?.body).toBe('Camp XI vs Hill Boys has been cancelled by the organiser');
  expect(from.mock.calls.filter((c) => c[0] === 'teams')).toEqual([]);
});

test('a team tie: "<A> vs <B> — see who plays each rubber", not "Team A vs Team B"', async () => {
  const CAP_B = 'bbbbbbbb-bbbb-4bbb-8bbb-000000000004';
  const A = [1, 2, 3, 4, 5].map((n) => `a${n}`); const B = [1, 2, 3, 4, 5].map((n) => `b${n}`);
  seed({ sport_id: 'bd', tournament_id: T, rules: { bestOf: 3, target: 21, cap: 30, rubbers: 5 } }, {
    sports: [{ id: 'bd', slug: 'badminton', name: 'Badminton', is_active: true }],
    team_members: [...[ME, ...A].map((u) => ({ team_id: TA, user_id: u })), ...[CAP_B, ...B].map((u) => ({ team_id: TB, user_id: u }))],
  });
  const order = (x: string[]) => ({ S1: [x[0]], D1: [x[1], x[2]], S2: [x[3]], D2: [x[0], x[4]], S3: [x[4]] });
  expect((await call(setTieLineup, { side: 'A', lineup: order(A) })).statusCode).toBe(200);
  const r = await call(setTieLineup, { side: 'B', lineup: order(B) }, CAP_B);
  expect(r.body).toMatchObject({ ok: true, both_in: true });
  expect(last('tie_lineup')?.body).toBe(`${NAMES} — see who plays each rubber.`);
});

test('smart match: "<team> is looking for players", not "null is looking for players"', async () => {
  const CITY = 'ffffffff-ffff-4fff-8fff-000000000001';
  // Today's open match (the job looks at the IST calendar day): an hour from now, or a minute before IST midnight
  // when that's nearer — E64 final item f: "+1 h" was tomorrow from 23:00 IST and this failed every night then.
  const IST = 19_800_000;
  const istMidnight = Math.floor((Date.now() + IST) / 86400_000 + 1) * 86400_000 - IST;
  const at = new Date(Math.min(Date.now() + 3600_000, istMidnight - 60_000)).toISOString();
  const old = new Date(Date.now() - 5 * 86400_000).toISOString();
  seed({ is_open: true, players_needed: 3, city_id: CITY, scheduled_at: at, venue: 'Baner ground', team_b_id: null }, { notification_sends: [] });
  db.t('users').push({ id: 'ffffffff-ffff-4fff-8fff-000000000009', name: 'Asha', city_id: CITY, last_active_at: old, deleted_at: null, notification_preferences: {} });
  const out = await runSmartMatchNotifications();
  expect(out.sent).toBeGreaterThan(0);
  const n = db.t('notifications').find((x) => x.type === 'smart_match');
  expect(n?.body).toBe('🎮 Shivajinagar Strikers is looking for players at Baner ground');
});

test('a bracket placeholder stays as stored ("Lions vs TBD"), as these lines always showed it', async () => {
  seed({ tournament_id: T, team_b_id: null, team_a_name: 'Lions', team_b_name: 'TBD' });
  await recordUnsentPlayForFinalMatch(M, 1);
  expect(last('match_decided')?.title).toBe('Lions vs TBD: play not sent in time');
});

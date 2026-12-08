/**
 * E64 decisions D-29.3 (L3 G7 F-023-3): a team's followers got the team's own "Through to the …" words —
 * "Your Semi-final opponent · …", "… We'll tell you when your opponent is decided." — though they have no
 * opponent; and someone following both sides of one fixture got two notices about it (one per team), as did a
 * member of one side who follows the other. Followers now get one third-person copy per fixture
 * ("Hadapsar Hawks through to the Semi-final · Pune Cup"); members keep their words.
 */
import { fakeDb } from './helpers/fakeSupabase';

let db = fakeDb({});
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
const fanned: Array<{ ids: string[]; type: string; title: string; body: string; data?: Record<string, string> }> = [];
const single: Array<{ userId: string; type: string; body: string }> = [];
jest.mock('../utils/notify', () => ({
  ...jest.requireActual('../utils/notify'),
  notifyUsers: jest.fn(async (ids: string[], n: any) => { fanned.push({ ids: [...ids].sort(), ...n }); }),
  notifyUser: jest.fn(async (n: any) => { single.push(n); }),
  notifyUnlessBlocked: jest.fn(async (_a: string, n: any) => { single.push(n); }),
  matchAudienceIds: jest.fn(async () => []),
}));
jest.mock('../utils/tournamentChat', () => ({ syncTournamentChatMembers: jest.fn(), syncAfterSuccess: jest.fn(), canOpenTournamentChat: jest.fn(async () => false) }));
// eslint-disable-next-line import/first
import * as ctrl from '../controllers/tournaments.controller';

const { advanceTournamentWinner } = ctrl;
const T = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001';
const ORG = 'bbbbbbbb-bbbb-4bbb-8bbb-000000000001';
const NAMES = ['Hadapsar Hawks', 'Gultekdi Gunners', 'JM Road Jaguars', 'Undri United', 'Lonavala Lions', 'Baner Blasters', 'Kothrud Kings', 'Aundh Avengers'];
const team = (i: number) => `dddddddd-dddd-4ddd-8ddd-00000000000${i}`;
const cap = (i: number) => `eeeeeeee-eeee-4eee-8eee-00000000000${i}`;
const ply = (i: number) => `ffffffff-ffff-4fff-8fff-00000000000${i}`;
// QF (round 1) q0..q3 → SF (round 2) s0, s1 → final (round 3) f
const id = (k: string) => `cccccccc-cccc-4ccc-8ccc-${k.padStart(12, '0')}`;
const SF_AT = '2026-12-06T11:50:00.000Z'; // Sun 6 Dec, 5:20 pm IST
const row = (k: string, round: number, matchNo: number, a: number | null, b: number | null, next: string | null, slot: 'A' | 'B' | null, extra: object = {}) => ({
  id: id(k), tournament_id: T, sport_id: 'cr', status: 'scheduled', round, match_no: matchNo, group_label: null, bracket: null, third_place: false, voided_at: null,
  team_a_id: a == null ? null : team(a), team_b_id: b == null ? null : team(b),
  team_a_name: a == null ? 'TBD' : NAMES[a], team_b_name: b == null ? 'TBD' : NAMES[b],
  next_match_id: next ? id(next) : null, next_slot: slot, winner_team_id: null, scheduled_at: null, ground_label: null, created_by: ORG, umpire_id: null, scorer_id: null, is_ranked: true, ...extra,
});
beforeEach(() => {
  fanned.length = 0; single.length = 0;
  db = fakeDb({
    sports: [{ id: 'cr', slug: 'cricket' }],
    users: [{ id: ORG, deleted_at: null }],
    tournaments: [{ id: T, name: 'Pune Cup', format: 'knockout', settings: { v: 1 }, status: 'live', created_by: ORG, sport_id: 'cr', entry_kind: 'team' }],
    team_members: NAMES.flatMap((_, i) => [{ team_id: team(i), user_id: cap(i), role: 'captain' }, { team_id: team(i), user_id: ply(i), role: 'player' }]),
    tournament_entries: NAMES.map((_, i) => ({ tournament_id: T, team_id: team(i), status: 'approved' })),
    matches: [
      row('q0', 1, 0, 0, 1, 's0', 'A'), row('q1', 1, 1, 2, 3, 's0', 'B'), row('q2', 1, 2, 4, 5, 's1', 'A'), row('q3', 1, 3, 6, null, 's1', 'B'),
      row('s0', 2, 0, null, null, 'f', 'A', { scheduled_at: SF_AT, ground_label: 'Baner 1' }), row('s1', 2, 1, null, null, 'f', 'B'),
      row('f', 3, 0, null, null, null, null),
    ],
  });
});
const win = async (k: string, winner: number) => {
  const m = db.tables.matches.find((x: any) => x.id === id(k))!;
  Object.assign(m, { status: 'completed', winner_team_id: team(winner) });
  await advanceTournamentWinner(id(k));
};
const next = () => fanned.filter((f) => f.type === 'match_next_round');

const FAN = 'abababab-abab-4bab-8bab-000000000001'; const FAN2 = 'abababab-abab-4bab-8bab-000000000002';
const follow = (teamI: number, user: string) => db.t('team_followers').push({ id: `f-${teamI}-${user}`, team_id: team(teamI), user_id: user, unfollowed_at: null });
const toFollowers = () => next().filter((n) => n.ids.includes(FAN) || n.ids.includes(FAN2));

test('the first through: a follower gets a third-person copy (no "your", no "we\'ll tell you"); members keep theirs', async () => {
  db.t('users').push({ id: FAN, deleted_at: null });
  follow(0, FAN);
  await win('q0', 0);
  expect(next()[0]).toMatchObject({ ids: [cap(0), ply(0)].sort(), title: 'Through to the Semi-final · Pune Cup', body: expect.stringMatching(/We’ll tell you when your opponent is decided\.$/) });
  expect(toFollowers()).toEqual([expect.objectContaining({
    ids: [FAN],
    title: 'Hadapsar Hawks through to the Semi-final · Pune Cup',
    body: 'Hadapsar Hawks v the winner of JM Road Jaguars v Undri United · Sun 6 Dec · 5:20 pm · Baner 1.',
  })]);
});

test('the second through: a follower of the waiting team is not told "Your … opponent"', async () => {
  await win('q0', 0);
  fanned.length = 0;
  db.t('users').push({ id: FAN, deleted_at: null });
  follow(0, FAN);
  await win('q1', 3);
  const f = toFollowers();
  expect(f).toHaveLength(1);
  expect(f[0]!.title).toBe('Undri United through to the Semi-final · Pune Cup');
  expect(f[0]!.body).toBe('Undri United v Hadapsar Hawks · Sun 6 Dec · 5:20 pm · Baner 1.');
  expect(f[0]!.title).not.toMatch(/your/i);
});

test('following both sides of the fixture: one notice, not two', async () => {
  await win('q0', 0);
  fanned.length = 0;
  db.t('users').push({ id: FAN, deleted_at: null });
  follow(0, FAN); follow(3, FAN);
  await win('q1', 3);
  const mine = next().filter((n) => n.ids.includes(FAN));
  expect(mine).toHaveLength(1);
  expect(mine[0]!.ids.filter((x) => x === FAN)).toHaveLength(1);
});

test('a member of one side who follows the other: only the member\'s notice', async () => {
  await win('q0', 0);
  fanned.length = 0;
  follow(3, ply(0)); // a Hadapsar Hawks player follows Undri United
  await win('q1', 3);
  const mine = next().filter((n) => n.ids.includes(ply(0)));
  expect(mine).toHaveLength(1);
  expect(mine[0]!.title).toBe('Your Semi-final opponent · Pune Cup');
});

// Voided-live (b) · VL-P24 / 085 / 086.
test('VL-P24: a voided next match gets no "through to" notice', async () => {
  db.tables.matches.find((x: any) => x.id === id('s0'))!.voided_at = '2026-12-08T06:00:00Z';
  await win('q0', 0);
  expect(next()).toEqual([]);
});
test('VL-085: a voided row in a later round does not change the round’s name (still the Semi-final)', async () => {
  db.tables.matches.push(row('x4', 4, 0, null, null, null, null, { voided_at: '2026-12-08T06:00:00Z' }));
  await win('q0', 0);
  expect(next()[0]!.title).toBe('Through to the Semi-final · Pune Cup');
});
test('VL-086: a voided feeder of the other place is not named as the opponent-to-be', async () => {
  db.t('users').push({ id: FAN, deleted_at: null });
  follow(0, FAN);
  db.tables.matches.find((x: any) => x.id === id('q1'))!.voided_at = '2026-12-08T06:00:00Z';
  await win('q0', 0);
  expect(toFollowers()[0]!.body).toBe('Hadapsar Hawks v an opponent still to be decided · Sun 6 Dec · 5:20 pm · Baner 1.');
});

// Voided-live (b) · VL-087 / 088: the champion, crowned when the third-place match ends, is the final's winner —
// never a voided row's (a plain knockout, and a knockout drawn as bracket 'ko').
const crownAfterThird = async (bracket: string | null) => {
  for (const x of db.tables.matches as any[]) Object.assign(x, { status: 'completed', bracket, winner_team_id: x.winner_team_id ?? x.team_a_id ?? team(0) });
  Object.assign(db.tables.matches.find((x: any) => x.id === id('f'))!, { team_a_id: team(0), team_b_id: team(4), team_a_name: NAMES[0], team_b_name: NAMES[4], winner_team_id: team(0) });
  db.tables.matches.push(row('x4', 4, 0, 5, 6, null, null, { status: 'completed', bracket, winner_team_id: team(5), voided_at: '2026-12-08T06:00:00Z' }));
  db.tables.matches.push(row('t3', 3, 1, 2, 6, null, null, { third_place: true, bracket }));
  await win('t3', 2);
  expect(db.t('tournaments')[0]!.champion_team_id).toBe(team(0));
};
test('VL-087: a voided last-round row is not the final (plain knockout)', async () => { await crownAfterThird(null); });
test('VL-088: a voided last-round row is not the final (bracket ko)', async () => { await crownAfterThird('ko'); });

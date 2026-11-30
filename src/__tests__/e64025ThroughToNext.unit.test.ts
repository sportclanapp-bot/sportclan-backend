/**
 * E64-025 · after a knockout win nobody was told their next opponent, time and
 * ground. Now the winning team's players (and captain) get "Through to the
 * Semi-final · …" with the opponent (or whose winner it'll be), the time and the
 * ground; when the second team arrives, the team waiting hears its opponent too.
 * Not for a bye, not for the final's winner (the champion notice covers it).
 * Officials' "You've been named umpire for X vs Y" carries the time and ground.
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
// eslint-disable-next-line import/first
import { setMatchOfficials } from '../controllers/matches.controller';

const { advanceTournamentWinner } = ctrl;
const knockoutRoundWords = (fromEnd: number, round: number): string => (ctrl as unknown as Record<string, (a: number, b: number) => string>).knockoutRoundWords(fromEnd, round);
const T = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001';
const ORG = 'bbbbbbbb-bbbb-4bbb-8bbb-000000000001';
const UMP = 'bbbbbbbb-bbbb-4bbb-8bbb-000000000002';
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
    users: [{ id: ORG, deleted_at: null }, { id: UMP, deleted_at: null }],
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

describe('E64-025 · through to the next round', () => {
  test('the first through: its players and captain hear the round, whose winner they meet, when and where', async () => {
    await win('q0', 0);
    expect(next()).toHaveLength(1);
    expect(next()[0]).toMatchObject({
      ids: [cap(0), ply(0)].sort(),
      title: 'Through to the Semi-final · Pune Cup',
      body: 'Hadapsar Hawks v the winner of JM Road Jaguars v Undri United · Sun 6 Dec · 5:20 pm · Baner 1. We’ll tell you when your opponent is decided.',
      data: { tournamentId: T, matchId: id('s0') },
    });
  });

  test('(E64-023) the team’s followers hear it too — a follower who is also a member only once', async () => {
    const FAN = 'abababab-abab-4bab-8bab-000000000001';
    db.t('users').push({ id: FAN, deleted_at: null });
    db.t('team_followers').push({ team_id: team(0), user_id: FAN, unfollowed_at: null }, { team_id: team(0), user_id: ply(0), unfollowed_at: null });
    await win('q0', 0);
    const sends = next();
    expect(sends).toHaveLength(2);
    expect(sends[0]!.ids).toEqual([cap(0), ply(0)].sort());
    // E64 decisions D-29.3: a follower's copy is in the third person (the team's own words are the members').
    expect(sends[1]).toMatchObject({ ids: [FAN], title: 'Hadapsar Hawks through to the Semi-final · Pune Cup' });
  });

  test('the second through: it hears its opponent, and the team waiting hears it too', async () => {
    await win('q0', 0);
    fanned.length = 0;
    await win('q1', 3);
    expect(next().map((n) => [n.ids, n.title, n.body])).toEqual([
      [[cap(3), ply(3)].sort(), 'Through to the Semi-final · Pune Cup', 'Undri United v Hadapsar Hawks · Sun 6 Dec · 5:20 pm · Baner 1.'],
      [[cap(0), ply(0)].sort(), 'Your Semi-final opponent · Pune Cup', 'Hadapsar Hawks v Undri United · Sun 6 Dec · 5:20 pm · Baner 1.'],
    ]);
  });

  test('a match with no time or ground set: just the opponent', async () => {
    await win('q2', 4);
    expect(next()[0]!.body).toBe('Lonavala Lions v an opponent still to be decided. We’ll tell you when your opponent is decided.');
  });

  test('a bye’s winner isn’t told (it didn’t play)', async () => {
    await win('q3', 6);
    expect(next()).toEqual([]);
  });

  test('a semi-final win: "Through to the Final"; the final’s winner gets none', async () => {
    await win('q0', 0); await win('q1', 3);
    fanned.length = 0;
    await win('s0', 0);
    expect(next()[0]!.title).toBe('Through to the Final · Pune Cup');
    db.tables.matches.find((x: any) => x.id === id('f'))!.team_b_id = team(4);
    db.tables.matches.find((x: any) => x.id === id('f'))!.team_b_name = NAMES[4];
    fanned.length = 0;
    await win('f', 0);
    expect(next()).toEqual([]);
  });

  test('the same result recorded again tells nobody twice', async () => {
    await win('q0', 0);
    fanned.length = 0;
    await advanceTournamentWinner(id('q0'));
    expect(next()).toEqual([]);
  });

  test.each([[0, 'Final'], [1, 'Semi-final'], [2, 'Quarter-final'], [3, 'Round of 16'], [5, 'Round of 64']])('round words: %i from the end → %s', (fromEnd, words) => {
    expect(knockoutRoundWords(fromEnd, 1)).toBe(words);
  });
});

describe('E64-025 · officials are told when and where', () => {
  test('"You’ve been named umpire for … on Sun 6 Dec · 5:20 pm · Baner 1"', async () => {
    const s0 = db.tables.matches.find((x: any) => x.id === id('s0'))!;
    Object.assign(s0, { team_a_id: team(0), team_a_name: NAMES[0], team_b_id: team(3), team_b_name: NAMES[3] });
    const r: any = { statusCode: 200 }; r.status = (c: number) => { r.statusCode = c; return r; }; r.json = (b: unknown) => { r.body = b; return r; };
    await setMatchOfficials({ userId: ORG, params: { id: id('s0') }, body: { umpire_id: UMP }, header: () => undefined } as any, r);
    expect(r.statusCode).toBe(200);
    expect(single.find((n) => n.userId === UMP)!.body).toBe('You’ve been named umpire for Hadapsar Hawks vs Undri United on Sun 6 Dec · 5:20 pm · Baner 1. You can score it in the app.');
  });
});

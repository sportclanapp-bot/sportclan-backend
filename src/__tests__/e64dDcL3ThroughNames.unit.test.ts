/**
 * E64 decisions · L3 DC-5: the followers' "through to" copy said "A team through to the Semi-final" when the
 * winner's match stored no names (registered teams: the slot then reads "Winner"), and "… v an opponent still
 * to be decided" when the opponent's slot was filled but its name not stored. The names are looked up now
 * (the registered teams'); "A team" / "still to be decided" only when there's really nothing to name.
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

const FAN = 'abababab-abab-4bab-8bab-000000000001';
const teamsTable = () => db.t('teams').push(...NAMES.map((n, i) => ({ id: team(i), name: n })));
const toFan = () => next().filter((n) => n.ids.includes(FAN));

test('a winner whose match stored no names: the followers\' copy names the team, not "A team"', async () => {
  teamsTable();
  db.t('users').push({ id: FAN, deleted_at: null });
  db.t('team_followers').push({ id: 'f1', team_id: team(0), user_id: FAN, unfollowed_at: null });
  Object.assign(db.tables.matches.find((x: any) => x.id === id('q0'))!, { team_a_name: null, team_b_name: null });
  await win('q0', 0);
  expect(toFan()[0]?.title).toBe('Hadapsar Hawks through to the Semi-final · Pune Cup');
});

test('the opponent\'s slot is filled but its name not stored: the followers\' copy names it', async () => {
  teamsTable();
  db.t('users').push({ id: FAN, deleted_at: null });
  db.t('team_followers').push({ id: 'f1', team_id: team(0), user_id: FAN, unfollowed_at: null });
  Object.assign(db.tables.matches.find((x: any) => x.id === id('s0'))!, { team_b_id: team(3), team_b_name: null });
  await win('q0', 0);
  expect(toFan()[0]?.body).toBe('Hadapsar Hawks v Undri United · Sun 6 Dec · 5:20 pm · Baner 1.');
});

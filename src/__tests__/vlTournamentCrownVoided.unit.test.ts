/**
 * Voided-live (b) · VL-079 / 081 / 082 / 083 / 084: a voided match decides no table champion (shown or crowned),
 * is not a Swiss game, doesn't push the play-offs' times, and doesn't make a Swiss knockout be drawn again.
 */
import { fakeDb } from './helpers/fakeSupabase';

const V = '2026-12-08T06:00:00Z';
const id = (n: number) => `c4c4c4c4-c4c4-4c4c-8c4c-${String(n).padStart(12, '0')}`;
const T = id(1); const ORG = id(2); const A = id(10); const B = id(11); const C = id(12); const D = id(13);
let db = fakeDb();
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/notify', () => ({ ...jest.requireActual('../utils/notify'), notifyUser: jest.fn(), notifyUsers: jest.fn(async () => undefined), notifyUnlessBlocked: jest.fn(), matchAudienceIds: jest.fn(async () => []) }));
jest.mock('../utils/tournamentChat', () => ({ syncTournamentChatMembers: jest.fn(), syncAfterSuccess: jest.fn(), canOpenTournamentChat: jest.fn() }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ id: 's-fb', slug: 'football' })) }));
// eslint-disable-next-line import/first
import { championOf, crownLeagueChampion, swissContext, seedPlayoffs, walkoverOnWithdraw } from '../controllers/tournaments.controller';

const m = (n: number, a: string, b: string | null, o: Record<string, unknown> = {}) => ({ id: id(100 + n), tournament_id: T, team_a_id: a, team_b_id: b, team_a_name: a, team_b_name: b ?? 'BYE',
  status: 'completed', winner_team_id: a, voided_at: null, score_summary: { A: { score: 1 }, B: { score: 0 } }, overs: null, round: 1, match_no: n, group_label: null, bracket: null, next_match_id: null, scheduled_at: '2026-12-01T04:30:00.000Z', ...o });
const seed = (format: string, matches: Record<string, unknown>[], settings: Record<string, unknown> = {}, teamIds = [A, B]) => {
  db = fakeDb({
    tournaments: [{ id: T, name: 'Cup', format, status: 'live', created_by: ORG, parent_id: null, sport_id: 's-fb', settings: { v: 1, ...settings }, tiebreaker_rules: [], champion_team_id: null, match_rules: null, entry_kind: 'team', match_duration_minutes: 60, buffer_minutes: 10 }],
    sports: [{ id: 's-fb', slug: 'football' }], tournament_organisers: [], tournament_changes: [], team_members: [],
    tournament_entries: teamIds.map((t) => ({ tournament_id: T, team_id: t, status: 'approved', seed: null, entered_at: null, club: null, team: { id: t, name: t, short_name: null } })),
    teams: teamIds.map((t) => ({ id: t, name: t })),
    matches,
  });
};
// A beat B; B beat A twice, both voided.
const league = () => [m(1, A, B), m(2, B, A, { voided_at: V }), m(3, B, A, { voided_at: V })];

test('VL-079: the table champion shown is from the results that count', async () => {
  seed('round_robin', league());
  expect((await championOf(T))?.id).toBe(A);
});
test('VL-081: the league is crowned from the results that count', async () => {
  seed('round_robin', league());
  await crownLeagueChampion(T);
  expect(db.t('tournaments')[0]!.champion_team_id).toBe(A);
});
test('VL-082: a voided Swiss game is not one of the Swiss games', async () => {
  seed('swiss', league(), { swiss: { rounds: 3 } });
  const ctx = await swissContext(T);
  expect(ctx!.ms.map((x) => x.id)).toEqual([id(101)]);
});
test('VL-083: a voided fixture timed far ahead does not push the play-offs back', async () => {
  seed('league', [m(1, A, B), m(2, B, A, { voided_at: V, status: 'live', scheduled_at: '2030-06-01T04:30:00.000Z' })], {}, [A, B, C, D]);
  await seedPlayoffs(T, [A, B, C, D], { [A]: 'A', [B]: 'B', [C]: 'C', [D]: 'D' });
  const made = db.t('matches').filter((x) => x.bracket === 'ko');
  expect(made.length).toBeGreaterThan(0);
  expect(made.every((x) => Date.parse(x.scheduled_at) < Date.parse('2030-01-01T00:00:00Z'))).toBe(true);
});
test('VL-084: a player whose only knockout row is a voided bye leaves; the Swiss knockout is not drawn again', async () => {
  seed('swiss', [
    m(1, A, B), m(2, C, D),
    m(3, A, null, { bracket: 'ko', status: 'scheduled', winner_team_id: null, voided_at: V, score_summary: {} }),
    m(4, B, C, { bracket: 'ko', status: 'scheduled', winner_team_id: null, score_summary: {} }),
  ], { swiss: { rounds: 1, koDrawn: true } }, [A, B, C, D]);
  await walkoverOnWithdraw(T, A);
  expect(db.t('matches').filter((x) => x.bracket === 'ko').map((x) => x.id).sort()).toEqual([id(103), id(104)]);
  expect((db.t('tournaments')[0]!.settings as any).swiss.koDrawn).toBe(true);
});

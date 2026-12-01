/**
 * E64 decisions D-29.4 (L3 G7 F-028-1): every profile open recomputed the leader boards of every completed
 * tournament the player's teams ever entered (GET /users/:id/honours → awards). The computed award winners are
 * now worked out once, when the tournament completes, and stored on it (settings.computed_awards); a profile
 * reads them. A completed tournament with nothing stored (completed before this) is worked out once per process
 * and kept by id — never on every view, and its row isn't rewritten.
 */
import { fakeDb } from './helpers/fakeSupabase';

let db = fakeDb({});
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/notify', () => ({
  ...jest.requireActual('../utils/notify'),
  notifyUsers: jest.fn(async () => undefined), notifyUser: jest.fn(async () => undefined), notifyUnlessBlocked: jest.fn(async () => undefined), matchAudienceIds: jest.fn(async () => []),
}));
jest.mock('../utils/tournamentChat', () => ({ syncTournamentChatMembers: jest.fn(), syncAfterSuccess: jest.fn(), canOpenTournamentChat: jest.fn(async () => false) }));
const ANIKET = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const boards = [
  { stat: 'player_of_tournament', rows: [{ user_id: ANIKET, name: 'Aniket Pawar', team_name: 'Undri United', value: 159 }] },
  { stat: 'runs', rows: [{ user_id: OTHER, name: 'Manav Sawant', team_name: null, value: 154 }] },
];
const mockLoad = jest.fn(async (_id: string) => ({ slug: 'cricket', boards, played: [], teamMap: new Map(), topWins: [], performers: [], leaders: null }));
jest.mock('../controllers/features.controller', () => ({ ...jest.requireActual('../controllers/features.controller'), loadLeaders: (id: string) => mockLoad(id) }));
// eslint-disable-next-line import/first
import { advanceTournamentWinner } from '../controllers/tournaments.controller';
// eslint-disable-next-line import/first
import * as honours from '../controllers/honours.controller';

const { awardHonoursOfUser } = honours;
// Read loosely, so this file still runs (and fails on what it checks) against the code before D-29.4.
const forgetComputedAwards = () => (honours as unknown as { forgetComputedAwards?: () => void }).forgetComputedAwards?.();

const T = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001'; const ORG = 'bbbbbbbb-bbbb-4bbb-8bbb-000000000001';
const OLD = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000002'; const NEWER = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000003';
const TA = 'dddddddd-dddd-4ddd-8ddd-000000000001'; const TB = 'dddddddd-dddd-4ddd-8ddd-000000000002';
const F = 'cccccccc-cccc-4ccc-8ccc-000000000001';
beforeEach(() => {
  forgetComputedAwards(); mockLoad.mockClear();
  db = fakeDb({
    sports: [{ id: 'cr', slug: 'cricket' }],
    users: [{ id: ORG, deleted_at: null }, { id: ANIKET, deleted_at: null }],
    tournaments: [{ id: T, name: 'Pune Cup', format: 'knockout', settings: { v: 1, awards: [{ title: 'Man of the Series', user_id: ANIKET }] }, status: 'live', created_by: ORG, sport_id: 'cr', entry_kind: 'team', is_parent: false, end_date: '2026-12-08' }],
    team_members: [{ id: 'm1', team_id: TA, user_id: ANIKET, role: 'player' }],
    tournament_entries: [{ id: 'e1', tournament_id: T, team_id: TA, status: 'approved' }, { id: 'e2', tournament_id: T, team_id: TB, status: 'approved' }],
    tournament_squads: [],
    matches: [{ id: F, tournament_id: T, sport_id: 'cr', status: 'completed', round: 1, match_no: 0, group_label: null, bracket: null, third_place: false, voided_at: null, team_a_id: TA, team_b_id: TB, team_a_name: 'Undri United', team_b_name: 'Baner Bulls', next_match_id: null, next_slot: null, winner_team_id: TA, created_by: ORG }],
  });
});

test('crowning the champion stores the computed award winners on the tournament (its settings kept)', async () => {
  await advanceTournamentWinner(F);
  const t = db.t('tournaments')[0]!;
  expect(t.status).toBe('completed');
  expect(t.settings.awards).toEqual([{ title: 'Man of the Series', user_id: ANIKET }]);
  expect(t.settings.v).toBe(1);
  expect(t.settings.computed_awards.list).toEqual([
    { title: 'Player of the tournament', value: '159 pts', user_ids: [ANIKET] },
    { title: 'Most runs', value: '154 runs', user_ids: [OTHER] },
  ]);
});

test('a profile reads the stored awards: no leader boards worked out', async () => {
  await advanceTournamentWinner(F);
  mockLoad.mockClear(); forgetComputedAwards();
  const a = await awardHonoursOfUser(ANIKET);
  expect(a.map((x) => [x.title, x.computed])).toEqual([['Player of the tournament', true], ['Man of the Series', false]]);
  expect(mockLoad).not.toHaveBeenCalled();
});

test('a completed tournament with nothing stored: worked out once, however many views; its row not rewritten', async () => {
  db.t('tournaments').push(
    { id: OLD, name: 'Old Cup', status: 'completed', settings: { v: 1 }, is_parent: false, end_date: '2025-05-01' },
    { id: NEWER, name: 'Winter Cup', status: 'completed', settings: { v: 1 }, is_parent: false, end_date: '2025-12-01' },
  );
  db.t('tournament_entries').push({ id: 'e3', tournament_id: OLD, team_id: TA, status: 'approved' }, { id: 'e4', tournament_id: NEWER, team_id: TA, status: 'approved' });
  for (let i = 0; i < 3; i++) expect((await awardHonoursOfUser(ANIKET)).filter((x) => x.computed).map((x) => x.tournament_name)).toEqual(['Winter Cup', 'Old Cup']);
  expect(mockLoad.mock.calls.map((c) => c[0]).sort()).toEqual([OLD, NEWER].sort());
  expect(db.log.filter((l) => l.table === 'tournaments' && l.op === 'update')).toEqual([]);
});

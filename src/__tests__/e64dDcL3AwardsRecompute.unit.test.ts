/**
 * E64 decisions · L3 DC-1: the computed awards stored when a tournament completes went stale when its results
 * changed afterwards — a match voided or restored inside the 7-day window, a result corrected or decided — and
 * the profile kept "Most runs · 154 runs" for someone the tournament page no longer named. They are worked out
 * again on each such change (recrownAfterVoidChange, advanceTournamentWinner on a completed tournament), and
 * the in-memory copy for that tournament is dropped.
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
const MANAV = '22222222-2222-4222-8222-222222222222';
let mockTop = ANIKET;
const mockLoad = jest.fn(async (_id: string) => ({ slug: 'cricket', boards: [{ stat: 'runs', rows: [{ user_id: mockTop, name: 'X', team_name: null, value: mockTop === ANIKET ? 154 : 120 }] }], played: [], teamMap: new Map(), topWins: [], performers: [], leaders: null }));
jest.mock('../controllers/features.controller', () => ({ ...jest.requireActual('../controllers/features.controller'), loadLeaders: (id: string) => mockLoad(id) }));
// eslint-disable-next-line import/first
import { recrownAfterVoidChange, advanceTournamentWinner } from '../controllers/tournaments.controller';
// eslint-disable-next-line import/first
import * as honours from '../controllers/honours.controller';

const forget = () => (honours as unknown as { forgetComputedAwards?: () => void }).forgetComputedAwards?.();
const T = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001'; const ORG = 'bbbbbbbb-bbbb-4bbb-8bbb-000000000001';
const TA = 'dddddddd-dddd-4ddd-8ddd-000000000001'; const TB = 'dddddddd-dddd-4ddd-8ddd-000000000002';
const G = 'cccccccc-cccc-4ccc-8ccc-000000000001';
const stale = { at: '2026-11-01T00:00:00.000Z', list: [{ title: 'Most runs', value: '154 runs', user_ids: [ANIKET] }] };
function seed(settings: object) {
  db = fakeDb({
    sports: [{ id: 'cr', slug: 'cricket' }],
    users: [{ id: ORG, deleted_at: null }, { id: ANIKET, deleted_at: null }, { id: MANAV, deleted_at: null }],
    tournaments: [{ id: T, name: 'Pune League', format: 'league', status: 'completed', champion_team_id: TA, settings, created_by: ORG, sport_id: 'cr', entry_kind: 'team', is_parent: false, end_date: '2026-11-20', tiebreaker_rules: [] }],
    tournament_squads: [MANAV, ANIKET].map((u, i) => ({ id: `sq${i}`, tournament_id: T, team_id: TA, user_id: u, removed_at: null })),
    team_members: [], tournament_entries: [{ id: 'e1', tournament_id: T, team_id: TA, status: 'approved' }, { id: 'e2', tournament_id: T, team_id: TB, status: 'approved' }],
    matches: [{ id: G, tournament_id: T, sport_id: 'cr', status: 'completed', round: 1, group_label: null, bracket: null, next_match_id: null, team_a_id: TA, team_b_id: TB, team_a_name: 'A', team_b_name: 'B', winner_team_id: TA, voided_at: null, created_by: ORG }],
  });
}
const titlesOf = async (u: string) => (await honours.awardHonoursOfUser(u)).filter((a) => a.computed).map((a) => `${a.title} ${a.value}`);
beforeEach(() => { forget(); mockLoad.mockClear(); mockTop = ANIKET; });

test('a match voided after completion: the stored awards are worked out again; the profile follows', async () => {
  seed({ v: 1, computed_awards: stale });
  expect(await titlesOf(ANIKET)).toEqual(['Most runs 154 runs']);
  mockTop = MANAV; // the void took Aniket's 60 away
  db.t('matches')[0]!.voided_at = new Date().toISOString();
  await recrownAfterVoidChange(G);
  expect(db.t('tournaments')[0]!.settings.computed_awards.list).toEqual([{ title: 'Most runs', value: '120 runs', user_ids: [MANAV] }]);
  expect(await titlesOf(ANIKET)).toEqual([]);
  expect(await titlesOf(MANAV)).toEqual(['Most runs 120 runs']);
});

test('an older tournament (nothing stored) worked out in memory: a restore drops that copy', async () => {
  seed({ v: 1 });
  mockTop = MANAV;
  expect(await titlesOf(MANAV)).toEqual(['Most runs 120 runs']);
  mockTop = ANIKET; // restored
  await recrownAfterVoidChange(G);
  expect(await titlesOf(MANAV)).toEqual([]);
  expect(await titlesOf(ANIKET)).toEqual(['Most runs 154 runs']);
});

test('a result corrected in a completed tournament: worked out again', async () => {
  seed({ v: 1, computed_awards: stale });
  mockTop = MANAV;
  await advanceTournamentWinner(G);
  expect(db.t('tournaments')[0]!.settings.computed_awards.list[0].user_ids).toEqual([MANAV]);
});

test('the rest of the settings stay as they were', async () => {
  seed({ v: 1, awards: [{ title: 'Man of the Series', user_id: ANIKET }], computed_awards: stale });
  mockTop = MANAV;
  await recrownAfterVoidChange(G);
  expect(db.t('tournaments')[0]!.settings.awards).toEqual([{ title: 'Man of the Series', user_id: ANIKET }]);
});

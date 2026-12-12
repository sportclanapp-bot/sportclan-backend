/**
 * Phase 5 security S-13: audit #6 says a casual match between registered teams is set up by someone on one of them
 * (createMatchRefusal). PATCH /matches/:id let its creator (or umpire) change a team id afterwards to teams they are
 * not in — two strangers' teams then "played", with any result going on both teams' records. Same stand-in as B05.
 */
import { mock, res } from './r6Mock';
jest.mock('../utils/supabase', () => require('./r6Mock').supabaseStandIn());
jest.mock('../utils/notify', () => ({
  notifyUser: jest.fn(), notifyUsers: jest.fn(), notifyUnlessBlocked: jest.fn(),
  matchAudienceIds: jest.fn(async () => []), matchFollowerIds: jest.fn(async () => []),
}));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), isTournamentOrganiser: jest.fn(async () => true) }));
// eslint-disable-next-line import/first
import { updateMatch } from '../controllers/matches.controller';

const ME = '11111111-1111-4111-8111-111111111111';
const MATCH = '22222222-2222-4222-8222-222222222222';
const MINE = '33333333-3333-4333-8333-333333333333';
const THEIRS = '44444444-4444-4444-8444-444444444444';
const STRANGER = '55555555-5555-4555-8555-555555555555';
const TOURN = '66666666-6666-4666-8666-666666666666';
const myTeams = new Set([MINE]);

let matchRow: Record<string, unknown> = {};
beforeEach(() => {
  mock.log.length = 0;
  matchRow = { id: MATCH, created_by: ME, umpire_id: null, status: 'scheduled', team_a_id: MINE, team_b_id: THEIRS, tournament_id: null, sport_id: 'sport-cricket', is_open: false, format: 'T20', overs: 20, team_a_name: 'A', team_b_name: 'B' };
  mock.next = (q) => {
    if (q[0] === 'from:matches' && q.some((c) => c.startsWith('update:'))) return { data: { ...matchRow, updated: true } };
    if (q[0] === 'from:matches') return { data: matchRow };
    if (q[0] === 'from:teams') return { data: [MINE, THEIRS, STRANGER].map((id) => ({ id, sport_id: 'sport-cricket', deleted_at: null })) };
    if (q[0] === 'from:team_members') {
      const c = q.find((x) => x.startsWith('in:["team_id"'));
      const ids = c ? (JSON.parse(c.slice(3)) as [string, string[]])[1] : [];
      return { data: ids.some((t) => myTeams.has(t)) ? [{ id: 'm1' }] : [] };
    }
    return { data: null };
  };
});
const edit = async (body: object) => {
  const r = res();
  await updateMatch({ userId: ME, params: { id: MATCH }, query: {}, body, headers: {}, get: () => undefined, header: () => undefined } as any, r);
  return r;
};
const wrote = () => mock.log.some((q) => q[0] === 'from:matches' && q.some((c) => c.startsWith('update:')));

test('swapping my team out for a stranger\'s is refused, nothing written', async () => {
  const r = await edit({ team_a_id: STRANGER });
  expect([r.statusCode, r.body.code]).toEqual([403, 'NOT_ON_TEAM']);
  expect(wrote()).toBe(false);
});

test('changing the other side while my team stays in is fine', async () => {
  const r = await edit({ team_b_id: STRANGER });
  expect(r.statusCode).toBe(200);
  expect(wrote()).toBe(true);
});

test('a tournament fixture is the organiser\'s to re-team (unchanged)', async () => {
  matchRow = { ...matchRow, tournament_id: TOURN };
  const r = await edit({ team_a_id: STRANGER });
  expect(r.statusCode).toBe(200);
});

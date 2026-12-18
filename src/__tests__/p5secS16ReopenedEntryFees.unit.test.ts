/**
 * Phase 5 security S-16: a captain re-entering a team (a withdrawn or rejected entry reopened) got the entry row back
 * with select('*') — the organiser's fee record on it too (fee_note, fee_paid_at, fee_marked_by), which changeEntry
 * keeps from captains. Same fake database as the PD-5 suite.
 */
import { fakeDb } from './helpers/fakeSupabase';

const id = (n: number) => `ffffffff-ffff-4fff-8fff-${String(n).padStart(12, '0')}`;
const ORG = id(1); const CAP = id(2); const TEAM = id(3); const T = id(4); const SPORT = 'sport-cricket';
let db = fakeDb({});
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/notify', () => ({ notifyUser: jest.fn(), notifyUsers: jest.fn(), notifyUnlessBlocked: jest.fn(), matchAudienceIds: jest.fn(async () => []), matchFollowerIds: jest.fn(async () => []) }));
jest.mock('../utils/tournamentChat', () => ({ syncTournamentChatMembers: jest.fn(), syncAfterSuccess: jest.fn(), canOpenTournamentChat: jest.fn(async () => false) }));
// eslint-disable-next-line import/first
import { createEntry } from '../controllers/tournaments.controller';

beforeEach(() => {
  db = fakeDb({
    sports: [{ id: SPORT, slug: 'cricket', is_active: true }],
    users: [{ id: ORG, name: 'Org', deleted_at: null }, { id: CAP, name: 'Cap', deleted_at: null }],
    teams: [{ id: TEAM, name: 'Kothrud XI', sport_id: SPORT, created_by: CAP, deleted_at: null, kind: 'team' }],
    team_members: [{ id: id(10), team_id: TEAM, user_id: CAP, role: 'captain' }],
    tournaments: [{ id: T, name: 'Cup', sport_id: SPORT, created_by: ORG, status: 'upcoming', entry_kind: 'team', max_teams: 8, fixtures_generated: false, settings: { v: 1, entry: 'open' }, start_date: '2099-01-01', registration_deadline: null }],
    tournament_organisers: [],
    tournament_entries: [{ id: id(20), tournament_id: T, team_id: TEAM, status: 'withdrawn', fee_paid_at: '2026-12-01T00:00:00Z', fee_note: 'cash to Ravi, short by 200', fee_marked_by: ORG }],
  });
});

test('the reopened entry comes back without the organiser\'s fee record', async () => {
  const r: any = { statusCode: 200, body: null };
  r.status = (c: number) => { r.statusCode = c; return r; };
  r.json = (b: unknown) => { r.body = b; return r; };
  await createEntry({ userId: CAP, params: { id: T }, body: { team_id: TEAM }, query: {}, headers: {} } as any, r);
  expect(r.statusCode).toBe(200);
  expect(r.body.entry).toMatchObject({ id: id(20), status: 'approved' });
  expect(r.body.entry).not.toHaveProperty('fee_note');
  expect(r.body.entry).not.toHaveProperty('fee_paid_at');
  expect(r.body.entry).not.toHaveProperty('fee_marked_by');
});

/**
 * Audit N3 (13 Dec 2026, S-4 residual): `limitedAmong` ignored its `users` read's error — a failed read found "no
 * minors", so a limited child passed bulk-players and join approval (and showed in search / profiles). A failed read now throws (as
 * selectAllIn does): the caller answers 500 and makes nothing. A failed parental_consents read already counted every
 * minor as limited (fail closed); kept.
 */
import { mock, res } from './r6Mock';
jest.mock('../utils/supabase', () => require('./r6Mock').supabaseStandIn());
jest.mock('../utils/notify', () => ({ notifyUser: jest.fn(), notifyUsers: jest.fn(), notifyUnlessBlocked: jest.fn() }));
jest.mock('../utils/tournamentChat', () => ({ syncTournamentChatsForTeam: jest.fn(), syncAfterSuccess: jest.fn() }));
jest.mock('../utils/teamAuth', () => ({ ...jest.requireActual('../utils/teamAuth'), isTeamManager: jest.fn(async () => true) }));
// eslint-disable-next-line import/first
import { decideJoinRequest } from '../controllers/teams.controller';
// eslint-disable-next-line import/first
import { limitedAmong } from '../utils/parentalConsent';

const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ME = uid(999);
const TEAM = uid(500);
const MINOR = uid(7);
const MEMBERS = [uid(1), uid(2), MINOR];
let usersReadFails = false;

beforeEach(() => {
  process.env.PARENT_APPROVAL_ENFORCED = 'on';
  usersReadFails = false;
  mock.log.length = 0;
  mock.next = (q) => {
    if (q[0] === 'from:users') {
      // the read limitedAmong makes (select id, dob) fails; the others (names, privacy) answer
      if (usersReadFails && q.some((c) => c.startsWith('select:') && c.includes('dob'))) return { data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } };
      const ids = (q.find((c) => c.startsWith('in:["id"')) ? (JSON.parse(q.find((c) => c.startsWith('in:["id"'))!.slice(3)) as [string, string[]])[1] : []);
      return { data: ids.map((id) => ({ id, name: 'P', message_privacy: 'everyone', dob: id === MINOR ? '2015-01-01' : '1990-01-01' })) };
    }
    if (q[0] === 'from:parental_consents') return { data: [] };
    if (q[0] === 'from:team_bans') return { data: null };
    if (q[0] === 'from:team_join_requests') return { data: { id: 'r1', status: 'pending' } };
    return { data: [] };
  };
});
afterEach(() => { delete process.env.PARENT_APPROVAL_ENFORCED; });

test('the read works: the limited minor is found', async () => {
  expect([...(await limitedAmong(MEMBERS))]).toEqual([MINOR]);
});

test('the users read fails: limitedAmong throws — it never answers "no minors"', async () => {
  usersReadFails = true;
  await expect(limitedAmong(MEMBERS)).rejects.toThrow();
});

test('the users read fails while a captain approves a limited child’s join request: 500, nobody added', async () => {
  usersReadFails = true;
  const r = res();
  await decideJoinRequest({ userId: ME, params: { id: TEAM, userId: MINOR }, body: { status: 'approved' } } as any, r);
  expect(r.statusCode).toBe(500);
  expect(mock.log.some((q) => q[0] === 'from:team_members' && q.some((c) => c.startsWith('insert')))).toBe(false);
});

/**
 * Phase 5 security S-2: POST /teams/:id/bulk-players skipped every rule of the one-at-a-time add. An organiser of
 * any tournament a team is entered in (and an organiser can enter any team) could add themselves to a private team,
 * put back a player its captain removed, add someone beside a person who blocked them, or add a PD-5 limited minor.
 */
import { mock, res } from './r6Mock';
jest.mock('../utils/supabase', () => require('./r6Mock').supabaseStandIn());
jest.mock('../utils/notify', () => ({ notifyUser: jest.fn(), notifyUsers: jest.fn(), notifyUnlessBlocked: jest.fn() }));
jest.mock('../utils/teamAuth', () => ({ isTeamManager: jest.fn(async (_t: string, u: string) => u === CAPTAIN) }));
jest.mock('../utils/tournamentAuth', () => ({ isTournamentOrganiser: jest.fn(async () => true) }));
// eslint-disable-next-line import/first
import { bulkPlayers } from '../controllers/bulkAdd.controller';

const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const TEAM = uid(1);
const TOURN = uid(2);
const CAPTAIN = uid(10);
const ORGANISER = uid(11);
const BANNED = uid(12);
const BLOCKER = uid(13);
const MINOR = uid(14);
const PLAIN = uid(15);
const phoneOf: Record<string, string> = { [ORGANISER]: '+919800000011', [BANNED]: '+919800000012', [BLOCKER]: '+919800000013', [MINOR]: '+919800000014', [PLAIN]: '+919800000015' };
const TEXT = Object.entries(phoneOf).map(([, p]) => `x, ${p}`).join('\n');
const inArgs = (q: string[], col: string): string[] => {
  const c = q.find((x) => x.startsWith(`in:["${col}"`));
  return c ? (JSON.parse(c.slice(3)) as [string, string[]])[1] : [];
};

beforeEach(() => {
  process.env.PARENT_APPROVAL_ENFORCED = 'on';
  mock.log.length = 0;
  mock.next = (q) => {
    if (q[0] === 'from:teams') return { data: { id: TEAM, name: 'Private XI', join_code: 'ABC123', deleted_at: null } };
    if (q[0] === 'from:tournament_entries') return { data: q.some((c) => c.startsWith('neq:')) ? [] : [{ tournament_id: TOURN }] };
    if (q[0] === 'from:team_members') return { data: [{ user_id: CAPTAIN }] };
    if (q[0] === 'from:users') {
      const phones = inArgs(q, 'phone');
      if (phones.length) return { data: Object.entries(phoneOf).filter(([, p]) => phones.includes(p)).map(([id, phone]) => ({ id, name: 'P', phone })) };
      return { data: inArgs(q, 'id').map((id) => ({ id, dob: id === MINOR ? '2015-01-01' : '1990-01-01' })) };
    }
    if (q[0] === 'from:team_bans') return { data: inArgs(q, 'user_id').includes(BANNED) ? [{ user_id: BANNED }] : [] };
    if (q[0] === 'from:user_blocks') {
      if (inArgs(q, 'blocker_id').includes(BLOCKER)) return { data: [{ blocker_id: BLOCKER, blocked_id: CAPTAIN }] };
      return { data: [] };
    }
    if (q[0] === 'from:parental_consents') return { data: [] };
    // SEC-W-2: the organiser follows everyone here, so the preview may name them
    if (q[0] === 'from:follow_relationships') return { data: Object.keys(phoneOf).map((id) => ({ following_id: id, follower_id: id })) };
    return { data: [] };
  };
});
afterEach(() => { delete process.env.PARENT_APPROVAL_ENFORCED; });

const preview = async (as: string) => {
  const r = res();
  await bulkPlayers({ userId: as, params: { id: TEAM }, body: { text: TEXT } } as any, r);
  expect(r.statusCode).toBe(200);
  return new Map((r.body.lines as Array<{ player?: { id: string }; status: string }>).map((l) => [l.player?.id, l.status]));
};

test('an organiser who does not run the team: only the plain player can even be asked for', async () => {
  const s = await preview(ORGANISER);
  expect(s.get(ORGANISER)).toBe('error');
  expect(s.get(BANNED)).toBe('error');
  expect(s.get(BLOCKER)).toBe('error');
  expect(s.get(MINOR)).toBe('error');
  expect(s.get(PLAIN)).toBe('request'); // SEC-W-1: a request the captain approves, not an add
});

test('the captain may add the organiser and put back a removed player; blocks and minors still refused', async () => {
  const s = await preview(CAPTAIN);
  expect(s.get(ORGANISER)).toBe('add');
  expect(s.get(BANNED)).toBe('add');
  expect(s.get(BLOCKER)).toBe('error');
  expect(s.get(MINOR)).toBe('error');
  expect(s.get(PLAIN)).toBe('add');
});

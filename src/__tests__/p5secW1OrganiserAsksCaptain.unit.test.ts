/**
 * Phase 5 security SEC-W-1 (S-2; Dipak 12 Dec 2026): an organiser could force-enter any team into their tournament
 * and then add accounts (a second account of their own) to its roster with POST /teams/:id/bulk-players. Now an
 * organiser who doesn't run the team only ASKS: each account becomes a join request (team_join_requests,
 * proposed_by = the organiser) that the captain / co-captain approves or declines under Join requests; nothing is
 * added. The captain's own paste still adds at once. Typed guest names (squads) are unchanged.
 */
import { mock, res } from './r6Mock';
const notes: Array<{ ids: string[]; n: { type: string; body: string; data: Record<string, string> } }> = [];
jest.mock('../utils/supabase', () => require('./r6Mock').supabaseStandIn());
jest.mock('../utils/notify', () => ({ notifyUser: jest.fn(), notifyUnlessBlocked: jest.fn(), notifyUsers: jest.fn(async (ids: string[], n: any) => { notes.push({ ids, n }); }) }));
jest.mock('../utils/teamAuth', () => ({ isTeamManager: jest.fn(async (_t: string, u: string) => u === CAPTAIN) }));
jest.mock('../utils/tournamentAuth', () => ({ isTournamentOrganiser: jest.fn(async () => true) }));
// eslint-disable-next-line import/first
import { bulkPlayers } from '../controllers/bulkAdd.controller';

const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const TEAM = uid(1); const CAPTAIN = uid(10); const ORGANISER = uid(11); const ALT = uid(12); const WAITING = uid(13);
const phones: Record<string, string> = { [ALT]: '+919800000012', [WAITING]: '+919800000013' };
const TEXT = Object.values(phones).map((p) => `x, ${p}`).join('\n');
const inArgs = (q: string[], col: string): string[] => { const c = q.find((x) => x.startsWith(`in:["${col}"`)); return c ? (JSON.parse(c.slice(3)) as [string, string[]])[1] : []; };
const writes = (op: 'insert' | 'update', table: string) => mock.log.filter((q) => q[0] === `from:${table}` && q.some((c) => c.startsWith(`${op}:`)));

beforeEach(() => {
  mock.log.length = 0; notes.length = 0;
  mock.next = (q) => {
    if (q[0] === 'from:teams') return { data: { id: TEAM, name: 'Private XI', join_code: 'ABC123', deleted_at: null, is_public: false } };
    if (q[0] === 'from:tournament_entries') return { data: q.some((c) => c.startsWith('neq:')) ? [] : [{ tournament_id: uid(2) }] };
    if (q[0] === 'from:team_members') return { data: [{ user_id: CAPTAIN }] };
    if (q[0] === 'from:team_join_requests') {
      if (q.some((c) => c.startsWith('maybeSingle'))) return { data: null };
      return { data: inArgs(q, 'user_id').includes(WAITING) ? [{ user_id: WAITING }] : [] };
    }
    if (q[0] === 'from:users') {
      const ph = inArgs(q, 'phone');
      if (ph.length) return { data: Object.entries(phones).filter(([, p]) => ph.includes(p)).map(([id, phone]) => ({ id, name: id === ALT ? 'Alt Account' : 'Waiting W', phone, discoverability: 'everyone' })) };
      if (q.some((c) => c.startsWith('maybeSingle'))) return { data: { name: 'Org' } };
      return { data: inArgs(q, 'id').map((id) => ({ id, dob: '1990-01-01' })) };
    }
    if (q[0] === 'from:follow_relationships') return { data: [{ following_id: ALT, follower_id: ALT }, { following_id: WAITING, follower_id: WAITING }] };
    return { data: [] };
  };
});
const call = async (as: string, apply: boolean) => {
  const r = res();
  await bulkPlayers({ userId: as, params: { id: TEAM }, body: { text: TEXT, apply } } as any, r);
  expect(r.statusCode).toBe(200);
  return r.body as { lines: Array<{ status: string; player?: { id: string } | null }>; added?: number; requested?: number };
};
const statusOf = (b: Awaited<ReturnType<typeof call>>, id: string) => b.lines.find((l) => l.player?.id === id)?.status;

test('the organiser’s preview says each account will be a request; one already waiting isn’t asked twice', async () => {
  const b = await call(ORGANISER, false);
  expect(statusOf(b, ALT)).toBe('request');
  expect(statusOf(b, WAITING)).toBe('already_requested');
});

test('the organiser’s apply adds nobody: a pending join request marked proposed_by, the captain asked to decide', async () => {
  const b = await call(ORGANISER, true);
  expect(b.added).toBe(0);
  expect(b.requested).toBe(1);
  expect(statusOf(b, ALT)).toBe('requested');
  expect(writes('insert', 'team_members')).toEqual([]);
  const ins = writes('insert', 'team_join_requests');
  expect(ins).toHaveLength(1);
  expect(JSON.parse(ins[0]!.find((c) => c.startsWith('insert:'))!.slice(7))[0]).toEqual({ team_id: TEAM, user_id: ALT, status: 'pending', proposed_by: ORGANISER });
  expect(notes).toEqual([expect.objectContaining({ ids: [CAPTAIN], n: expect.objectContaining({ type: 'team_join_requested', data: { teamId: TEAM, requesterId: ALT, proposedBy: ORGANISER } }) })]);
});

test('the captain’s own paste still adds at once', async () => {
  const b = await call(CAPTAIN, true);
  expect(statusOf(b, ALT)).toBe('added');
  expect(writes('insert', 'team_members')).toHaveLength(2);
  expect(writes('insert', 'team_join_requests')).toEqual([]);
});

test('the captain’s Join requests list says who suggested it; the player’s own team page doesn’t call it their request', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'controllers', 'teams.controller.ts'), 'utf8');
  expect(src).toContain("proposed_by, proposer:proposed_by (id, name, username), user:user_id!inner");
  expect(src).toContain("reqRow?.status === 'pending' && !(reqRow as { proposed_by?: string | null }).proposed_by ? 'pending' : null");
});

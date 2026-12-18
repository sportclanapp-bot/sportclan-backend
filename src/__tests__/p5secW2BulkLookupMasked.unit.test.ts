/**
 * Phase 5 security SEC-W-2 (S-3; Dipak 12 Dec 2026): the bulk-add previews were a phone → account (id + name) lookup
 * at any scale. Now a number whose owner can't be found by the caller (Who can find you: No one / Followers they don't
 * follow; a block; suspended) reads "can't be added by phone — share the join link"; an account the caller doesn't
 * know (no follow either way, no shared team) is only "on SportClan" — no id, no name — until it is added. No cap.
 * SEC-W-2b (audit B2, 13 Dec 2026): a hidden number now reads exactly as a number with no account (the old
 * `not_findable` told them apart); "known" no longer includes someone who merely follows the caller.
 */
import { mock, res } from './r6Mock';
jest.mock('../utils/supabase', () => require('./r6Mock').supabaseStandIn());
jest.mock('../utils/notify', () => ({ notifyUser: jest.fn(), notifyUsers: jest.fn(), notifyUnlessBlocked: jest.fn() }));
jest.mock('../utils/teamAuth', () => ({ isTeamManager: jest.fn(async (_t: string, u: string) => u === CAPTAIN) }));
jest.mock('../utils/tournamentAuth', () => ({ isTournamentOrganiser: jest.fn(async () => true) }));
// eslint-disable-next-line import/first
import { bulkPlayers } from '../controllers/bulkAdd.controller';

const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const TEAM = uid(1); const CAPTAIN = uid(10); const ORGANISER = uid(11);
const STRANGER = uid(20); const FRIEND = uid(21); const NOBODY = uid(22); const FOLLOWERS_ONLY = uid(23); const BLOCKED = uid(24); const SUSPENDED = uid(25); const MATE = uid(26);
const people: Record<string, { phone: string; name: string; discoverability?: string; suspended_at?: string }> = {
  [STRANGER]: { phone: '+919800000020', name: 'Stranger Sam' },
  [FRIEND]: { phone: '+919800000021', name: 'Friend Fia' },
  [NOBODY]: { phone: '+919800000022', name: 'Hidden Hari', discoverability: 'nobody' },
  [FOLLOWERS_ONLY]: { phone: '+919800000023', name: 'Fol Only', discoverability: 'followers' },
  [BLOCKED]: { phone: '+919800000024', name: 'Blocked Bo' },
  [SUSPENDED]: { phone: '+919800000025', name: 'Sus Pended', suspended_at: '2026-12-01' },
  [MATE]: { phone: '+919800000026', name: 'Team Mate' },
};
const TEXT = [...Object.values(people).map((p) => `x, ${p.phone}`), 'nobody, +919800000099'].join('\n');
const inArgs = (q: string[], col: string): string[] => { const c = q.find((x) => x.startsWith(`in:["${col}"`)); return c ? (JSON.parse(c.slice(3)) as [string, string[]])[1] : []; };
const eqArg = (q: string[], col: string) => { const c = q.find((x) => x.startsWith(`eq:["${col}"`)); return c ? (JSON.parse(c.slice(3)) as [string, string])[1] : null; };
let isPublic = false;

beforeEach(() => {
  mock.log.length = 0;
  mock.next = (q) => {
    if (q[0] === 'from:teams') return { data: { id: TEAM, name: 'XI', join_code: 'ABC123', deleted_at: null, is_public: isPublic } };
    if (q[0] === 'from:tournament_entries') return { data: q.some((c) => c.startsWith('neq:')) ? [] : [{ tournament_id: uid(2) }] };
    if (q[0] === 'from:team_members') {
      if (eqArg(q, 'user_id') === CAPTAIN) return { data: [{ team_id: uid(77) }] }; // the caller's own other team
      if (inArgs(q, 'team_id').includes(uid(77))) return { data: inArgs(q, 'user_id').includes(MATE) ? [{ user_id: MATE }] : [] };
      return { data: [{ user_id: CAPTAIN }] };
    }
    if (q[0] === 'from:users') {
      const phones = inArgs(q, 'phone');
      if (phones.length) return { data: Object.entries(people).filter(([, p]) => phones.includes(p.phone)).map(([id, p]) => ({ id, name: p.name, phone: p.phone, discoverability: p.discoverability ?? 'everyone', suspended_at: p.suspended_at ?? null })) };
      return { data: inArgs(q, 'id').map((id) => ({ id, dob: '1990-01-01' })) };
    }
    if (q[0] === 'from:follow_relationships') {
      if (eqArg(q, 'follower_id') === CAPTAIN) return { data: inArgs(q, 'following_id').includes(FRIEND) ? [{ following_id: FRIEND }] : [] };
      return { data: [] };
    }
    if (q[0] === 'from:user_blocks') return { data: eqArg(q, 'blocker_id') === CAPTAIN ? [{ blocked_id: BLOCKED }] : [] };
    return { data: [] };
  };
});

const preview = async (as: string, apply = false) => {
  const r = res();
  await bulkPlayers({ userId: as, params: { id: TEAM }, body: { text: TEXT, apply } } as any, r);
  expect(r.statusCode).toBe(200);
  return r.body as { lines: Array<{ phone?: string; raw: string; status: string; error?: string; player?: { id: string; name: string } | null; on_sportclan?: boolean }>; code: string | null };
};
const line = (b: Awaited<ReturnType<typeof preview>>, id: string) => b.lines.find((l) => l.raw.includes(people[id]!.phone))!;

test('can’t be found by this caller → "not on SportClan yet", the same as no account (nothing says it exists)', async () => {
  const b = await preview(CAPTAIN);
  for (const id of [NOBODY, FOLLOWERS_ONLY, BLOCKED, SUSPENDED]) {
    expect(line(b, id)).toEqual(expect.objectContaining({ status: 'not_on_sportclan' }));
    expect(line(b, id).error).toBeUndefined();
    expect(JSON.stringify(line(b, id))).not.toContain(people[id]!.name);
    expect(JSON.stringify(line(b, id))).not.toContain(id);
  }
  expect(b.lines.find((l) => l.raw.includes('+919800000099'))!.status).toBe('not_on_sportclan');
});

test('an account the caller doesn’t know: "on SportClan", no id, no name; one they follow or play with: named', async () => {
  const b = await preview(CAPTAIN);
  const s = line(b, STRANGER);
  expect(s).toEqual(expect.objectContaining({ status: 'add', on_sportclan: true, player: null, team_name: 'x' })); // the name as typed
  expect(JSON.stringify(s)).not.toContain('Stranger Sam');
  expect(JSON.stringify(s)).not.toContain(STRANGER);
  expect(line(b, FRIEND).player).toEqual({ id: FRIEND, name: 'Friend Fia' });
  expect(line(b, MATE).player).toEqual({ id: MATE, name: 'Team Mate' });
});

test('names appear once added (the captain’s apply)', async () => {
  const b = await preview(CAPTAIN, true);
  expect(line(b, STRANGER)).toEqual(expect.objectContaining({ status: 'added', player: { id: STRANGER, name: 'Stranger Sam' } }));
});

test('a private team’s join code only to the people who run it; a public team’s still to the organiser', async () => {
  isPublic = false;
  expect((await preview(CAPTAIN)).code).toBe('ABC123');
  expect((await preview(ORGANISER)).code).toBeNull();
  isPublic = true;
  expect((await preview(ORGANISER)).code).toBe('ABC123');
  isPublic = false;
});

test('bulk-teams: a captain the organiser doesn’t know is "on SportClan" only; a hidden one reads as no account', async () => {
  const base = mock.next;
  mock.next = (q) => (q[0] === 'from:tournaments' ? { data: { id: uid(2), name: 'Cup', sport_id: 's', entry_code: 'CUP1' } } : q[0] === 'from:team_members' && q.some((c) => c.startsWith('in:["role"')) ? { data: [] } : base(q));
  const { bulkTeams } = require('../controllers/bulkAdd.controller');
  const r = res();
  await bulkTeams({ userId: CAPTAIN, params: { id: uid(2) }, body: { text: `Sams XI, SXI, ${people[STRANGER]!.phone}\nFias XI, FXI, ${people[FRIEND]!.phone}\nHaris XI, HXI, ${people[NOBODY]!.phone}` } } as any, r);
  const [s, f, h] = r.body.lines;
  expect(s).toEqual(expect.objectContaining({ status: 'new_team', on_sportclan: true, captain: null }));
  expect(JSON.stringify(s)).not.toContain('Stranger Sam');
  expect(f.captain).toEqual({ id: FRIEND, name: 'Friend Fia' });
  expect(h).toEqual(expect.objectContaining({ status: 'not_on_sportclan' }));
  expect(JSON.stringify(h)).not.toContain('Hidden Hari');
});

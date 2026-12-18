/**
 * Phase 5 security SEC-W-2b (audit B2, 13 Dec 2026; S-3 high). The bulk previews still said things about accounts the
 * caller doesn't know:
 *  1. a number whose owner can't be found by the caller ("Who can find you: No one", Followers they don't follow, a
 *     block either way, suspended) read `not_findable` — told apart from a number with no account, so it said an
 *     account exists (and, for a number they know, whether its owner blocked them);
 *  2. an unknown account's refusal named its reason — "can't be added yet" (a PD-5 limited minor), "Plays for <team>",
 *     "The captain already plays for <team>";
 *  3. anyone who follows the caller counted as known — named and id'd from a phone number alone.
 * Now: a hidden account and a missing one are the same line (same fields, same words); every refusal of an unknown
 * account is one neutral line with no reason; known = the caller follows them, or they share a team.
 */
import { mock, res } from './r6Mock';
jest.mock('../utils/supabase', () => require('./r6Mock').supabaseStandIn());
jest.mock('../utils/notify', () => ({ notifyUser: jest.fn(), notifyUsers: jest.fn(), notifyUnlessBlocked: jest.fn() }));
jest.mock('../utils/teamAuth', () => ({ isTeamManager: jest.fn(async (_t: string, u: string) => u === CAPTAIN) }));
jest.mock('../utils/tournamentAuth', () => ({ isTournamentOrganiser: jest.fn(async () => true) }));
// eslint-disable-next-line import/first
import { bulkPlayers, bulkTeams } from '../controllers/bulkAdd.controller';

const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const TEAM = uid(1); const EVENT = uid(2); const OTHER_TEAM = uid(3); const CAPTAIN = uid(10);
const NOBODY = uid(22); const FOLLOWERS_ONLY = uid(23); const BLOCKED = uid(24); const SUSPENDED = uid(25);
const FAN = uid(30); const LIMITED = uid(31); const ELSEWHERE = uid(32); const FRIEND = uid(33);
const MISSING_PHONE = '+919800000099';
const people: Record<string, { phone: string; name: string; discoverability?: string; suspended_at?: string; dob?: string }> = {
  [NOBODY]: { phone: '+919800000022', name: 'Hidden Hari', discoverability: 'nobody' },
  [FOLLOWERS_ONLY]: { phone: '+919800000023', name: 'Fol Only', discoverability: 'followers' },
  [BLOCKED]: { phone: '+919800000024', name: 'Blocked Bo' },
  [SUSPENDED]: { phone: '+919800000025', name: 'Sus Pended', suspended_at: '2026-12-01' },
  [FAN]: { phone: '+919800000030', name: 'Fan Farah' }, // follows the captain; the captain doesn't follow back
  [LIMITED]: { phone: '+919800000031', name: 'Kid Kiran', dob: '2015-01-01' }, // PD-5: waiting for a parent
  [ELSEWHERE]: { phone: '+919800000032', name: 'Rival Ravi' }, // plays for Rivals XI in the same tournament
  [FRIEND]: { phone: '+919800000033', name: 'Friend Fia', dob: '2015-01-01' }, // the captain follows her
};
const inArgs = (q: string[], col: string): string[] => { const c = q.find((x) => x.startsWith(`in:["${col}"`)); return c ? (JSON.parse(c.slice(3)) as [string, string[]])[1] : []; };
const eqArg = (q: string[], col: string) => { const c = q.find((x) => x.startsWith(`eq:["${col}"`)); return c ? (JSON.parse(c.slice(3)) as [string, string])[1] : null; };

beforeEach(() => {
  process.env.PARENT_APPROVAL_ENFORCED = 'on';
  mock.log.length = 0;
  mock.next = (q) => {
    if (q[0] === 'from:teams') return { data: { id: TEAM, name: 'XI', join_code: 'ABC123', deleted_at: null, is_public: true } };
    if (q[0] === 'from:tournaments') return { data: { id: EVENT, name: 'Cup', sport_id: 's', entry_code: 'CUP1' } };
    if (q[0] === 'from:tournament_entries') {
      if (q.some((c) => c.startsWith('neq:'))) return { data: [{ team_id: OTHER_TEAM, tournament_id: EVENT, team: { name: 'Rivals XI' } }] };
      if (eqArg(q, 'tournament_id') === EVENT && q.some((c) => c.includes('team:teams'))) return { data: [{ team_id: OTHER_TEAM, team: { name: 'Rivals XI', short_name: 'RXI' } }] };
      return { data: [{ tournament_id: EVENT }] };
    }
    if (q[0] === 'from:team_members') {
      if (eqArg(q, 'user_id') === CAPTAIN) return { data: [] };
      if (inArgs(q, 'team_id').includes(OTHER_TEAM)) return { data: [{ team_id: OTHER_TEAM, user_id: ELSEWHERE }] };
      if (q.some((c) => c.startsWith('in:["role"'))) return { data: [] };
      return { data: [{ user_id: CAPTAIN }] };
    }
    if (q[0] === 'from:users') {
      const phones = inArgs(q, 'phone');
      if (phones.length) return { data: Object.entries(people).filter(([, p]) => phones.includes(p.phone)).map(([id, p]) => ({ id, name: p.name, phone: p.phone, discoverability: p.discoverability ?? 'everyone', suspended_at: p.suspended_at ?? null })) };
      return { data: inArgs(q, 'id').map((id) => ({ id, dob: people[id]?.dob ?? '1990-01-01' })) };
    }
    if (q[0] === 'from:parental_consents') return { data: [] };
    if (q[0] === 'from:follow_relationships') {
      if (eqArg(q, 'follower_id') === CAPTAIN) return { data: inArgs(q, 'following_id').includes(FRIEND) ? [{ following_id: FRIEND }] : [] };
      if (eqArg(q, 'following_id') === CAPTAIN) return { data: inArgs(q, 'follower_id').includes(FAN) ? [{ follower_id: FAN }] : [] };
      return { data: [] };
    }
    if (q[0] === 'from:user_blocks') return { data: eqArg(q, 'blocker_id') === CAPTAIN ? [{ blocked_id: BLOCKED }] : [] };
    return { data: [] };
  };
});
afterEach(() => { delete process.env.PARENT_APPROVAL_ENFORCED; });

type L = { n: number; raw: string; status: string; error?: string; phone?: string | null; [k: string]: unknown };
const players = async (lines: string[]) => {
  const r = res();
  await bulkPlayers({ userId: CAPTAIN, params: { id: TEAM }, body: { text: lines.join('\n') } } as any, r);
  expect(r.statusCode).toBe(200);
  return r.body.lines as L[];
};
/** a line with what differs line to line by construction (its number, the pasted text, the number pasted) set aside */
const shape = (l: L) => { const { n: _n, raw: _r, phone: _p, ...rest } = l; void _n; void _r; void _p; return rest; };

test('B2.1 a hidden account reads exactly as no account: same status, same fields, same words', async () => {
  const hidden = [NOBODY, FOLLOWERS_ONLY, BLOCKED, SUSPENDED];
  const lines = await players([...hidden.map((id) => `Ravi, ${people[id]!.phone}`), `Ravi, ${MISSING_PHONE}`]);
  const missing = lines[hidden.length]!;
  expect(missing.status).toBe('not_on_sportclan');
  hidden.forEach((id, i) => {
    expect(shape(lines[i]!)).toEqual(shape(missing));
    expect(Object.keys(lines[i]!)).toEqual(Object.keys(missing));
    expect(JSON.stringify(lines[i])).not.toContain(people[id]!.name);
  });
});

test('B2.2 an unknown account’s refusal names no reason: a limited minor and a player of another team read the same', async () => {
  const [kid, rival] = await players([`Kiran, ${people[LIMITED]!.phone}`, `Kiran, ${people[ELSEWHERE]!.phone}`]);
  expect(kid!.status).toBe('error');
  expect(shape(kid!)).toEqual(shape(rival!));
  const all = JSON.stringify([kid, rival]);
  expect(all).not.toMatch(/yet|Rivals|Plays for|Kid Kiran|Rival Ravi/);
  expect(kid!.error).toMatch(/share the join link/);
});

test('B2.2 a known account (the caller follows them) still gets the reason', async () => {
  const [f] = await players([`Fia, ${people[FRIEND]!.phone}`]);
  expect(f!.error).toBe('This player can’t be added yet.');
});

test('B2.3 someone who follows the caller (but isn’t followed back) is not known: no name, no id', async () => {
  const [fan] = await players([`Farah, ${people[FAN]!.phone}`]);
  expect(fan!.status).toBe('add');
  expect(JSON.stringify(fan)).not.toContain('Fan Farah');
  expect(JSON.stringify(fan)).not.toContain(FAN);
});

test('B2 bulk-teams: a hidden captain reads as no account; an unknown captain on another entered team names no team', async () => {
  const r = res();
  await bulkTeams({ userId: CAPTAIN, params: { id: EVENT }, body: { text: [`Haris XI, HXI, ${people[NOBODY]!.phone}`, `Haris XI 2, HX2, ${MISSING_PHONE}`, `Ravis XI, RV, ${people[ELSEWHERE]!.phone}`].join('\n') } } as any, r);
  expect(r.statusCode).toBe(200);
  const [h, m, e] = r.body.lines as L[];
  expect(h!.status).toBe('not_on_sportclan');
  expect({ ...shape(h!), team_name: null }).toEqual({ ...shape(m!), team_name: null });
  expect(Object.keys(h!)).toEqual(Object.keys(m!));
  expect(e!.status).toBe('error');
  expect(JSON.stringify(e)).not.toMatch(/Rivals|plays for|Rival Ravi/);
});

test('B2.2 an unknown account already waiting for the captain reads as a fresh request; applied, nothing is sent twice', async () => {
  const ORGANISER = uid(11);
  const base = mock.next;
  mock.next = (q) => (q[0] === 'from:team_join_requests' && q.some((c) => c.startsWith('select:["user_id"')) ? { data: [{ user_id: FAN }] } : base(q));
  const run = async (apply: boolean) => { const r = res(); await bulkPlayers({ userId: ORGANISER, params: { id: TEAM }, body: { text: `Farah, ${people[FAN]!.phone}\nX, ${MISSING_PHONE}`, apply } } as any, r); return r.body; };
  const [p] = (await run(false)).lines as L[];
  expect(p!.status).toBe('request');
  mock.log.length = 0;
  const b = await run(true);
  expect((b.lines as L[])[0]!.status).toBe('requested');
  expect(mock.log.some((q) => q[0] === 'from:team_join_requests' && q.some((c) => c.startsWith('insert') || c.startsWith('update')))).toBe(false);
});

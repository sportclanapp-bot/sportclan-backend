/**
 * Phase 5 security SEC-W-2c (re-audit AUDIT_FIXES_2 B2-a, 14 Dec 2026). bulk-teams looked up the captain's own team
 * of the typed name and answered `existing_team` + its `team_id` for it, else `new_team` + `team_id: null` — for a
 * captain the organiser doesn't know, "this phone's owner captains a team called X", with the team's id (whose page
 * names the captain). One paste of one phone against every team name in the sport found it.
 * Now a line for an unknown captain never looks at their teams: it is new_team-shaped and neutral whatever the name
 * (no team_id), and on apply the captain's invitation decides "your team X or a new one" when they accept. A captain
 * the organiser knows keeps the existing-team line.
 * The re-auditor's probe (aud2ProbeB2N3, bulk-teams part) is the first test.
 */
import { mock, res } from './r6Mock';
jest.mock('../utils/supabase', () => require('./r6Mock').supabaseStandIn());
jest.mock('../utils/notify', () => ({ notifyUser: jest.fn(), notifyUsers: jest.fn(), notifyUnlessBlocked: jest.fn() }));
jest.mock('../utils/teamAuth', () => ({ isTeamManager: jest.fn(async () => false) }));
jest.mock('../utils/tournamentAuth', () => ({ isTournamentOrganiser: jest.fn(async () => true) }));
const mockDirectAdd = jest.fn(async (_req: any, r: any) => r.json({ invited: true }));
jest.mock('../controllers/tournaments.controller', () => ({ directAddTeam: (req: any, r: any) => mockDirectAdd(req, r) }));
// eslint-disable-next-line import/first
import { bulkTeams } from '../controllers/bulkAdd.controller';

const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ORG = uid(1); const EVENT = uid(2); const STRANGER = uid(40); const HIS_TEAM = uid(41); const FRIEND = uid(50); const FRIEND_TEAM = uid(51);
const PHONE = '+919800000040'; const FRIEND_PHONE = '+919800000050';
const inArgs = (q: string[], col: string): string[] => { const c = q.find((x) => x.startsWith(`in:["${col}"`)); return c ? (JSON.parse(c.slice(3)) as [string, string[]])[1] : []; };
const eqArg = (q: string[], col: string) => { const c = q.find((x) => x.startsWith(`eq:["${col}"`)); return c ? (JSON.parse(c.slice(3)) as [string, string])[1] : null; };
const inserted: Array<Record<string, unknown>> = [];
beforeEach(() => {
  mock.log.length = 0; inserted.length = 0; mockDirectAdd.mockClear();
  mock.next = (q) => {
    if (q[0] === 'from:tournaments') return { data: { id: EVENT, name: 'Cup', sport_id: 's', entry_code: 'CUP1' } };
    if (q[0] === 'from:tournament_entries') return { data: [] };
    if (q[0] === 'from:user_blocks' && q.some((x) => x.startsWith('maybeSingle') || x.startsWith('limit'))) return { data: null }; // no block
    if (q[0] === 'from:follow_relationships') return { data: inArgs(q, 'following_id').includes(FRIEND) ? [{ following_id: FRIEND }] : [] };
    if (q[0] === 'from:team_members') {
      if (eqArg(q, 'user_id') === STRANGER) return { data: [{ team_id: HIS_TEAM, role: 'captain', team: { id: HIS_TEAM, name: 'Mumbai Smashers', sport_id: 's', deleted_at: null, short_name: 'MSM' } }] };
      if (eqArg(q, 'user_id') === FRIEND) return { data: [{ team_id: FRIEND_TEAM, role: 'captain', team: { id: FRIEND_TEAM, name: 'Pune Pacers', sport_id: 's', deleted_at: null, short_name: 'PP' } }] };
      return { data: [] };
    }
    if (q[0] === 'from:users') {
      const phones = inArgs(q, 'phone');
      if (phones.length) return { data: [
        ...(phones.includes(PHONE) ? [{ id: STRANGER, name: 'Stranger Sam', phone: PHONE, discoverability: 'everyone', suspended_at: null }] : []),
        ...(phones.includes(FRIEND_PHONE) ? [{ id: FRIEND, name: 'Friend Fay', phone: FRIEND_PHONE, discoverability: 'everyone', suspended_at: null }] : []),
      ] };
      return { data: { name: 'Org' } };
    }
    if (q[0] === 'from:tournament_invites') {
      const ins = q.find((x) => x.startsWith('insert:'));
      if (ins) { const row = JSON.parse(ins.slice(7))[0]; inserted.push(row); return { data: { id: uid(90), ...row } }; }
      return { data: null };
    }
    return { data: [] };
  };
});
const paste = async (lines: string[], apply = false) => { const r = res(); await bulkTeams({ userId: ORG, params: { id: EVENT }, body: { text: lines.join('\n'), apply } } as any, r); return r; };
/** a line without the bits that are only the paste itself (its number, the text as typed, the typed names) */
const shape = (l: any) => { const { n, raw, team_name, short_name, ...rest } = l; void n; void raw; void team_name; void short_name; return rest; };

test('PROBE aud2 B2-a: one phone against two team names — the same neutral line, no team id, whatever the stranger captains', async () => {
  const r = await paste([`Mumbai Smashers, MS, ${PHONE}`, `Delhi Dashers, DD, ${PHONE}`]); // (a repeated phone is no error — the probe's two lines)
  const [hit, miss] = r.body.lines;
  expect(shape(hit)).toEqual(shape(miss));
  expect(hit.status).toBe('new_team');
  expect(hit.team_id ?? null).toBeNull();
  expect(JSON.stringify(r.body)).not.toContain(HIS_TEAM);
  expect(mock.log.some((q) => q[0] === 'from:team_members' && eqArg(q, 'user_id') === STRANGER)).toBe(false); // his teams aren't even read
});

test('applied, the unknown captain is invited with the typed name — their accept decides their team or a new one', async () => {
  const r = await paste([`Mumbai Smashers, MS, ${PHONE}`], true);
  expect(r.body.invited).toBe(1);
  expect(mockDirectAdd).not.toHaveBeenCalled(); // not an add of HIS team by id
  expect(inserted[0]).toEqual(expect.objectContaining({ kind: 'entry', user_id: STRANGER, team_id: null, team_name: 'Mumbai Smashers' }));
  expect(JSON.stringify(r.body)).not.toContain(HIS_TEAM);
});

test('a captain the organiser knows (follows) keeps the existing-team line', async () => {
  const r = await paste([`Pune Pacers, PP, ${FRIEND_PHONE}`]);
  expect(r.body.lines[0]).toEqual(expect.objectContaining({ status: 'existing_team', team_id: FRIEND_TEAM }));
});

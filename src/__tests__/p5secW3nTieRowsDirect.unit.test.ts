/**
 * Phase 5 security, re-audit round 8 N1 (SEC-W-3n): a team tie's order is set only through its tie screen
 * (setTieLineup — the "pairs N+" check and a private player's own confirm). POST /matches/:id/participants kept any
 * `role` text, so the creator / umpire / organiser wrote `tie:R1` rows straight in (aud8ProbeTieRowsDirect D1: private
 * Q, 14, paired in a "pairs 80+" match → 200, 4 rows, 0 asks, side A "submitted") — and, the upsert being by player, a
 * player's row of the saved order could be rewritten the same way. Both are refused (409 TIE_ORDER_ONLY).
 */
import { fakeDb } from './helpers/fakeSupabase';

const id = (n: number) => `dddddddd-dddd-4ddd-8ddd-${String(n).padStart(12, '0')}`;
const M = id(2); const CAP = id(3); const Q = id(4); const P = id(6); const PUB = id(7); const TA = id(10); const TB = id(11); const CB = id(12); const B1 = id(13); const B2 = id(14); const B3 = id(15);
const M2 = id(30);
let db = fakeDb({});
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/teamAuth', () => ({ ...jest.requireActual('../utils/teamAuth'), isTeamManager: jest.fn(async (t: string, u: string) => (t === TA && u === CAP) || (t === TB && u === CB)) }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), isTournamentOrganiser: jest.fn(async () => false) }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: 'badminton', is_active: true })) }));
jest.mock('../utils/notify', () => ({ ...jest.requireActual('../utils/notify'), notifyUsers: jest.fn(async () => undefined), notifyUser: jest.fn(), notifyUnlessBlocked: jest.fn() }));
jest.mock('../utils/blocks', () => ({ ...jest.requireActual('../utils/blocks'), isBlockedBetween: jest.fn(async () => false), blockedUserIds: jest.fn(async () => new Set()) }));
// eslint-disable-next-line import/first
import { setTieLineup, getTieLineup } from '../controllers/tieLineup.controller';
// eslint-disable-next-line import/first
import { addParticipants } from '../controllers/matches.controller';

const OLD = new Date(Date.now() - 90 * 86_400_000).toISOString();
const mk = () => {
  db = fakeDb({
    teams: [{ id: TA, name: 'Lions' }, { id: TB, name: 'Tigers' }],
    team_members: [...[[CAP, 'captain'], [Q, 'player'], [P, 'player'], [PUB, 'player']].map(([u, role], i) => ({ id: id(70 + i), team_id: TA, user_id: u, role })),
      ...[[CB, 'captain'], [B1, 'player'], [B2, 'player'], [B3, 'player']].map(([u, role], i) => ({ id: id(80 + i), team_id: TB, user_id: u, role }))],
    users: [CAP, Q, P, PUB, CB, B1, B2, B3].map((u, i) => ({ id: u, name: `U${i}`, username: `u${i}`, dob: u === Q ? '2012-01-01' : '1960-01-01', show_dob: u !== Q, created_at: OLD, deleted_at: null })),
    match_participants: [], match_tie_trumps: [], tournaments: [], tie_fit_asks: [], dob_change_requests: [], tournament_invites: [], match_events: [], tournament_squads: [],
    matches: [
      { id: M, sport_id: 's-bd', tournament_id: null, status: 'scheduled', rules: { tie: { rubbers: [{ key: 'R1', label: 'Doubles 1', players: 2, pairAgeMin: 80 }, { key: 'R2', label: 'Doubles 2', players: 2 }], win: 'first' } }, team_a_id: TA, team_b_id: TB, team_a_name: null, team_b_name: null, umpire_id: null, created_by: CAP, tie_toss: null, is_ranked: false, format: null, overs: null, scorer_id: null },
      { id: M2, sport_id: 's-bd', tournament_id: null, status: 'scheduled', rules: null, team_a_id: null, team_b_id: null, team_a_name: 'A', team_b_name: 'B', umpire_id: null, created_by: CAP, tie_toss: null, is_ranked: false, format: null, overs: null, scorer_id: null },
    ],
  });
};
const run = async (fn: any, userId: string, body: object = {}, params: Record<string, string> = { id: M }) => {
  const r: any = { statusCode: 200, body: null, setHeader: jest.fn(), on: jest.fn(), once: jest.fn(), locals: {} }; r.status = jest.fn((c: number) => { r.statusCode = c; return r; }); r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await fn({ userId, params, body, query: {}, headers: {} } as any, r); return r;
};

test('D1 (aud8): the creator can\'t write a tie order through /participants — refused, nothing saved, nobody bypassed', async () => {
  mk();
  const direct = await run(addParticipants, CAP, { participants: [{ user_id: Q, team_side: 'A', role: 'tie:R1' }, { user_id: P, team_side: 'A', role: 'tie:R1' }, { user_id: CAP, team_side: 'A', role: 'tie:R2' }, { user_id: PUB, team_side: 'A', role: 'tie:R2' }] });
  expect(`${direct.statusCode}:${direct.body?.code}`).toBe('409:TIE_ORDER_ONLY');
  expect(db.t('match_participants')).toEqual([]);
  const view = await run(getTieLineup, CB, {});
  expect(view.body?.sides?.A?.submitted).toBeFalsy();
  // the same order through its own screen: Q is asked (her own confirm)
  const viaSet = await run(setTieLineup, CAP, { side: 'A', lineup: { R1: [Q, P], R2: [CAP, PUB] } });
  expect(viaSet.body?.confirm_fit).toBe(true);
});

test('any spelling of the tie prefix is refused', async () => {
  mk();
  for (const role of ['TIE:R1', ' tie:R1', 'Tie:x']) {
    const r = await run(addParticipants, CAP, { participants: [{ user_id: PUB, team_side: 'A', role }] });
    expect(`${role}→${r.statusCode}:${r.body?.code}`).toBe(`${role}→409:TIE_ORDER_ONLY`);
  }
  expect(db.t('match_participants')).toEqual([]);
});

test('a saved order\'s row can\'t be rewritten through /participants (the upsert is by player)', async () => {
  mk();
  (db.t('users').find((u: any) => u.id === Q) as any).show_dob = true; (db.t('users').find((u: any) => u.id === Q) as any).dob = '1960-01-01';
  const set = await run(setTieLineup, CAP, { side: 'A', lineup: { R1: [Q, P], R2: [CAP, PUB] } });
  expect(set.statusCode).toBe(200);
  const before = JSON.stringify(db.t('match_participants'));
  const r = await run(addParticipants, CAP, { participants: [{ user_id: Q, team_side: 'A', role: 'captain' }] });
  expect(`${r.statusCode}:${r.body?.code}`).toBe('409:TIE_ORDER_ONLY');
  expect(JSON.stringify(db.t('match_participants'))).toBe(before);
});

test('kept: an ordinary line-up add still goes through', async () => {
  mk();
  const r = await run(addParticipants, CAP, { participants: [{ user_id: PUB, team_side: 'A', role: 'striker' }, { user_id: B1, team_side: 'B' }] }, { id: M2 });
  expect(r.statusCode).toBe(200);
  expect((db.t('match_participants') as any[]).map((x) => `${x.user_id === PUB ? 'PUB' : 'B1'}:${x.role}`).sort()).toEqual(['B1:null', 'PUB:striker']);
});

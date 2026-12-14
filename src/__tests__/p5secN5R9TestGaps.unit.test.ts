/**
 * Phase 5 security, re-audit round 9 N5 — tests for the three gaps the auditor's surviving mutants showed (the code is
 * right; nothing pinned it):
 *  - B2-m2: a postponement that froze only the tournament ITSELF, not its events, passed 6/6 — no test postponed a
 *    tournament with a locked, unstamped EVENT. Each event's age-on day is frozen before anything moves.
 *  - N1-m1: a failed read of the saved tie rows in addParticipants going ahead (fail-open) passed 4/4 — the 503 path was
 *    untested. A failed read refuses (503 TRY_AGAIN) and writes nothing.
 *  - N3-m1: limitedAmong counting ANY consent event (e.g. `requested`) as the 18-step passed 5/5. Only an
 *    `adult_confirmed` event counts — whatever else the log holds (round 9 N1 binds it to the date too).
 */
import { fakeDb } from './helpers/fakeSupabase';

const ORG = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000001';
const Q = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000002';
const EV = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000008';
const PAR = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000009';
const id = (n: number) => `dddddddd-dddd-4ddd-8ddd-${String(n).padStart(12, '0')}`;
const M = id(2); const CAP = id(3); const PUB = id(7); const TA = id(10); const TB = id(11);
let failStamp = false;
let failTieRead = false;
let db = fakeDb({});
jest.mock('../utils/supabase', () => ({ get supabase() {
  return { ...db.client, from: (t: string) => {
    const b = db.client.from(t);
    if (t === 'tournaments' && failStamp) { b.update = () => { const q: any = { eq: () => q, is: () => q, filter: () => q, match: () => q, select: () => q, maybeSingle: () => q, single: () => q, then: (res: any) => Promise.resolve(res({ data: null, error: { message: 'busy' } })) }; return q; }; }
    if (t === 'match_participants' && failTieRead) { const sel = b.select; b.select = (cols?: string, ...rest: unknown[]) => { const q = sel(cols, ...rest); if (cols === 'user_id, role') q.then = (res: any) => Promise.resolve(res({ data: null, error: { message: 'timeout' } })); return q; }; }
    return b;
  } };
} }));
jest.mock('../utils/notify', () => ({ notifyUnlessBlocked: jest.fn(), notifyUser: jest.fn(), notifyUsers: jest.fn(async () => undefined), matchAudienceIds: jest.fn(async () => []), matchFollowerIds: jest.fn(async () => []), allowedRecipients: jest.fn(async () => []), sendPushToUsers: jest.fn() }));
jest.mock('../utils/blocks', () => ({ ...jest.requireActual('../utils/blocks'), isBlockedBetween: jest.fn(async () => false), blockedUserIds: jest.fn(async () => new Set()) }));
jest.mock('../utils/tournamentChat', () => ({ syncTournamentChatMembers: jest.fn(), syncAfterSuccess: jest.fn(), canOpenTournamentChat: jest.fn(async () => false), syncTournamentChatsForTeam: jest.fn() }));
jest.mock('../utils/tournamentChanges', () => ({ ...jest.requireActual('../utils/tournamentChanges'), logChange: jest.fn(async () => undefined) }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: 'badminton', is_active: true })) }));
jest.mock('../utils/teamAuth', () => ({ ...jest.requireActual('../utils/teamAuth'), isTeamManager: jest.fn(async (t: string, u: string) => t === TA && u === CAP) }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), isTournamentOrganiser: jest.fn(async (_t: string, u: string) => u === ORG), canManageTournament: jest.fn(async (_t: string, u: string) => u === ORG), logAdminAction: jest.fn() }));
// eslint-disable-next-line import/first
import { enterSelf } from '../controllers/pairEntries.controller';
// eslint-disable-next-line import/first
import { updateEntry } from '../controllers/tournaments.controller';
// eslint-disable-next-line import/first
import { postponeTournament } from '../controllers/reschedule.controller';
// eslint-disable-next-line import/first
import { addParticipants } from '../controllers/matches.controller';
// eslint-disable-next-line import/first
import { limitedAmong, consentState, clearConsentCache, adultStepPrint } from '../utils/parentalConsent';

const run = async (fn: any, userId: string, body: object = {}, params: Record<string, string> = { id: EV }) => {
  const r: any = { statusCode: 200, body: null, setHeader: jest.fn(), on: jest.fn(), once: jest.fn(), locals: {} };
  r.status = jest.fn((c: number) => { r.statusCode = c; return r; }); r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await fn({ userId, params, query: {}, body, headers: {} } as any, r); return r;
};
beforeEach(() => { failStamp = false; failTieRead = false; });

test('B2-m2: postponing a TOURNAMENT freezes each locked, unstamped EVENT\'s age-on day first (the same answer whatever her birthday)', async () => {
  const scan = async (dob: string) => {
    const out: string[] = [];
    for (const d of [3, 7, 9]) {
      db = fakeDb({
        users: [{ id: ORG, name: 'Org', username: 'org', gender: 'male', dob: '1980-01-01', show_dob: false, created_at: '2020-01-01T00:00:00Z' }, { id: Q, name: 'Kiran', username: 'kiran', gender: 'male', dob, show_dob: false, created_at: '2020-01-01T00:00:00Z' }],
        tournaments: [
          { id: PAR, name: 'Open', status: 'upcoming', sport_id: 'sp', created_by: ORG, settings: { v: 1 }, start_date: '2027-03-03', end_date: '2027-03-04', entry_kind: null, fixtures_generated: false, format: 'knockout', registration_deadline: null, is_parent: true, parent_id: null, updated_at: '2026-01-01T00:00:00Z' },
          { id: EV, name: 'U40', status: 'upcoming', sport_id: 'sp', max_teams: 16, created_by: ORG, settings: { v: 1, entry: 'approval', category: { underAge: 40 } }, start_date: '2027-03-03', end_date: '2027-03-04', entry_kind: 'singles', fixtures_generated: false, format: 'knockout', registration_deadline: null, is_parent: false, parent_id: PAR, updated_at: '2026-01-01T00:00:00Z' },
        ],
        tournament_entries: [], tournament_invites: [], tournament_pair_invites: [], teams: [], team_members: [], user_sport_profiles: [], follow_relationships: [], matches: [], tournament_day_windows: [],
      });
      failStamp = true; await run(enterSelf, Q, {}); failStamp = false; // her entry is in; the event's day stamp didn't land
      const p = await run(postponeTournament, ORG, { days: d }, { id: PAR }); // the TOURNAMENT is postponed
      const evRow = (db.t('tournaments') as any[]).find((t) => t.id === EV);
      const ent = (db.t('tournament_entries') as any[])[0];
      const a = await run(updateEntry, ORG, { status: 'approved' }, { id: EV, entryId: ent.id });
      out.push(`+${d}d move:${p.statusCode} start=${evRow.start_date} ageOn=${evRow.settings.eligibilityAgeOn ?? '-'} → ${a.statusCode}:${a.body?.code ?? 'approved'}`);
    }
    return out;
  };
  const want = (d: number, start: string) => `+${d}d move:200 start=${start} ageOn=2027-03-03 → 409:CONFIRM_FIT`;
  const expected = [want(3, '2027-03-06'), want(7, '2027-03-10'), want(9, '2027-03-12')];
  expect(await scan('1987-03-10')).toEqual(expected); // her 40th birthday is inside the moves
  expect(await scan('1987-03-05')).toEqual(expected);
});

test('N1-m1: a failed read of the saved tie rows refuses the participants write (503) — nothing written', async () => {
  db = fakeDb({
    teams: [{ id: TA, name: 'Lions' }, { id: TB, name: 'Tigers' }],
    team_members: [{ id: id(70), team_id: TA, user_id: CAP, role: 'captain' }, { id: id(71), team_id: TA, user_id: PUB, role: 'player' }],
    users: [CAP, PUB].map((u, i) => ({ id: u, name: `U${i}`, username: `u${i}`, dob: '1960-01-01', show_dob: true, created_at: '2020-01-01T00:00:00Z', deleted_at: null })),
    match_participants: [], match_tie_trumps: [], tournaments: [], tie_fit_asks: [], dob_change_requests: [], tournament_invites: [], match_events: [], tournament_squads: [],
    matches: [{ id: M, sport_id: 's-bd', tournament_id: null, status: 'scheduled', rules: { tie: { rubbers: [{ key: 'R1', label: 'Doubles 1', players: 2, pairAgeMin: 80 }], win: 'first' } }, team_a_id: TA, team_b_id: TB, team_a_name: null, team_b_name: null, umpire_id: null, created_by: CAP, tie_toss: null, is_ranked: false, format: null, overs: null, scorer_id: null }],
  });
  failTieRead = true;
  const r = await run(addParticipants, CAP, { participants: [{ user_id: PUB, team_side: 'A', role: 'player' }] }, { id: M });
  expect(`${r.statusCode}:${r.body?.code}`).toBe('503:TRY_AGAIN');
  expect(db.t('match_participants')).toEqual([]);
  failTieRead = false; // kept: the read working, the same write goes through
  const ok = await run(addParticipants, CAP, { participants: [{ user_id: PUB, team_side: 'A', role: 'player' }] }, { id: M });
  expect(ok.statusCode).toBe(200);
});

test('N3-m1: only an "I\'m 18 now" event lifts the limits — no other consent event does, whatever it carries', async () => {
  process.env.PARENT_APPROVAL_ENFORCED = 'on';
  try {
    jest.useFakeTimers().setSystemTime(new Date('2027-01-10T06:00:00Z'));
    const K = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000005';
    const print = adultStepPrint(K, '2008-12-20'); // the right fingerprint — but on the wrong kind of event
    for (const action of ['requested', 'approved', 'withdrawn', 'declined']) {
      db = fakeDb({
        users: [{ id: K, name: 'K', dob: '2008-12-20', deleted_at: null, created_at: '2025-06-01T10:00:00Z' }],
        parental_consents: [], parental_consent_events: [{ child_id: K, action, adult_confirmed: true, method: print }],
      });
      clearConsentCache();
      expect(`${action}:${[...(await limitedAmong([K]))].length}:${(await consentState(K)).limited}`).toBe(`${action}:1:true`);
    }
    db = fakeDb({ users: [{ id: K, name: 'K', dob: '2008-12-20', deleted_at: null, created_at: '2025-06-01T10:00:00Z' }], parental_consents: [], parental_consent_events: [{ child_id: K, action: 'adult_confirmed', adult_confirmed: true, method: print }] });
    clearConsentCache();
    expect(`${[...(await limitedAmong([K]))].length}:${(await consentState(K)).limited}`).toBe('0:false'); // kept
  } finally { jest.useRealTimers(); delete process.env.PARENT_APPROVAL_ENFORCED; }
});

/**
 * Closing check (18 Dec 2026) · decision 2's byes. The claim: "a bye not moved on fails the draw; the games go back out".
 * resolveMatchWinner checks its own write (the bye marked completed) — this probes the NEXT write: the bye's player put
 * into round 2 (advanceTournamentWinnerInner's update of the next match). Only that one write fails (the 2nd `matches`
 * update of the draw: bye 1 completed = 1st, bye 1 moved on = 2nd). All-or-nothing expects either 503 DRAW_NOT_SAVED with
 * nothing kept, or a draw whose every completed bye's player stands in its next match (now, or after the hourly sweep).
 */
import { fakeDb } from './helpers/fakeSupabase';

let hook: ((t: string, op: string, cols: string | null) => { message: string } | null) | null = null;
let db = fakeDb();
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/notify', () => ({ ...jest.requireActual('../utils/notify'), notifyUser: jest.fn(), notifyUsers: jest.fn(async () => undefined), notifyUnlessBlocked: jest.fn(), matchAudienceIds: jest.fn(async () => []), matchFollowerIds: jest.fn(async () => []) }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), isTournamentOrganiser: jest.fn(async () => true), swissDeskPeople: jest.fn(async () => []), tournamentOrganiserIds: jest.fn(async () => ['org']) }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: 'badminton' })) }));
jest.mock('../utils/sportSlug', () => ({ sportSlugOf: jest.fn(async () => 'badminton') }));
jest.mock('../utils/entryLineups', () => ({ ...jest.requireActual('../utils/entryLineups'), fillEntryLineups: jest.fn(async () => undefined) }));
jest.mock('../utils/tournamentChat', () => ({ syncTournamentChatMembers: jest.fn(async () => undefined), syncAfterSuccess: jest.fn(), canOpenTournamentChat: jest.fn(async () => false) }));
// eslint-disable-next-line import/first
import { generateFixtures, sweepStalledDraws } from '../controllers/tournaments.controller';

const G = '11111111-1111-4111-8111-111111111111';
const seed = () => fakeDb({
  tournaments: [{ id: G, name: 'Cup', format: 'knockout', sport_id: 's', created_by: 'org', status: 'upcoming', fixtures_generated: false, is_parent: false, parent_id: null, entry_kind: 'team', settings: { v: 1 }, match_rules: null,
    start_date: '2027-01-10', end_date: '2027-01-30', daily_start_time: '09:00', daily_end_time: '21:00', match_duration_minutes: 60, buffer_minutes: 10, ground_count: 4, ground_names: null, venue: null, city_id: null,
    num_groups: 2, group_size: 4, qualifiers_per_group: 2, updated_at: new Date().toISOString() }],
  tournament_entries: Array.from({ length: 5 }, (_, i) => `T${i + 1}`).map((t, i) => ({ id: `e${t}`, tournament_id: G, team_id: t, seed: i + 1, status: 'approved', entered_at: '2026-10-01T00:00:00Z', group_label: null, club: null, team: { id: t, name: t } })),
  matches: [], tournament_days: [], team_members: [], tournament_organisers: [], tournament_changes: [],
}, { jsonPaths: true, postgrestArrays: true, fail: (t, op, q) => hook?.(t, op, q.cols) ?? null });
const res = () => { const r: any = { statusCode: 200, body: null, setHeader: jest.fn(), on: jest.fn(), once: jest.fn() }; r.status = (c: number) => { r.statusCode = c; return r; }; r.json = (b: unknown) => { r.body = b; return r; }; return r; };
const generate = async () => { const r = res(); await generateFixtures({ userId: 'org', params: { id: G }, body: {}, query: {} } as any, r); await new Promise((x) => setTimeout(x, 0)); return r; };
/** completed byes whose player is not in the slot of the match they lead to */
const byesNotMovedOn = () => {
  const ms = db.t('matches');
  return ms.filter((m) => m.status === 'completed' && m.round === 1 && m.winner_team_id && m.next_match_id).filter((m) => {
    const nx = ms.find((x) => x.id === m.next_match_id);
    return !nx || (m.next_slot === 'A' ? nx.team_a_id : nx.team_b_id) !== m.winner_team_id;
  }).map((m) => `${m.team_a_name} v ${m.team_b_name}`);
};

beforeEach(() => { hook = null; jest.spyOn(console, 'error').mockImplementation(() => undefined); jest.spyOn(console, 'warn').mockImplementation(() => undefined); });
afterEach(() => jest.restoreAllMocks());

test('control: the whole 5-in-8 draw, every bye moved on', async () => {
  db = seed();
  const r = await generate();
  expect(r.statusCode).toBe(200);
  expect(db.t('matches').filter((m) => m.status === 'completed')).toHaveLength(3);
  expect(byesNotMovedOn()).toEqual([]);
});

test('a bye\'s move into round 2 fails (that one write): never a draw reported saved with a bye left behind', async () => {
  db = seed();
  let n = 0;
  hook = (t, op) => (t === 'matches' && op === 'update' && ++n === 2 ? { message: 'write failed' } : null);
  const r = await generate();
  hook = null;
  if (r.statusCode === 200) {
    await sweepStalledDraws(); // the hourly repair
    expect(byesNotMovedOn()).toEqual([]);
  } else {
    expect([r.statusCode, r.body.code]).toEqual([503, 'DRAW_NOT_SAVED']);
    expect(db.t('matches')).toHaveLength(0);
  }
});


test('a bye\'s next-match read fails (that one read): never a draw reported saved with a bye left behind', async () => {
  db = seed();
  let n = 0;
  // the read of the next match's slot (advanceTournamentWinnerInner: `id, team_a_id, status` / `id, team_b_id, status`)
  hook = (t, op, cols) => (t === 'matches' && op === 'select' && /^id, team_[ab]_id, status$/.test(cols ?? '') && ++n === 1 ? { message: 'read failed' } : null);
  const r = await generate();
  hook = null;
  expect(n).toBeGreaterThan(0); // the read was reached
  if (r.statusCode === 200) {
    await sweepStalledDraws();
    expect(byesNotMovedOn()).toEqual([]);
  } else {
    expect([r.statusCode, r.body.code]).toEqual([503, 'DRAW_NOT_SAVED']);
    expect(db.t('matches')).toHaveLength(0);
  }
});

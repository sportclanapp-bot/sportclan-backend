/**
 * FB-6 A (Dipak, 4 Dec 2026) · the endpoint: an organiser lifts / reduces a ban with a reason (stored in the settings,
 * logged in the public history); the line-up warning and the bans list follow it; undo puts the ban back.
 */
import { fakeDb } from './helpers/fakeSupabase';

const id = (n: number) => `abababab-abab-4bab-8bab-${String(n).padStart(12, '0')}`;
const T = id(1); const ORG = id(2); const CAP = id(3); const P1 = id(4);
const TA = id(10); const TB = id(11);
const M = (n: number) => id(20 + n); // match ids (the line-up warning reads a uuid)
const mk = (settings: object = { discipline: { redBanMatches: 3 } }, status = 'ongoing') => {
  const d = fakeDb({
    tournaments: [{ id: T, name: 'Monsoon Cup', status, created_by: ORG, parent_id: null, settings: { v: 1, ...settings }, fixtures_generated: true, registration_deadline: null, entry_kind: 'team', format: 'league', updated_at: '2026-12-01T00:00:00Z' }],
    tournament_organisers: [],
    tournament_entries: [{ tournament_id: T, team_id: TA, status: 'approved' }, { tournament_id: T, team_id: TB, status: 'approved' }],
    teams: [{ id: TA, name: 'Lions', created_by: CAP }, { id: TB, name: 'Tigers', created_by: CAP }],
    team_members: [{ team_id: TA, user_id: CAP, role: 'captain' }, { team_id: TA, user_id: P1, role: 'player' }],
    users: [{ id: CAP, name: 'Cap', deleted_at: null }, { id: P1, name: 'Ravi', deleted_at: null }, { id: ORG, name: 'Org', deleted_at: null }],
    tournament_squads: [], tournament_changes: [], notifications: [],
    matches: [1, 2, 3, 4, 5].map((n, i) => ({ id: M(n), tournament_id: T, team_a_id: i % 2 ? TB : TA, team_b_id: i % 2 ? TA : TB, status: i === 0 ? 'completed' : 'scheduled', round: i + 1, group_label: null, scheduled_at: `2026-11-0${i + 1}`, match_no: i + 1, voided_at: null })),
    match_events: [{ id: 'e1', match_id: M(1), event_type: 'card', payload: { team_side: 'A', kind: 'red', player_id: P1, player_name: 'Ravi' } }],
  });
  return d;
};
let db = mk();
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
// eslint-disable-next-line import/first
import { changeBan, undoBanChange, getDiscipline, getBannedForMatch } from '../controllers/squads.controller';

const run = async (fn: any, userId: string, params: object, body: object = {}) => {
  const r: any = { statusCode: 200, body: null };
  r.status = jest.fn((c: number) => { r.statusCode = c; return r; });
  r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await fn({ userId, params: { ...params }, body, query: {} } as any, r);
  return r;
};
const KEY = `${P1}@${M(1)}`;

test('the organiser reduces a 3-match red to 1; the list, the line-up warning and the history follow; then lifts it; undo puts it back', async () => {
  db = mk();
  const before = await run(getDiscipline, CAP, { id: T });
  expect(before.body.banned.map((b: any) => [b.ban_key, b.length, b.matches_left, b.next_match_id])).toEqual([[KEY, 3, 3, M(2)]]);
  expect((await run(getBannedForMatch, CAP, { id: M(4) })).body.A.length + (await run(getBannedForMatch, CAP, { id: M(4) })).body.B.length).toBe(1);

  // not an organiser → 403; no reason / same length → 400; an unknown ban → 404
  expect((await run(changeBan, CAP, { id: T }, { ban_key: KEY, kind: 'lift', reason: 'Wrong player' })).statusCode).toBe(403);
  expect((await run(changeBan, ORG, { id: T }, { ban_key: KEY, kind: 'lift', reason: '' })).body.code).toBe('INVALID_BAN_CHANGE');
  expect((await run(changeBan, ORG, { id: T }, { ban_key: KEY, kind: 'reduce', matches: 3, reason: 'Appeal upheld' })).body.code).toBe('INVALID_BAN_CHANGE');
  expect((await run(changeBan, ORG, { id: T }, { ban_key: `${P1}@${M(9)}`, kind: 'lift', reason: 'Appeal upheld' })).body.code).toBe('NOT_FOUND');

  const r = await run(changeBan, ORG, { id: T }, { ban_key: KEY, kind: 'reduce', matches: 1, reason: ' Appeal upheld ' });
  expect(r.statusCode).toBe(200);
  expect(r.body.change).toMatchObject({ ban_key: KEY, kind: 'reduce', matches: 1, reason: 'Appeal upheld', name: 'Ravi', team_id: TA, ban_reason: 'red card', length: 3 });
  const after = await run(getDiscipline, CAP, { id: T });
  expect(after.body.banned.map((b: any) => [b.length, b.matches_left, b.was])).toEqual([[1, 1, 3]]);
  expect(after.body.changes.map((c: any) => [c.kind, c.matches, c.team_name, c.reason])).toEqual([['reduce', 1, 'Lions', 'Appeal upheld']]);
  const m4 = await run(getBannedForMatch, CAP, { id: M(4) });
  expect([...m4.body.A, ...m4.body.B]).toEqual([]); // no longer banned from the 3rd match after
  const m2 = await run(getBannedForMatch, CAP, { id: M(2) });
  expect([...m2.body.A, ...m2.body.B].map((b: any) => b.name)).toEqual(['Ravi']);
  expect(db.t('tournament_changes').map((c: any) => [c.kind, c.public, c.reason])).toEqual([['ban_reduced', true, 'Appeal upheld']]);

  // a new reduction of the same ban is checked against the cards' 3 matches (2 is fewer than 3), and replaces the first
  expect((await run(changeBan, ORG, { id: T }, { ban_key: KEY, kind: 'reduce', matches: 2, reason: 'Second hearing' })).statusCode).toBe(200);
  const re = await run(getDiscipline, CAP, { id: T });
  expect(re.body.banned.map((b: any) => [b.length, b.was])).toEqual([[2, 3]]);
  expect(re.body.changes.map((c: any) => [c.kind, c.matches])).toEqual([['reduce', 2]]);
  // a lift of the same ban replaces the reduction
  expect((await run(changeBan, ORG, { id: T }, { ban_key: KEY, kind: 'lift', reason: 'Wrong player booked' })).statusCode).toBe(200);
  const lifted = await run(getDiscipline, CAP, { id: T });
  expect(lifted.body.banned).toEqual([]);
  expect(lifted.body.changes.map((c: any) => c.kind)).toEqual(['lift']);
  expect(lifted.body.cautions.map((c: any) => [c.name, c.reds])).toEqual([['Ravi', 1]]); // the card stays on the record

  // undo → the ban of 3 stands again
  const cid = lifted.body.changes[0].id;
  expect((await run(undoBanChange, CAP, { id: T, changeId: cid })).statusCode).toBe(403);
  expect((await run(undoBanChange, ORG, { id: T, changeId: cid })).statusCode).toBe(200);
  const back = await run(getDiscipline, CAP, { id: T });
  expect(back.body.banned.map((b: any) => [b.length, b.matches_left])).toEqual([[3, 3]]);
  expect(back.body.changes).toEqual([]);
  expect(db.t('tournament_changes').map((c: any) => c.kind)).toEqual(['ban_reduced', 'ban_reduced', 'ban_lifted', 'ban_change_removed']);
  expect((await run(undoBanChange, ORG, { id: T, changeId: cid })).body.code).toBe('NOT_FOUND');
});

test('bans off, or the tournament finished: refused', async () => {
  db = mk({});
  expect((await run(changeBan, ORG, { id: T }, { ban_key: KEY, kind: 'lift', reason: 'Wrong player' })).body.code).toBe('BANS_OFF');
  db = mk(undefined, 'completed');
  expect((await run(changeBan, ORG, { id: T }, { ban_key: KEY, kind: 'lift', reason: 'Wrong player' })).body.code).toBe('TOURNAMENT_FINISHED');
});

// Voided-live (b) · VL-050: a card in a voided match gives no ban.
test('VL-050: the red card’s match voided — no ban, no line-up warning', async () => {
  db = mk();
  db.t('matches').find((m) => m.id === M(1))!.voided_at = '2026-12-08T06:00:00Z';
  expect((await run(getDiscipline, CAP, { id: T })).body.banned).toEqual([]);
  const w = (await run(getBannedForMatch, CAP, { id: M(4) })).body;
  expect(w.A.length + w.B.length).toBe(0);
});

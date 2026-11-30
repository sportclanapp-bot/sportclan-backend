/**
 * E64 final · L3 FB-N1: an event edit could move a wicket's out-batter (out_batsman_id wasn't an identity field) or
 * change its kind with no shape check — "Nat b Bo" from Nat's obstructing wicket edited to bowled, a bowler made the
 * batter out. Who is out can't be edited, and an edited wicket must still be one that can happen (the scoring checks).
 */
import { fakeDb } from './helpers/fakeSupabase';

let db = fakeDb({});
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
jest.mock('../utils/tournamentAuth', () => ({ ...jest.requireActual('../utils/tournamentAuth'), canOfficiateMatch: jest.fn(async () => true) }));
jest.mock('../utils/scoringLease', () => ({ ...jest.requireActual('../utils/scoringLease'), checkLease: jest.fn(async () => ({ ok: true })) }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: 'cricket', is_active: true })) }));
// eslint-disable-next-line import/first
import { editMatchEvent, eventEditRefusal } from '../controllers/matchFeatures.controller';

const ME = 'me'; const M = 'aaaaaaaa-aaaa-4aaa-8aaa-0000000fb5e1';
const nat = { team_side: 'A', batsman_id: 'S', batsman_name: 'Sam', non_striker_id: 'N', non_striker_name: 'Nat', bowler_id: 'BO', bowler_name: 'Bo', wicket_type: 'obstructing_the_field', out_batsman_id: 'N', out_batsman_name: 'Nat', runs: 0 };
const seed = (payload: object) => {
  db = fakeDb({
    matches: [{ id: M, created_by: ME, umpire_id: ME, scorer_id: null, tournament_id: null, status: 'live', sport_id: 's', score_summary: {}, rules: { style: 'limited', overs: 5 }, overs: 5, format: 'T20' }],
    match_events: [{ id: 'w1', match_id: M, event_type: 'wicket', payload, created_at: '2026-12-01T10:00:00Z' }],
    match_event_audit: [],
  });
};
const edit = async (changes: object) => {
  const r: any = { statusCode: 200, body: null };
  r.status = jest.fn((c: number) => { r.statusCode = c; return r; });
  r.json = jest.fn((b: unknown) => { r.body = b; return r; });
  await editMatchEvent({ userId: ME, params: { id: M }, body: { event_id: 'w1', changes }, query: {}, headers: {}, get: () => undefined, header: () => undefined } as any, r);
  return r;
};

test('who is out is not an edit', () => {
  expect(eventEditRefusal(nat, { out_batsman_id: 'BO' })?.code).toBe('FIELD_NOT_EDITABLE');
  expect(eventEditRefusal(nat, { out_batsman_name: 'Bo' })?.code).toBe('FIELD_NOT_EDITABLE');
});
test('Nat\'s obstructing wicket edited to bowled is refused (BAD_WICKET), and nothing is written', async () => {
  seed(nat);
  const r = await edit({ wicket_type: 'bowled' });
  expect([r.statusCode, r.body?.code]).toEqual([400, 'BAD_WICKET']);
  expect(db.t('match_events')[0]!.payload.wicket_type).toBe('obstructing_the_field');
});
test('a wicket kind nobody can name is refused', async () => {
  seed({ team_side: 'A', batsman_id: 'S', wicket_type: 'bowled' });
  const r = await edit({ wicket_type: 'dropped_catch' });
  expect([r.statusCode, r.body?.code]).toEqual([400, 'BAD_WICKET_TYPE']);
});
test('a wicket edit that can happen goes through (bowled → caught)', async () => {
  seed({ team_side: 'A', batsman_id: 'S', wicket_type: 'bowled' });
  const r = await edit({ wicket_type: 'caught' });
  expect(r.statusCode).toBe(200);
  expect(db.t('match_events')[0]!.payload.wicket_type).toBe('caught');
});

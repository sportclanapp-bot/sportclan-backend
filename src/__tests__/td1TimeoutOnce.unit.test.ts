/**
 * TD-1 (Dipak, 4 Dec 2026) · L3 review #4 — the server refuses a table tennis side's second time-out in a match (in a team
 * tie, in the rubber in play): a stale phone or a replay can't restart the pad's minute or add a timeline line. Volleyball
 * keeps its own (no such check). The server's slug is 'table-tennis'.
 */
let mockSlug = 'table-tennis';
let mockEvents: Array<{ event_type: string; payload: any }> = [];
jest.mock('../utils/supabase', () => ({ supabase: { from: jest.fn(() => { throw new Error('no db in this test'); }) } }));
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: mockSlug })) }));
jest.mock('../utils/matchEventsAll', () => ({ matchEventsAll: jest.fn(async () => mockEvents) }));
// eslint-disable-next-line import/first
import { validateScoringEvent } from '../controllers/scoring.controller';
// eslint-disable-next-line import/first
import { standardRules } from '../utils/matchRules';

const pt = (s: string) => ({ event_type: 'score', payload: { team_side: s, kind: 'point', value: 1 } });
const to = (s: string) => ({ event_type: 'timeout', payload: { team_side: s } });
const match = (rules: object) => ({ id: 'm1', status: 'live', sport_id: 's', tournament_id: null, team_a_id: null, team_b_id: null, rules: { ...standardRules('tabletennis'), ...rules }, score_summary: {} });
const ask = (m: object, side: string) => validateScoringEvent('m1', m as never, to(side) as never);
beforeEach(() => { mockSlug = 'table-tennis'; mockEvents = []; });

test('a match: each side one; a second refused with words; the other side still has its own', async () => {
  const m = match({ bestOf: 5 });
  expect(await ask(m, 'A')).toBeNull();
  mockEvents = [pt('A'), to('A'), ...Array.from({ length: 11 }, () => pt('B'))]; // used in game 1; still used in game 2
  const r = await ask(m, 'A');
  expect([r?.status, r?.body.code, r?.body.error]).toEqual([409, 'TIMEOUT_USED', 'Each side has one time-out in a match.']);
  expect(await ask(m, 'B')).toBeNull();
});

test('a team tie: each rubber has its own', async () => {
  const m = match({ bestOf: 1, rubbers: 5 });
  mockEvents = [to('A'), pt('A')];
  expect((await ask(m, 'A'))?.body.code).toBe('TIMEOUT_USED'); // the same rubber
  mockEvents = [to('A'), ...Array.from({ length: 11 }, () => pt('A'))]; // rubber 1 over (best of 1)
  expect(await ask(m, 'A')).toBeNull(); // rubber 2
  mockEvents = [...mockEvents, pt('B'), to('A')];
  expect((await ask(m, 'A'))?.body.code).toBe('TIMEOUT_USED');
});

test('volleyball is not checked here (its timeouts are a set’s)', async () => {
  mockSlug = 'volleyball';
  mockEvents = [to('A'), to('A'), to('A')];
  expect(await ask(match({}), 'A')).toBeNull();
});

/**
 * Football audit round 1 · R1-2 phone run FOUND-1 / FOUND-3 (fixed 9 Dec 2026, session 47):
 * FOUND-1 · IFAB Law 3.3 — without rolling subs a replaced football player can't come back on (NO_REENTRY);
 *   with rolling subs he can; a series' next game starts afresh; the other side's subs don't count.
 * FOUND-3 · Law 10 — a player who went off and stayed off takes no shoot-out kick (SHOOTOUT_OFF_PITCH);
 *   with rolling subs, one who came back on may.
 */
let mockEvents: unknown[] = [];
let mockSlug = 'football';
jest.mock('../utils/supabase', () => {
  const mk = () => {
    const chain: any = { _in: false };
    for (const m of ['select', 'eq', 'limit', 'order', 'range', 'is', 'neq', 'maybeSingle']) chain[m] = jest.fn(() => chain);
    chain.in = jest.fn(() => { chain._in = true; return chain; });
    chain.then = (ok: (v: unknown) => unknown) => Promise.resolve(ok({ data: chain._in ? mockEvents : [], error: null }));
    return chain;
  };
  return { supabase: { from: jest.fn(() => mk()) } };
});
jest.mock('../utils/sportCache', () => ({ ...jest.requireActual('../utils/sportCache'), getSport: jest.fn(async () => ({ slug: mockSlug })) }));
// eslint-disable-next-line import/first
import { validateScoringEvent } from '../controllers/scoring.controller';
// eslint-disable-next-line import/first
import { standardRules } from '../utils/matchRules';

const match = (rules: Record<string, unknown> = {}) => ({ id: 'm1', status: 'live', sport_id: 's', tournament_id: null, team_a_id: null, team_b_id: null, rules: { ...standardRules(mockSlug), ...rules }, score_summary: {} });
const subEv = (on: string, off: string, side = 'A') => ({ event_type: 'sub', payload: { team_side: side, player_id: on, off_id: off } });
const comeOn = (on: string, off = 'guest:p7') => subEv(on, off);
const kick = (id: string) => ({ event_type: 'note', payload: { kind: 'shootout_kick', team_side: 'A', scored: true, player_id: id } });
const v = (m: unknown, e: unknown) => validateScoringEvent('m1', m as never, e as never);
beforeEach(() => { mockEvents = []; mockSlug = 'football'; });

test('FOUND-1: a replaced player coming back on is refused without rolling subs; anyone else goes on', async () => {
  mockEvents = [subEv('guest:p12', 'guest:p3')];
  const r = await v(match(), comeOn('guest:p3'));
  expect(r?.body.code).toBe('NO_REENTRY');
  expect(r?.body.error).toBe('A player who has been replaced can’t come back on in this match (no rolling subs).');
  expect(await v(match(), comeOn('guest:p13'))).toBeNull();
});
test('FOUND-1: rolling subs, the other side, a series’ next game, hockey — no refusal', async () => {
  mockEvents = [subEv('guest:p12', 'guest:p3')];
  expect(await v(match({ rollingSubs: true }), comeOn('guest:p3'))).toBeNull();
  mockEvents = [subEv('guest:q12', 'guest:p3', 'B')];
  expect(await v(match(), comeOn('guest:p3'))).toBeNull();
  mockEvents = [subEv('guest:p12', 'guest:p3'), { event_type: 'note', payload: { kind: 'game_end' } }];
  expect(await v(match(), comeOn('guest:p3'))).toBeNull();
  mockSlug = 'hockey';
  mockEvents = [subEv('guest:p12', 'guest:p3')];
  expect(await v(match(), comeOn('guest:p3'))).toBeNull();
});
test('FOUND-3: a player replaced (and still off) takes no shoot-out kick; one on the pitch does', async () => {
  mockEvents = [subEv('guest:p12', 'guest:p3')];
  const r = await v(match(), kick('guest:p3'));
  expect(r?.body.code).toBe('SHOOTOUT_OFF_PITCH');
  expect(await v(match(), kick('guest:p12'))).toBeNull();
  // rolling subs: p3 came back on for p12 → p3 may kick, p12 (now off) may not
  mockEvents = [subEv('guest:p12', 'guest:p3'), subEv('guest:p3', 'guest:p12')];
  expect(await v(match({ rollingSubs: true }), kick('guest:p3'))).toBeNull();
  expect((await v(match({ rollingSubs: true }), kick('guest:p12')))?.body.code).toBe('SHOOTOUT_OFF_PITCH');
});

// R2-1 (football audit round 2, 10 Dec 2026): the player replaced by an INJURY substitution is replaced too.
const injSub = (on: string, off: string, side = 'A') => ({ event_type: 'sub', payload: { team_side: side, player_id: on, off_id: off, injury: true } });
test('R2-1: a player replaced by an injury sub can’t come back on (no rolling subs) and takes no shoot-out kick', async () => {
  mockEvents = [injSub('guest:p12', 'guest:p3')];
  const r = await v(match(), comeOn('guest:p3'));
  expect(r?.body.code).toBe('NO_REENTRY');
  expect(await v(match(), comeOn('guest:p13'))).toBeNull();
  const k = await v(match(), kick('guest:p3'));
  expect(k?.body.code).toBe('SHOOTOUT_OFF_PITCH');
  expect(await v(match(), kick('guest:p12'))).toBeNull();
  expect(await v(match({ rollingSubs: true }), comeOn('guest:p3'))).toBeNull();
});

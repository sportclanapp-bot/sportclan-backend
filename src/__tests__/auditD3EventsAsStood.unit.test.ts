/**
 * Audit D3 v2 (review S6): stats read from a match's events (profiles, cards, bans) count a finished match being
 * corrected as it stood — the snapshot's events — until the corrected result is in; other matches as stored.
 */
let mockOpen: Array<{ match_id: string }> = [];
let mockSnaps: Array<{ match_id: string; events: Array<Record<string, unknown>> }> = [];
jest.mock('../utils/supabase', () => {
  const chain = (rows: () => unknown[]) => {
    const c: any = {};
    for (const m of ['select', 'eq', 'is', 'in', 'order', 'range', 'limit']) c[m] = jest.fn(() => c);
    c.then = (ok: (v: unknown) => unknown) => Promise.resolve(ok({ data: rows(), error: null }));
    return c;
  };
  let n = 0;
  return { supabase: { from: jest.fn(() => (n++ % 2 === 0 ? chain(() => mockOpen) : chain(() => mockSnaps))) } };
});
// eslint-disable-next-line import/first
import { eventsAsStood } from '../utils/correctionMask';

describe('audit D3 · eventsAsStood', () => {
  const rows = [{ match_id: 'm1', event_type: 'card', payload: { player_id: 'p' } }, { match_id: 'm2', event_type: 'card', payload: { player_id: 'p', edited: true } }];
  it('a match being corrected: its balls as they stood; the others as stored', async () => {
    mockOpen = [{ match_id: 'm2' }, { match_id: 'elsewhere' }];
    mockSnaps = [{ match_id: 'm2', events: [{ match_id: 'm2', event_type: 'card', payload: { player_id: 'p', was: true } }, { match_id: 'm2', event_type: 'ball', payload: {} }] }];
    const out = await eventsAsStood(rows, ['m1', 'm2'], (e) => e.event_type === 'card');
    expect(out).toEqual([rows[0], { match_id: 'm2', event_type: 'card', payload: { player_id: 'p', was: true } }]);
  });
  it('nothing being corrected among them: the rows as read', async () => {
    mockOpen = [{ match_id: 'elsewhere' }]; mockSnaps = [];
    expect(await eventsAsStood(rows, ['m1', 'm2'], () => true)).toBe(rows);
  });
});

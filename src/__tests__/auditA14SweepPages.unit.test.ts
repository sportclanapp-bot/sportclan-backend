/**
 * Audit A14 (QUEUE 3, 2 Dec 2026): the stale-live sweep read one page of 1,000 rows. Idle tournament fixtures (left to
 * their organiser, never abandoned here) could fill it for good, so a casual match behind them was never swept. It now
 * reads every page (no cap).
 */
import { fakeDb } from './helpers/fakeSupabase';

let db = fakeDb();
jest.mock('../utils/supabase', () => ({ get supabase() { return db.client; } }));
// eslint-disable-next-line import/first
import { sweepStaleLiveMatches } from '../controllers/matches.controller';

const ago = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
describe('audit A14: the stale-live sweep reads every page', () => {
  it('a casual match behind 1,200 idle tournament fixtures is still abandoned', async () => {
    const ko = Array.from({ length: 1200 }, (_, i) => ({ id: `k${String(i).padStart(5, '0')}`, status: 'live', tournament_id: 'T1', updated_at: ago(8), scheduled_at: ago(10) }));
    db = fakeDb({ matches: [...ko, { id: 'z-casual', status: 'live', tournament_id: null, updated_at: ago(8), scheduled_at: ago(10) }], match_events: [] });
    const r = await sweepStaleLiveMatches({ outcome: async () => null });
    expect(db.t('matches').find((m) => m.id === 'z-casual')!.status).toBe('abandoned');
    expect(r.abandoned).toBe(1);
    expect(db.t('matches').filter((m) => m.status === 'live')).toHaveLength(1200);
  });
  // P2C-28 review (cost): a tournament fixture is checked for a decided result while newly idle (up to a day past the
  // 6 h cutoff); one idle longer has been checked every hour already and isn't rebuilt again
  it('only newly idle tournament fixtures are checked for a result', async () => {
    db = fakeDb({ matches: [
      { id: 't-new', status: 'live', tournament_id: 'T1', updated_at: ago(10), scheduled_at: ago(12) },
      { id: 't-old', status: 'live', tournament_id: 'T1', updated_at: ago(40), scheduled_at: ago(42) },
      { id: 'c-old', status: 'live', tournament_id: null, updated_at: ago(40), scheduled_at: ago(42) },
    ], match_events: [] });
    const asked: string[] = [];
    await sweepStaleLiveMatches({ outcome: async (id) => { asked.push(id); return null; } });
    expect(asked.sort()).toEqual(['c-old', 't-new']);
    expect(db.t('matches').find((m) => m.id === 'c-old')!.status).toBe('abandoned');
  });
  // P2C-28 review: a match scored again (or finished) while the sweep was working stays as it is now
  it('a match resumed meanwhile is not abandoned', async () => {
    db = fakeDb({ matches: [{ id: 'c1', status: 'live', tournament_id: null, updated_at: ago(8), scheduled_at: ago(10) }], match_events: [] });
    const r = await sweepStaleLiveMatches({ outcome: async (id) => { const m = db.t('matches').find((x) => x.id === id)!; m.updated_at = new Date().toISOString(); return null; } });
    expect(db.t('matches').find((m) => m.id === 'c1')!.status).toBe('live');
    expect(r.abandoned).toBe(0);
  });
});

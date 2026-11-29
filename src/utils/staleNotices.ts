/**
 * E64-024 · a notice that is no longer true ("You're the umpire for A vs B" after
 * they were taken off) is marked, not deleted: its data gets
 * `no_longer_current: 'true'`, and the app shows it struck through with
 * "No longer your match". Older apps show it as before. Best-effort.
 */
import { supabase } from './supabase';
import { allRows } from './selectAll';

export const NO_LONGER_CURRENT = 'no_longer_current';

/** The notices that told someone they hold a fixture's umpire / scorer seat. */
export const OFFICIAL_SEAT_NOTICES = ['match_official_assigned', 'match_official_named'];

/** Mark `userId`'s notices of these types whose data has every key = value. Returns how many it marked. */
export async function markNoticesNotCurrent(userId: string, types: string[], match: Record<string, string>): Promise<number> {
  try {
    const rows = await allRows<{ id: string; data: Record<string, unknown> | null }>(() => {
      let q: any = supabase.from('notifications').select('id, data').eq('user_id', userId).in('type', types);
      for (const [k, v] of Object.entries(match)) q = q.eq(`data->>${k}`, v);
      return q;
    });
    let marked = 0;
    for (const r of rows) {
      const data = (r.data && typeof r.data === 'object' ? r.data : {}) as Record<string, unknown>;
      if (data[NO_LONGER_CURRENT] === 'true') continue;
      const { error } = await supabase.from('notifications').update({ data: { ...data, [NO_LONGER_CURRENT]: 'true' } }).eq('id', r.id);
      if (!error) marked += 1;
    }
    return marked;
  } catch {
    return 0;
  }
}

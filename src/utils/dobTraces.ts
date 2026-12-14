/**
 * Phase 5 security, re-audit round 7 N2 (14 Dec 2026): birth-date traces outlived the accounts they were about.
 * The account scrub and the 30-day purge null `users.dob`, but the server-only rows that keep a date or an age stayed:
 *  - `dob_change_requests` (the date then and the date asked for) — the row is kept, so its FK cascade never fires;
 *  - `tie_fit_asks.detail` — the snapshot of an order's set (`set_ages`; it held raw dates, `set_dobs`, until this
 *    round) and a crossing's copy of it (`crossed`), on rows never pruned.
 * Now: deleting an account erases its requests and ends its own waiting asks (asked, or asking); and an hourly sweep
 * drops the snapshot once nothing can need it — an ask closed an hour ago, a waiting ask whose tie isn't scheduled any
 * more (it is ended), and a deleted account's age in a waiting ask (that player then counts as not readable: the
 * order needs setting again, as for any player whose consent is gone).
 */
import { supabase } from './supabase';
import { selectAll, selectAllIn } from './selectAll';

/** How long a closed ask keeps its snapshot (a crossing's put-back reads it in the same request). */
export const SNAPSHOT_KEEP_MS = 60 * 60 * 1000;

/** At account deletion (and again at the purge): the person's birth-date requests go, and their waiting tie asks end. */
export async function eraseDobTraces(userId: string): Promise<void> {
  const { error } = await supabase.from('dob_change_requests').delete().eq('user_id', userId);
  if (error) throw new Error('eraseDobTraces: dob requests not erased');
  const now = new Date().toISOString();
  for (const col of ['user_id', 'asked_by']) {
    const { error: aErr } = await supabase.from('tie_fit_asks').update({ status: 'cancelled', decided_at: now }).eq(col, userId).eq('status', 'pending');
    if (aErr) throw new Error('eraseDobTraces: asks not ended');
  }
}

type AskRow = { id: string; match_id: string; status: string; decided_at: string | null; detail: Record<string, unknown> | null };

/** The hourly sweep: drop every snapshot nothing can need any more. Returns how many rows it changed. */
export async function pruneTieAskSnapshots(now: Date = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - SNAPSHOT_KEEP_MS).toISOString();
  const page = (key: string) => selectAll<AskRow>((f, t) => supabase.from('tie_fit_asks').select('id, match_id, status, decided_at, detail')
    .not(`detail->${key}`, 'is', null).order('id').range(f, t));
  const byId = new Map<string, AskRow>();
  for (const r of [...(await page('set_ages')), ...(await page('set_dobs')), ...(await page('crossed'))]) byId.set(r.id, r);
  const rows = [...byId.values()];
  const waiting = rows.filter((r) => r.status === 'pending');
  // waiting asks: their tie's status, and which of the ages they hold are of deleted accounts
  const ms = await selectAllIn<{ id: string; status: string }>(waiting.map((r) => r.match_id), (ids, f, t) => supabase.from('matches').select('id, status').in('id', ids).order('id').range(f, t));
  const scheduled = new Set(ms.filter((m) => m.status === 'scheduled').map((m) => m.id));
  const keys = waiting.flatMap((r) => Object.keys((r.detail?.set_ages ?? {}) as Record<string, unknown>));
  const gone = new Set((await selectAllIn<{ id: string; deleted_at: string | null }>(keys, (ids, f, t) => supabase.from('users').select('id, deleted_at').in('id', ids).order('id').range(f, t)))
    .filter((u) => !!u.deleted_at).map((u) => u.id));
  let changed = 0;
  for (const r of rows) {
    const { set_ages: ages, set_dobs: _raw, crossed: _crossed, ...rest } = (r.detail ?? {}) as Record<string, unknown>;
    void _raw; void _crossed;
    let next: Record<string, unknown> | null = null;
    let end = false;
    if (r.status !== 'pending') {
      if ((r.decided_at ?? '') > cutoff) continue; // a crossing's put-back may still read it
      next = rest;
    } else if (!scheduled.has(r.match_id)) {
      next = rest; end = true; // the tie started, ended or went: nothing can confirm it now
    } else {
      const held = (ages ?? {}) as Record<string, unknown>;
      const dead = Object.keys(held).filter((u) => gone.has(u));
      if (!dead.length && !('set_dobs' in (r.detail ?? {}))) continue;
      next = { ...rest, ...(ages ? { set_ages: Object.fromEntries(Object.entries(held).filter(([u]) => !gone.has(u))) } : {}), ...('crossed' in (r.detail ?? {}) ? { crossed: r.detail!.crossed } : {}) };
    }
    let q = supabase.from('tie_fit_asks').update({ detail: next, ...(end ? { status: 'cancelled', decided_at: now.toISOString() } : {}) }).eq('id', r.id).eq('status', r.status);
    // a waiting ask the setter re-bound meanwhile (a new snapshot) is left for the next sweep
    const bound = r.detail?.asked_dob;
    if (r.status === 'pending') q = typeof bound === 'string' ? q.eq('detail->>asked_dob', bound) : q.is('detail->>asked_dob', null);
    const { error } = await q;
    if (!error) changed++;
  }
  return changed;
}

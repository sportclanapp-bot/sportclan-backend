/**
 * E64 final item 45 (Dipak, 1 Dec 2026: fix the awards race; L3 DC-7) and its L3 review (FC-S1, FC-S2).
 *
 * tournaments.settings is one jsonb object that many paths write a key of: the organiser's picked awards
 * (`awards`), the computed award winners stored at completion (`computed_awards`), the edit screen, draws of lots,
 * deciders, the squad lock, gender marks, Swiss rounds, box-league rounds, a redraw. Each read the object, changed
 * its key and wrote the whole object back, so a write landing between another one's read and its write was lost.
 *
 * Every write of settings now goes through `writeSettings`: the object carries a revision stamp (`rev`, a short
 * random token, new on every write), and a write lands only on the revision it was built from
 * (`settings->>rev = <rev read>`, or `is null` before the first stamped write). A miss means someone wrote in between:
 * the settings are read again and the change rebuilt on them, so every other path's keys are kept as they are now —
 * never recomputed. The filter is a few dozen characters whatever the settings hold (FC-S1: comparing the award lists
 * themselves put them in the request URL). No migration: it works on the live database as it is.
 */
import { randomUUID } from 'crypto';
import { supabase } from './supabase';
import { settingsOf, type TournamentSettings } from './tournamentSettings';

/** The settings key holding the revision stamp. Server-owned: no client sends it (an unknown key is refused). */
export const SETTINGS_REV = 'rev';

/** How many times a write is tried while others keep writing (each writes once per request, so 2 is the usual most). */
export const SETTINGS_WRITE_TRIES = 5;

const revOf = (raw: unknown): string | null => {
  const r = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>)[SETTINGS_REV] : undefined;
  return typeof r === 'string' && r ? r : null;
};

type Narrowable<Q> = { eq(column: string, value: unknown): Q; is(column: string, value: null): Q };

/** `q` (an update of tournaments) narrowed to the settings revision in `raw` (the stored settings read). */
export function sameRevision<Q extends Narrowable<Q>>(q: Q, raw: unknown): Q {
  const r = revOf(raw);
  return r === null ? q.is(`settings->>${SETTINGS_REV}`, null) : q.eq(`settings->>${SETTINGS_REV}`, r);
}

/** The row a write is built from: its settings, and its updated_at (for a caller that compares it). */
export type SettingsRow = { settings?: unknown; updated_at?: string | null };

export type SettingsWriteOptions = {
  /** The row as the caller already read it: the first try is built on it, with no read of its own. */
  read?: SettingsRow;
  /** Other columns written in the same update. */
  columns?: Record<string, unknown>;
  /** The caller's own compare-and-set on the update. A miss with the settings revision unchanged is 'declined'
   *  (the caller's condition no longer holds); with it moved, the settings are read again and rebuilt. */
  narrow?: (q: any) => any; // eslint-disable-line @typescript-eslint/no-explicit-any
  /** Columns returned for the written row (default 'id'). */
  select?: string;
};

export type SettingsWriteResult<R> =
  | { ok: true; settings: TournamentSettings; row: R }
  | { ok: false; reason: 'missing' | 'declined' };

/**
 * Build the new settings from the stored ones and write them, landing only on the revision they were built from;
 * on a miss read again and rebuild. `build` returns null to write nothing ('declined': e.g. its own condition no
 * longer holds, or what is stored is newer). 'missing': no such tournament. Throws a write's error, or when the
 * settings changed on every try.
 */
export async function writeSettings<R = { id: string }>(
  tournamentId: string,
  build: (cur: TournamentSettings, row: SettingsRow) => TournamentSettings | null,
  opts: SettingsWriteOptions = {},
): Promise<SettingsWriteResult<R>> {
  let missed: SettingsRow | null = null; // the row the last write was built on, when it missed
  for (let i = 0; i < SETTINGS_WRITE_TRIES; i++) {
    let row: SettingsRow | null;
    if (i === 0 && opts.read) row = opts.read;
    else {
      const { data, error } = await supabase.from('tournaments').select('settings, updated_at').eq('id', tournamentId).maybeSingle();
      if (error) throw error;
      row = (data as SettingsRow | null) ?? null;
    }
    if (!row) return { ok: false, reason: 'missing' };
    // The settings revision didn't move, so the miss was the caller's own compare-and-set: nothing to redo.
    if (missed && opts.narrow && revOf(row.settings) === revOf(missed.settings)) return { ok: false, reason: 'declined' };
    const next = build(settingsOf({ settings: row.settings }), row);
    if (!next) return { ok: false, reason: 'declined' };
    const settings = { ...next, [SETTINGS_REV]: randomUUID().slice(0, 8) } as TournamentSettings;
    let q = supabase.from('tournaments').update({ ...(opts.columns ?? {}), settings }).eq('id', tournamentId);
    if (opts.narrow) q = opts.narrow(q);
    const { data, error } = await sameRevision(q, row.settings).select(opts.select ?? 'id').maybeSingle();
    if (error) throw error;
    if (data) return { ok: true, settings, row: data as R };
    missed = row;
  }
  throw new Error('The tournament’s settings kept changing; not saved.');
}

/**
 * E64 final item 45 (Dipak, 1 Dec 2026: fix the awards race; L3 DC-7). Two keys of tournaments.settings are
 * written on their own by different paths: `computed_awards` when a tournament completes (honours ·
 * storeComputedAwards, often in the background) and `awards` when the organiser saves picked awards (awards ·
 * setAwards). Each write is a read-merge-write of the whole settings object, so one landing between the other's
 * read and write was lost (the organiser's picks, or the stored computed winners).
 *
 * The write now lands only while those keys are still what was read (PostgREST compares `settings->key` as jsonb,
 * or `is null` for a missing key); a miss means the other path wrote meanwhile, so the settings are read again and
 * the merge redone. No migration: the filter works on the live database as it is. Stored values are never
 * recomputed here — a retry carries the other path's value over as it is.
 */
import { supabase } from './supabase';
import { settingsOf, type TournamentSettings } from './tournamentSettings';

/** The settings keys written by one path while the others read-merge-write the whole object. */
export const GUARDED_SETTINGS_KEYS = ['awards', 'computed_awards'] as const;

type Filterable<Q> = { filter(column: string, operator: string, value: unknown): Q; is(column: string, value: null): Q };

/** `q` (an update of tournaments) narrowed to the row whose guarded keys are still as in `raw` (the stored settings read). */
export function keysUnchanged<Q extends Filterable<Q>>(q: Q, raw: unknown): Q {
  const s = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  let out = q;
  for (const k of GUARDED_SETTINGS_KEYS) {
    out = s[k] === undefined ? out.is(`settings->${k}`, null) : out.filter(`settings->${k}`, 'eq', JSON.stringify(s[k]));
  }
  return out;
}

/** How many times a write is tried while the other path keeps writing (it writes once per save, so 2 is the usual most). */
export const SETTINGS_WRITE_TRIES = 5;

/**
 * Read tournaments.settings, build the new settings from them and write — landing only on the settings as read
 * (the guarded keys); read again and rebuild on a miss. `null`: no such tournament. Throws a write's error, or
 * when the keys changed on every try.
 */
export async function writeSettingsGuarded(
  tournamentId: string,
  build: (cur: TournamentSettings) => TournamentSettings,
): Promise<TournamentSettings | null> {
  for (let i = 0; i < SETTINGS_WRITE_TRIES; i++) {
    const { data: row, error: readErr } = await supabase.from('tournaments').select('settings').eq('id', tournamentId).maybeSingle();
    if (readErr) throw readErr;
    if (!row) return null;
    const raw = (row as { settings?: unknown }).settings;
    const next = build(settingsOf({ settings: raw }));
    const { data, error } = await keysUnchanged(supabase.from('tournaments').update({ settings: next }).eq('id', tournamentId), raw).select('id');
    if (error) throw error;
    if (Array.isArray(data) && data.length > 0) return next;
  }
  throw new Error('The tournament’s settings kept changing; not saved.');
}

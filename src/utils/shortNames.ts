/**
 * QUEUE 00d · AD-SHORTNAME-SCOPE (Dipak, 19 Dec 2026): a team's SHORT name is unique only within one tournament — the
 * tournament and all its events / brackets. Across tournaments, sports and the whole app the same short name may
 * repeat (nothing checks it there: no unique key, no check on team create / edit); full team names may always repeat.
 * Only a short name chosen now, for a team made now, is checked — an existing team keeps its own (F-R1-15).
 */
import { supabase } from './supabase';
import { selectAllIn } from './selectAll';
import { familyIds } from './tournamentEvents';

/** The entries that hold a place in a tournament (a rejected / withdrawn team's short name is free again). */
const HOLDING = ['pending', 'approved', 'waitlisted'];

/**
 * The short names already used in this tournament — it, its parent and every event of the parent — lower-cased, each to
 * the name of a team that has it. Every row is read (pages, ids in chunks); a failed read throws (never "none taken").
 */
export async function shortNamesTaken(tournamentId: string): Promise<Map<string, string>> {
  const ids = await familyIds(tournamentId);
  const entries = await selectAllIn<{ team_id: string | null }>(ids, (c, from, to) => supabase.from('tournament_entries')
    .select('team_id').in('tournament_id', c).in('status', HOLDING).order('id').range(from, to) as never);
  const teamIds = [...new Set(entries.map((e) => e.team_id).filter((x): x is string => !!x))];
  const teams = teamIds.length ? await selectAllIn<{ id: string; name: string | null; short_name: string | null }>(teamIds, (c, from, to) => supabase.from('teams')
    .select('id, name, short_name').in('id', c).order('id').range(from, to) as never) : [];
  const taken = new Map<string, string>();
  for (const t of teams) {
    const k = String(t.short_name ?? '').trim().toLowerCase();
    if (k && !taken.has(k)) taken.set(k, String(t.name ?? 'another team'));
  }
  return taken;
}

/** The refusal when a captain's new team would take a short name already used in the tournament (they pick another). */
export const shortNameTakenBody = (short: string) => ({
  error: `Short name ${short} is already taken in this tournament — pick another.`,
  code: 'SHORT_NAME_TAKEN',
  short_name: short,
});

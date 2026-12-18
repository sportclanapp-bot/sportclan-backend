/**
 * Phase 5 security SEC-W-3 (S-5, Dipak 12 Dec 2026): an organiser could read anyone's exact birth date by bisection —
 * move their own event's age limit a day at a time and preview the player. The age, birth-date and gender limits now
 * lock once the event has an entry, or once an organiser's check (add, paste preview, entry check) has run the age
 * limits against a player whose date of birth is private (`settings.eligibilityLockedAt`, stamped here once).
 */
import { supabase } from './supabase';
import { writeSettings } from './settingsKeys';
import { hasAgeRule, settingsOf, type Category } from './tournamentSettings';

/** Stamp the lock (once). Best effort: a failed write never fails the check that asked for it. */
export async function lockEligibility(tournamentId: string): Promise<void> {
  try {
    const at = new Date().toISOString();
    await writeSettings(tournamentId, (cur) => (cur.eligibilityLockedAt ? null : { ...cur, eligibilityLockedAt: at }));
  } catch { /* best effort */ }
}

/** An organiser's check ran `category` against these players: stamp the lock when an age limit met a private DOB. */
export async function noteOrganiserCheck(tournament: { id: string; settings?: unknown }, category: Category | null | undefined, players: Array<{ dobPrivate?: boolean; isSelf?: boolean }>): Promise<void> {
  if (!hasAgeRule(category) || settingsOf(tournament).eligibilityLockedAt) return;
  if (players.some((p) => p.dobPrivate && !p.isSelf)) await lockEligibility(tournament.id);
}

/** Is the event's eligibility (age / birth date / gender) locked: stamped, or an entry exists (any status)? */
export async function eligibilityLocked(tournament: { id: string; settings?: unknown }): Promise<boolean> {
  if (settingsOf(tournament).eligibilityLockedAt) return true;
  const { count } = await supabase.from('tournament_entries').select('id', { count: 'exact', head: true }).eq('tournament_id', tournament.id);
  return (count ?? 0) > 0;
}

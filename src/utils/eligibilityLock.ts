/**
 * Phase 5 security SEC-W-3 (S-5, Dipak 12 Dec 2026): an organiser could read anyone's exact birth date by bisection —
 * move their own event's age limit a day at a time and preview the player. The age, birth-date and gender limits now
 * lock once the event has an entry, or once an organiser's check (add, paste preview, entry check) has run the age
 * limits against a player whose date of birth is private (`settings.eligibilityLockedAt`, stamped here once).
 *
 * SEC-W-3b (audit B1, 13 Dec 2026 — the lock alone left three ways in: move the START DATE instead of the limit; ask
 * from a second account, whose partner invite read the verdict and never locked; and one yes / no per event, events
 * being free). Now:
 *  - the date ages are counted on is frozen with the limits (`settings.eligibilityAgeOn`): a start date moved after
 *    the lock moves nothing;
 *  - a check run by anyone other than the player never reads a verdict off that player's PRIVATE birth date. The age
 *    parts skip them (`ageUnchecked`) and they are asked to confirm they fit — a tournament_invites row of kind
 *    'eligibility'. The one acting sees "Sent — <name> confirms they fit this event" whatever the birth date is. The
 *    player's own check runs when they act (accept the invitation, enter, send or accept a partner request) and its
 *    refusal goes to them alone. A player whose own check passed is recorded as confirmed (an accepted 'eligibility'
 *    row) — the limits and the reference date are locked from then on, so it stays true.
 */
import { supabase } from './supabase';
import { writeSettings } from './settingsKeys';
import { hasAgeRule, settingsOf, ageReferenceYmd, type Category } from './tournamentSettings';
import { createInvite } from './tournamentInvites';

type LockTarget = { id: string; settings?: unknown; start_date?: string | null };

/** Stamp the lock (once) and freeze the age reference date with it. Best effort: a failed write never fails the check that asked for it. */
export async function lockEligibility(tournament: LockTarget | string): Promise<void> {
  try {
    const t = typeof tournament === 'string' ? await loadLockTarget(tournament) : tournament;
    if (!t) return;
    const at = new Date().toISOString();
    await writeSettings(t.id, (cur) => (cur.eligibilityLockedAt && cur.eligibilityAgeOn ? null
      : { ...cur, eligibilityLockedAt: cur.eligibilityLockedAt ?? at, eligibilityAgeOn: cur.eligibilityAgeOn ?? ageReferenceYmd({ start_date: t.start_date ?? null, settings: cur }) }));
  } catch { /* best effort */ }
}
async function loadLockTarget(id: string): Promise<LockTarget | null> {
  const { data } = await supabase.from('tournaments').select('id, settings, start_date').eq('id', id).maybeSingle();
  return (data as LockTarget | null) ?? null;
}

/** An organiser's check ran `category` against these players: stamp the lock when an age limit met a private DOB. */
export async function noteOrganiserCheck(tournament: LockTarget, category: Category | null | undefined, players: Array<{ dobPrivate?: boolean; isSelf?: boolean; ageUnchecked?: boolean }>): Promise<void> {
  if (!hasAgeRule(category) || settingsOf(tournament).eligibilityLockedAt) return;
  if (players.some((p) => (p.dobPrivate || p.ageUnchecked) && !p.isSelf)) await lockEligibility(tournament);
}

/** Is the event's eligibility (age / birth date / gender) locked: stamped, or an entry exists (any status)? */
export async function eligibilityLocked(tournament: { id: string; settings?: unknown }): Promise<boolean> {
  if (settingsOf(tournament).eligibilityLockedAt) return true;
  const { count } = await supabase.from('tournament_entries').select('id', { count: 'exact', head: true }).eq('tournament_id', tournament.id);
  return (count ?? 0) > 0;
}

/** SEC-W-3b: of these players, the ones who confirmed they fit this event themselves (their own check passed). */
export async function fitConfirmed(tournamentId: string, userIds: string[]): Promise<Set<string>> {
  if (userIds.length === 0) return new Set();
  const { data, error } = await supabase.from('tournament_invites').select('user_id')
    .eq('kind', 'eligibility').eq('tournament_id', tournamentId).eq('status', 'accepted').in('user_id', [...new Set(userIds)]);
  if (error) throw new Error('fitConfirmed: read failed'); // never "confirmed" on a failed read
  return new Set(((data ?? []) as Array<{ user_id: string }>).map((r) => r.user_id));
}

/** SEC-W-3b: the player's own check passed while they acted — record it (once) and lock the limits with it. */
export async function recordFit(tournament: LockTarget, userId: string): Promise<void> {
  try {
    if ((await fitConfirmed(tournament.id, [userId])).has(userId)) return;
    await supabase.from('tournament_invites').insert({ kind: 'eligibility', tournament_id: tournament.id, user_id: userId, invited_by: userId, status: 'accepted', decided_at: new Date().toISOString() });
    await lockEligibility(tournament);
  } catch { /* best effort: without the record they are simply asked again */ }
}

/** SEC-W-3b: ask these players to confirm they fit (one waiting invitation each; asking again sends nothing twice).
 *  `replay`: what to do once every one of them has confirmed (the organiser's add of a player / pair). */
export async function askToConfirmFit(tournament: LockTarget & { name?: string | null }, userIds: string[], invitedBy: string, replay?: Record<string, unknown>): Promise<void> {
  await lockEligibility(tournament); // the limits and the reference date stay as they were asked about
  const { data: me } = await supabase.from('users').select('name').eq('id', invitedBy).maybeSingle();
  const by = (me as { name?: string | null } | null)?.name ?? 'Someone';
  for (const u of [...new Set(userIds)]) {
    if (u === invitedBy) continue;
    await createInvite({
      kind: 'eligibility', tournamentId: tournament.id, userId: u, invitedBy, options: replay ?? null,
      title: 'Confirm you fit this event',
      body: `${by} wants you in ${tournament.name ?? 'a tournament'}. It has an age limit and your birth date is private, so you confirm you fit it — under Invitations.`,
    });
  }
}

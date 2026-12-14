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

/**
 * SEC-W-3c (re-audit B1-a, 14 Dec 2026): an entry of two under a combined-age rule — the pair a confirmation must be
 * for (its two ids, sorted), else null. A player who confirmed they fit on their own (or with another partner) said
 * nothing about THIS pair: once "confirmed" opened every later check, an organiser or a second account paired her
 * with puppets of chosen ages and read the pair-age yes / no off her private birth date.
 */
export function fitPair(category: Category | null | undefined, userIds: string[]): string[] | null {
  return category?.pairAgeMin != null && userIds.length === 2 && userIds[0] !== userIds[1] ? [...userIds].sort() : null;
}
const pairKey = (pair: unknown): string | null => (Array.isArray(pair) && pair.length === 2 && pair.every((x) => typeof x === 'string') ? [...pair].sort().join('+') : null);
/** Each player's confirmations in this event: '*' (they fit, their own check), and 'a+b' for each pair they confirmed. */
export async function fitRecords(tournamentId: string, userIds: string[]): Promise<Map<string, Set<string>>> {
  const out = new Map<string, Set<string>>();
  if (userIds.length === 0) return out;
  const { data, error } = await supabase.from('tournament_invites').select('user_id, options')
    .eq('kind', 'eligibility').eq('tournament_id', tournamentId).eq('status', 'accepted').in('user_id', [...new Set(userIds)]);
  if (error) throw new Error('fitConfirmed: read failed'); // never "confirmed" on a failed read
  for (const r of (data ?? []) as Array<{ user_id: string; options?: { pair?: unknown } | null }>) {
    const s = out.get(r.user_id) ?? new Set<string>();
    s.add('*');
    const k = pairKey(r.options?.pair);
    if (k) s.add(k);
    out.set(r.user_id, s);
  }
  return out;
}
/** SEC-W-3c: confirmed for this check — they fit (their own check) and, for a pair under a combined-age rule, THIS pair. */
export function fitFor(records: Map<string, Set<string>>, userId: string, pair: string[] | null): boolean {
  const s = records.get(userId);
  if (!s) return false;
  return pair ? s.has(pairKey(pair)!) : s.has('*');
}
/** SEC-W-3b: of these players, the ones who confirmed they fit this event themselves (their own check passed) —
 *  SEC-W-3c: for `pair` (an entry of two under a combined-age rule), the ones who confirmed that pair. */
export async function fitConfirmed(tournamentId: string, userIds: string[], pair: string[] | null = null): Promise<Set<string>> {
  const recs = await fitRecords(tournamentId, userIds);
  return new Set(userIds.filter((u) => fitFor(recs, u, pair)));
}

/** SEC-W-3b: the player's own check passed while they acted — record it (once) and lock the limits with it.
 *  SEC-W-3c: `pair` — they acted for this pair (a combined-age rule): recorded for it, so a later check of the same
 *  pair by someone else (the partner's accept, the organiser's approval, the draw) needn't ask again. */
export async function recordFit(tournament: LockTarget, userId: string, pair: string[] | null = null): Promise<void> {
  try {
    if ((await fitConfirmed(tournament.id, [userId], pair)).has(userId)) return;
    await supabase.from('tournament_invites').insert({ kind: 'eligibility', tournament_id: tournament.id, user_id: userId, invited_by: userId, status: 'accepted', decided_at: new Date().toISOString(), options: pair ? { pair } : null });
    await lockEligibility(tournament);
  } catch { /* best effort: without the record they are simply asked again */ }
}

/** SEC-W-3b: ask these players to confirm they fit (one waiting invitation each; asking again sends nothing twice).
 *  `replay`: what to do once every one of them has confirmed (the organiser's add of a player / pair).
 *  SEC-W-3c: `pair` — the entry is a pair under a combined-age rule: they confirm THIS pair (their confirm runs the
 *  pair's check as their own). */
export async function askToConfirmFit(tournament: LockTarget & { name?: string | null }, userIds: string[], invitedBy: string, replay?: Record<string, unknown>, pair?: string[] | null): Promise<void> {
  await lockEligibility(tournament); // the limits and the reference date stay as they were asked about
  const { data: me } = await supabase.from('users').select('name').eq('id', invitedBy).maybeSingle();
  const by = (me as { name?: string | null } | null)?.name ?? 'Someone';
  for (const u of [...new Set(userIds)]) {
    if (u === invitedBy) continue;
    const options = replay || pair ? { ...(replay ?? {}), ...(pair ? { pair } : {}) } : null;
    const r = await createInvite({
      kind: 'eligibility', tournamentId: tournament.id, userId: u, invitedBy, options,
      title: 'Confirm you fit this event',
      body: `${by} wants you in ${tournament.name ?? 'a tournament'}. It has an age limit and your birth date is private, so you confirm you fit it — under Invitations.`,
    });
    // Re-audit F-1: asked again while an ask waits — the newest ask that says what to do (a replay, a pair) is what
    // their confirm completes (it used to keep the first add's replay: the organiser changed the pair, the old one was
    // entered; a waiting team-entry ask meant a later add never completed). Still one waiting ask, nothing sent twice.
    const waiting = (r.body as { already?: boolean; invite?: { id?: string; options?: unknown; invited_by?: string | null } }).already ? (r.body as { invite?: { id?: string; options?: unknown; invited_by?: string | null } }).invite : null;
    if (waiting?.id && options && (JSON.stringify(waiting.options ?? null) !== JSON.stringify(options) || waiting.invited_by !== invitedBy)) {
      await supabase.from('tournament_invites').update({ options, invited_by: invitedBy }).eq('id', waiting.id).eq('status', 'pending');
    }
  }
}

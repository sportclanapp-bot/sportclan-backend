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
import { createHmac } from 'crypto';
import { supabase } from './supabase';
import { notifyUsers } from './notify';
import { writeSettings } from './settingsKeys';
import { hasAgeRule, settingsOf, ageReferenceYmd, type Category } from './tournamentSettings';
import { createInvite } from './tournamentInvites';
import { selectAll } from './selectAll';

type LockTarget = { id: string; settings?: unknown; start_date?: string | null };

/** Stamp the lock (once) and freeze the age reference date with it. Never throws; a failed write never fails a check
 *  that only notes it. Re-audit round 8 B2 (SEC-W-3m): returns whether the stamp — the lock AND the age-on day — is in
 *  place. The rows (R1) held the lock when this write failed, but nothing held the DAY: a confirmation made then let a
 *  later start-date move (a postponement) re-read her private date on a day the organiser chose. A confirmation, an ask
 *  and a confirm's record are now made only when this returns true (`recordFit`, `askToConfirmFit`, `confirmFit`). */
export async function lockEligibility(tournament: LockTarget | string): Promise<boolean> {
  try {
    const t = typeof tournament === 'string' ? await loadLockTarget(tournament) : tournament;
    if (!t) return false;
    const at = new Date().toISOString();
    const w = await writeSettings(t.id, (cur) => (cur.eligibilityLockedAt && cur.eligibilityAgeOn ? null
      : { ...cur, eligibilityLockedAt: cur.eligibilityLockedAt ?? at, eligibilityAgeOn: cur.eligibilityAgeOn ?? ageReferenceYmd({ start_date: t.start_date ?? null, settings: cur }) }));
    return w.ok || w.reason === 'declined'; // declined: both were stamped already
  } catch { return false; }
}

/** SEC-W-3m: before an event's start date moves (an edit, a postponement, its tournament's shared dates) — the day ages
 *  are counted on, frozen from the start date it has NOW, when the event is locked and age-limited but the day isn't
 *  stamped; null when nothing needs freezing. One rule for every start-date writer. */
export async function ageDayToFreeze(t: LockTarget): Promise<string | null> {
  const s = settingsOf(t);
  if (s.eligibilityAgeOn || !hasAgeRule(s.category)) return null;
  if (!(await eligibilityLocked(t))) return null;
  return ageReferenceYmd(t);
}
/** SEC-W-3m: freeze it as its own write (a writer that can't fold it into the move's own write). False: it had to be
 *  frozen and wasn't — the move must not go ahead. */
export async function freezeAgeDay(t: LockTarget): Promise<boolean> {
  try {
    if (!(await ageDayToFreeze(t))) return true;
  } catch { return false; }
  return lockEligibility(t);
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

/** Is the event's eligibility (age / birth date / gender) locked: stamped, or an entry exists (any status)?
 *  Round-6 class sweep (R1): or anyone was asked to confirm they fit, or confirmed it (an `eligibility` row, any
 *  status). The stamp is written best effort, so a confirmation made while it failed (an organiser racing settings
 *  saves) left the limits and the age-on day movable — and a later check read her private date against new ones. The
 *  rows themselves now hold the lock. A failed read counts as locked (fails closed). */
export async function eligibilityLocked(tournament: { id: string; settings?: unknown }): Promise<boolean> {
  if (settingsOf(tournament).eligibilityLockedAt) return true;
  const { count, error } = await supabase.from('tournament_entries').select('id', { count: 'exact', head: true }).eq('tournament_id', tournament.id);
  if (error || (count ?? 0) > 0) return true;
  const { count: asked, error: aErr } = await supabase.from('tournament_invites').select('id', { count: 'exact', head: true }).eq('tournament_id', tournament.id).eq('kind', 'eligibility');
  return !!aErr || (asked ?? 0) > 0;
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
/**
 * SEC-W-3c follow-up: a pair's confirmation holds only while the partner's birth date is the one it was confirmed with.
 * The partner's birth date is theirs to change — an organiser who paired himself with her once could move his own
 * birth date and re-add the same pair, reading her private date again on every try. Kept as a one-way fingerprint
 * (the event, the partner, the date) — no birth date is copied into the record.
 */
export const dobPrint = (tournamentId: string, userId: string, dob: string | null | undefined): string =>
  createHmac('sha256', dobPrintKey()).update(`${tournamentId}:${userId}:${String(dob ?? '').slice(0, 10)}`).digest('hex').slice(0, 24);
/** Re-audit round 8 N4: the fingerprint was an unkeyed hash — ~40,000 plausible dates tried offline gave the date back
 *  from the row. It is keyed with a server secret now (DOB_PRINT_KEY). Unset in production, every fingerprint (so every
 *  check that needs one) fails — closed, never a public default; outside production a fixed development key. */
export const DEV_DOB_PRINT_KEY = 'dev-dob-print-key-change-me';
export function dobPrintKey(): string {
  const k = process.env.DOB_PRINT_KEY;
  if (k && k.length >= 16) return k;
  if (process.env.NODE_ENV === 'production') throw new Error('DOB_PRINT_KEY must be set (16+ characters) in production — birth-date fingerprints refuse the development key.');
  return DEV_DOB_PRINT_KEY;
}
type PairRec = Record<string, string>; // partner id → dobPrint when confirmed
/** One confirmation: `own` — re-audit round 8 B1 (SEC-W-3l): the person's OWN birth-date fingerprint when their check
 *  passed; `pair` / `dobs` — the pair it was for and the partner's fingerprint (SEC-W-3c). */
type FitRec = { own: string; pair: string | null; dobs: PairRec | null };
export type FitRecords = Map<string, FitRec[]>;
/** Each player's confirmations in this event (their own check passed), each bound to their own birth date then and,
 *  for a pair, to the partner's. */
export async function fitRecords(tournamentId: string, userIds: string[]): Promise<FitRecords> {
  const out: FitRecords = new Map();
  if (userIds.length === 0) return out;
  const { data, error } = await supabase.from('tournament_invites').select('user_id, options')
    .eq('kind', 'eligibility').eq('tournament_id', tournamentId).eq('status', 'accepted').in('user_id', [...new Set(userIds)]);
  if (error) throw new Error('fitConfirmed: read failed'); // never "confirmed" on a failed read
  for (const r of (data ?? []) as Array<{ user_id: string; options?: { pair?: unknown; dobs?: unknown; lapsed?: unknown; own?: unknown } | null }>) {
    if (r.options?.lapsed) continue; // SEC-W-3 root fix: made on a date of birth an approved change replaced
    // SEC-W-3l: a record that doesn't say which birth date of theirs it was made on (made before this round, or an
    // accepted ask — the record is written next to it) counts as lapsed: they are asked again, their own act decides
    const own = r.options?.own;
    if (typeof own !== 'string' || !own) continue;
    const dobs = r.options?.dobs;
    out.set(r.user_id, [...(out.get(r.user_id) ?? []), { own, pair: pairKey(r.options?.pair), dobs: dobs && typeof dobs === 'object' && !Array.isArray(dobs) ? dobs as PairRec : null }]);
  }
  return out;
}
/** SEC-W-3c: confirmed for this check — they fit (their own check) and, for a pair under a combined-age rule, THIS
 *  pair, with the partner's birth date as it was then (`dobOf`: the partner's current one).
 *  Re-audit round 8 B1 (SEC-W-3l): and THEIR OWN birth date is the one the record was made on. It was bound to nothing
 *  of theirs: her own free change inside the 7 days, or an approved change before (or without) its re-check, left the
 *  record standing and the organiser's / a captain's next check read her NEW private date ("doesn't meet this event's
 *  rules" or approved). Any change of her date now lapses the record by itself — she is asked again. */
export function fitFor(records: FitRecords, tournamentId: string, userId: string, pair: string[] | null, dobOf: (id: string) => string | null | undefined): boolean {
  const recs = (records.get(userId) ?? []).filter((r) => r.own === dobPrint(tournamentId, userId, dobOf(userId)));
  if (!recs.length) return false;
  if (!pair) return true;
  const others = pair.filter((x) => x !== userId);
  const k = pairKey(pair);
  return recs.some((r) => r.pair === k && !!r.dobs && others.every((o) => r.dobs![o] === dobPrint(tournamentId, o, dobOf(o))));
}
/** SEC-W-3 root fix (Dipak, 14 Dec 2026): an admin approved a change of this person's date of birth. Each of their
 *  confirmations (that they fit an event, or a pair) was their own check on the OLD date: it no longer counts (kept,
 *  marked `lapsed`). The next check of an entry they are in asks them again — their own act decides on the new date —
 *  and a partner's confirmation bound to their old date's fingerprint has lapsed with it already. */
export async function lapseFitRecords(userId: string): Promise<void> {
  const rows = await selectAll<{ id: string; options: Record<string, unknown> | null }>((f, t) => supabase.from('tournament_invites').select('id, options')
    .eq('kind', 'eligibility').eq('user_id', userId).eq('status', 'accepted').order('id').range(f, t));
  const at = new Date().toISOString();
  for (const r of rows) {
    if (r.options?.lapsed) continue;
    const { error } = await supabase.from('tournament_invites').update({ options: { ...(r.options ?? {}), lapsed: at } }).eq('id', r.id).eq('status', 'accepted');
    if (error) throw new Error('lapseFitRecords: write failed');
  }
}
/** The birth date of a player as the caller read it — once for the whole decision (re-audit round 4 B2). */
export type DobOf = (id: string) => string | null | undefined;
/** SEC-W-3b: of these players, the ones who confirmed they fit this event themselves (their own check passed) —
 *  SEC-W-3c: for `pair` (an entry of two under a combined-age rule), the ones who confirmed that pair (as it is now).
 *  B1-a-2 (re-audit round 4 B2): the fingerprints are compared on `dobOf` — the birth dates the caller's check reads.
 *  It used to read them again itself: a save of her own date landing between the two reads let a record bound to date
 *  X count while the check read the other player's private date against date Y, her choice. */
export async function fitConfirmed(tournamentId: string, userIds: string[], pair: string[] | null, dobOf: DobOf): Promise<Set<string>> {
  const recs = await fitRecords(tournamentId, userIds);
  return new Set(userIds.filter((u) => fitFor(recs, tournamentId, u, pair, dobOf)));
}

/** SEC-W-3b: the player's own check passed while they acted — record it (once) and lock the limits with it.
 *  SEC-W-3c: `pair` — they acted for this pair (a combined-age rule): recorded for it, so a later check of the same
 *  pair by someone else (the partner's accept, the organiser's approval, the draw) needn't ask again. */
export async function recordFit(tournament: LockTarget, userId: string, pair: string[] | null, /** B1-a-2: the dates the check ran on */ dobOf: DobOf): Promise<boolean> {
  try {
    if ((await fitConfirmed(tournament.id, [userId], pair, dobOf)).has(userId)) return true;
    const dobs = pair ? Object.fromEntries(pair.filter((x) => x !== userId).map((o) => [o, dobPrint(tournament.id, o, dobOf(o))])) : null;
    // R1: the lock first, then the record (which holds the lock too). SEC-W-3m: and the day — no record without it.
    if (!(await lockEligibility(tournament))) return false;
    // SEC-W-3l: bound to her own birth date as this check read it — any change of it lapses the record
    const own = dobPrint(tournament.id, userId, dobOf(userId));
    const { error } = await supabase.from('tournament_invites').insert({ kind: 'eligibility', tournament_id: tournament.id, user_id: userId, invited_by: userId, status: 'accepted', decided_at: new Date().toISOString(), options: pair ? { own, pair, dobs } : { own } });
    return !error;
  } catch { return false; /* best effort: without the record they are simply asked again */ }
}

/** SEC-W-3b: ask these players to confirm they fit (one waiting invitation each; asking again sends nothing twice).
 *  `replay`: what to do once every one of them has confirmed (the organiser's add of a player / pair).
 *  SEC-W-3c: `pair` — the entry is a pair under a combined-age rule: they confirm THIS pair (their confirm runs the
 *  pair's check as their own). */
export type NotAsked = { status: number; body: { error: string; code: string } };
/** Re-audit round 5 N3 (F-1e): what the asker is told when someone couldn't be asked (null: everyone was, or still is,
 *  asked). Three rewrites missed in a row — every one raced by another — used to give up silently while the add said
 *  "sent"; an invitation that couldn't be made (blocked, not saved) was dropped the same way. */
const TRY_AGAIN: NotAsked = { status: 503, body: { error: 'That didn’t go through just now — try again.', code: 'TRY_AGAIN' } };
export async function askToConfirmFit(tournament: LockTarget & { name?: string | null }, userIds: string[], invitedBy: string, replay?: Record<string, unknown>, pair?: string[] | null): Promise<NotAsked | null> {
  // the limits and the reference date stay as they were asked about — SEC-W-3m: not stamped, nobody is asked
  if (!(await lockEligibility(tournament))) return TRY_AGAIN;
  const { data: me } = await supabase.from('users').select('name').eq('id', invitedBy).maybeSingle();
  const by = (me as { name?: string | null } | null)?.name ?? 'Someone';
  for (const u of [...new Set(userIds)]) {
    if (u === invitedBy) continue;
    const options = replay || pair ? { ...(replay ?? {}), ...(pair ? { pair } : {}) } : null;
    let asked = false;
    for (let attempt = 0; attempt < 3; attempt++) {
      const r = await createInvite({
        kind: 'eligibility', tournamentId: tournament.id, userId: u, invitedBy, options,
        title: 'Confirm you fit this event',
        // re-audit round 3 G2: no claim about their birth date's privacy (an unknown account asked from a pasted list may show it)
        body: `${by} wants you in ${tournament.name ?? 'a tournament'}. It has an age limit, so you confirm you fit it yourself — under Invitations.`,
      });
      if (r.status !== 200) return { status: r.status, body: { error: String((r.body as { error?: unknown }).error ?? TRY_AGAIN.body.error), code: String((r.body as { code?: unknown }).code ?? TRY_AGAIN.body.code) } };
      asked = true;
      // Re-audit F-1: asked again while an ask waits — the newest ask that says what to do (a replay, a pair) is what
      // their confirm completes (it used to keep the first add's replay: the organiser changed the pair, the old one was
      // entered; a waiting team-entry ask meant a later add never completed). Still one waiting ask, nothing sent twice.
      const waiting = (r.body as { already?: boolean; invite?: { id?: string; options?: unknown; invited_by?: string | null } }).already ? (r.body as { invite?: { id?: string; options?: unknown; invited_by?: string | null } }).invite : null;
      const wOpts = (waiting?.options ?? null) as { rev?: unknown; replay?: unknown } | null;
      const { rev: _rev, ...wBare } = wOpts ?? {}; void _rev;
      if (!(waiting?.id && options && (JSON.stringify(wOpts ? wBare : null) !== JSON.stringify(options) || waiting.invited_by !== invitedBy))) break;
      asked = false; // a waiting ask to rewrite: asked once the rewrite lands
      // Re-audit round 3 G3 (F-1b): an ask that only names a pair (a partner request's accept, a captain's entry, a
      // draw or approval) doesn't drop a waiting add — the asker's own flow asks again once this one is answered.
      // Re-audit round 4 N2 (F-1c): the organiser's own pair-only ask too (it dropped his own waiting add, untold).
      const fromOther = !!waiting.invited_by && waiting.invited_by !== invitedBy;
      if (wOpts?.replay && !replay) { asked = true; break; } // still asked: the waiting add stays
      // the request changed: `rev` marks it, so an accept must show it was looked at again (tournamentInvites: seen).
      // F-1c: compare-and-set on the version read — answered or rewritten meanwhile, nothing is overwritten: ask afresh
      let w = supabase.from('tournament_invites').update({ options: { ...options, rev: Number(wOpts?.rev ?? 0) + 1 }, invited_by: invitedBy }).eq('id', waiting.id).eq('status', 'pending');
      w = waiting.invited_by ? w.eq('invited_by', waiting.invited_by) : w.is('invited_by', null);
      w = wOpts?.rev == null ? w.is('options->>rev', null) : w.eq('options->>rev', String(wOpts.rev));
      const { data: hit } = await w.select('id');
      if (!((hit ?? []) as unknown[]).length) continue;
      asked = true;
      // another organiser's add replaced this one's waiting add: they're told (it would otherwise never complete)
      if (wOpts?.replay && fromOther) {
        try {
          const { data: who } = await supabase.from('users').select('name, username').eq('id', u).maybeSingle();
          const name = (who as { name?: string | null; username?: string | null } | null)?.name || (who as { username?: string | null } | null)?.username || 'A player';
          await notifyUsers([waiting.invited_by!], { type: 'tournament_invite_answered', title: 'Add again if you still want it',
            body: `${by} added ${name} to ${tournament.name ?? 'a tournament'} after you, so your add of ${name} won’t complete — add again if you still want it.`,
            data: { tournamentId: tournament.id, kind: 'eligibility' } }, { actorId: invitedBy });
        } catch { /* best effort */ }
      }
      break;
    }
    if (!asked) return TRY_AGAIN; // F-1e: told, never dropped silently
  }
  return null;
}

/**
 * Q32 (Dipak, 21 Nov 2026, A) · N-R6-E065 / F119 part b: while an offline venue hub runs for a
 * tournament (its hub lease is held: SC-433), other phones are read-only for the results the hub
 * records — they can still view. Only the hub's own phone (the lease's person AND device) records
 * those: scoring points, typing a score, completing, deciding, editing or deleting an action. A hub
 * that has gone quiet in a field without signal is still running (that is its point); another
 * organiser takes it over deliberately (Venue hub › Take over) to record from their phone.
 *
 * E64-020 (E2E cricket 64, 29 Nov 2026; Dipak refined Q32): the hub locks ONLY the matches it has
 * taken. One co-organiser opening the hub at one desk froze every umpire scoring on the other grounds
 * ("this phone can only view") until somebody found "Hand the hub to another phone". A hub takes, at
 * the moment of each write, every SCHEDULED match with no umpire or scorer named (a match being scored,
 * or given to an umpire — even later in the day — stays with its phone), plus the matches its phone
 * took on purpose (`match_ids`, migration 172), minus the ones it gave back (`returned_ids`).
 */
import { getHubLease } from './hubLease';
import { supabase } from './supabase';

export const HUB_RUNNING = 'HUB_RUNNING';

/** The match facts the rule reads. */
export interface HubMatchRef {
  id: string;
  status?: string | null;
  umpire_id?: string | null;
  scorer_id?: string | null;
}

/** E64-020: a match the hub takes when it names none — not started, nobody named to score it. */
export function hubDefaultTakes(m: HubMatchRef): boolean {
  return m.status === 'scheduled' && !m.umpire_id && !m.scorer_id;
}

/** E64-020: the hub phone's own choices on its lease (absent before migration 172 = none). */
export interface HubChoices { match_ids?: string[] | null; returned_ids?: string[] | null }

/**
 * E64-020: is this match the hub's? Given back → no; taken on purpose → yes; else the rule. No match
 * named (a caller that doesn't know which) keeps the old tournament-wide answer: yes.
 */
export function hubTakesMatch(lease: HubChoices, m: HubMatchRef | null | undefined): boolean {
  if (!m) return true;
  if (Array.isArray(lease.returned_ids) && lease.returned_ids.includes(m.id)) return false;
  if (Array.isArray(lease.match_ids) && lease.match_ids.includes(m.id)) return true;
  return hubDefaultTakes(m);
}

/**
 * The hub lease's holder when it isn't this (person, device) AND (E64-020) the hub has taken this
 * match: who runs the hub, for the words.
 */
export async function hubHolderElsewhere(
  tournamentId: string | null | undefined, userId: string, deviceId?: string | null, match?: HubMatchRef | null,
): Promise<{ user_id: string; name: string | null } | null> {
  if (!tournamentId) return null;
  const lease = await getHubLease(tournamentId);
  if (!lease) return null;
  if (lease.user_id === userId && !!deviceId && lease.device_id === deviceId) return null;
  if (!hubTakesMatch(lease as HubChoices, match)) return null; // E64-020
  const { data } = await supabase.from('users').select('name').eq('id', lease.user_id).maybeSingle();
  return { user_id: lease.user_id, name: (data as { name?: string | null } | null)?.name ?? null };
}

/** The 409 words, one wording for every write path. E64-020: about this match when one is named. */
export function hubRefusalBody(holder: { user_id: string; name: string | null }, userId: string, perMatch = false): { error: string; code: string } {
  const whose = holder.user_id === userId ? 'your other phone' : holder.name ? `${holder.name}’s phone` : 'another phone';
  return {
    error: perMatch
      ? `The venue hub on ${whose} is recording this match’s result, so this phone can only view it. Record it on the hub phone, or ask them to give the match back (Venue hub › Draw).`
      : `The venue hub on ${whose} is recording this tournament’s results, so this phone can only view them. Record the result on the hub phone, or take the hub over from the tournament’s Venue hub.`,
    code: HUB_RUNNING,
  };
}

/** Null when this phone may record this match's (or, with none named, this tournament's) result; else the 409 body. */
export async function hubRefusal(
  tournamentId: string | null | undefined, userId: string, deviceId?: string | null, match?: HubMatchRef | null,
): Promise<{ error: string; code: string } | null> {
  const holder = await hubHolderElsewhere(tournamentId, userId, deviceId, match);
  return holder ? hubRefusalBody(holder, userId, !!match) : null;
}

/**
 * SC-433 · raising and clearing "the result and the play disagree".
 *
 * Kept out of the controllers because it has to run from three places — a result
 * op arriving, events arriving, and an ordinary completion — and a rule that
 * important should have exactly one implementation.
 */
import { supabase } from './supabase';
import { mustCount, mustRead } from './mustRead'; // board audit round 2 (class sweep): a gate's read fails closed
import { isTerminalMatchStatus } from './validation';
import { checkResultAgainstPlay, resultWouldContradictPlay, sideFromSummary, sideOfTeam, type Side } from './resultCheck';
import { notifyUsers } from './notify';
import { matchEventsAll } from './matchEventsAll';
import { gameShootout } from './shootoutRules';
import { tournamentOrganiserIds } from './tournamentAuth';
import { matchLabel } from './matchNames';

/**
 * N-R7-S141 (SCR-M-F05): who a played shoot-out / penalties settled the game for. Only the
 * kicks after the last back-out (shootout_cancel) or series game end count; a typed tally
 * (note { kind: 'shootout' }) counts too, else the result's own shoot-out once the match is
 * completed (summary.shootout, written by completeMatch). Null when there's none, or level.
 */
export async function shootoutSideOf(matchId: string, summary?: unknown): Promise<'A' | 'B' | null> {
  const notes = (await matchEventsAll(matchId, 'event_type, payload', (q) => q.eq('event_type', 'note'))) as Array<{ event_type: string; payload?: { kind?: unknown } }>;
  let last = -1;
  (notes ?? []).forEach((e, i) => { const k = e.payload?.kind; if (k === 'shootout_cancel' || k === 'game_end') last = i; });
  const so = gameShootout((notes ?? []).slice(last + 1));
  if (so) return so.winner;
  const typed = (summary as { shootout?: { A?: unknown; B?: unknown } } | null | undefined)?.shootout;
  const a = Number(typed?.A); const b = Number(typed?.B);
  return typed && Number.isFinite(a) && Number.isFinite(b) && a !== b ? (a > b ? 'A' : 'B') : null;
}

export type DetectedBy = 'result_op' | 'events' | 'complete';

/**
 * Compare what the match records against what its events add up to, and record
 * the argument if they differ.
 *
 * Never changes the match. That is the whole point: a tournament result that
 * quietly flipped is far worse than one that stopped and asked, and the server
 * genuinely cannot tell which side is right — the events may be incomplete, or
 * the result may have been recorded on the wrong court.
 *
 * Returns the verdict so the caller can tell the person in front of it, rather
 * than leaving the news for whenever someone next opens the organiser screen.
 */
export async function checkAndRecordDiscrepancy(
  matchId: string,
  detectedBy: DetectedBy,
): Promise<{ disagrees: boolean; recordedSide: Side | null; derivedSide: Side | null }> {
  const match = await mustRead(supabase
    .from('matches')
    .select('id, tournament_id, team_a_id, team_b_id, status, winner_team_id, score_summary')
    .eq('id', matchId)
    .maybeSingle(), 'the match');
  if (!match) return { disagrees: false, recordedSide: null, derivedSide: null };

  const m = match as {
    tournament_id: string | null; team_a_id: string | null; team_b_id: string | null;
    status: string | null; winner_team_id: string | null; score_summary: unknown;
  };

  const count = await mustCount(supabase
    .from('match_events')
    .select('id', { count: 'exact', head: true })
    .eq('match_id', matchId), 'the scored events');

  const verdict = checkResultAgainstPlay({
    matchStatus: m.status,
    isTerminal: isTerminalMatchStatus,
    teamAId: m.team_a_id,
    teamBId: m.team_b_id,
    recordedWinnerTeamId: m.winner_team_id,
    // A completed match HAS a result, and a completed match with no winner is a
    // draw rather than an undecided one.
    hasRecordedResult: isTerminalMatchStatus(m.status),
    derivedSummary: m.score_summary,
    eventCount: count ?? 0,
    shootoutSide: sideFromSummary(m.score_summary) === 'draw' ? await shootoutSideOf(matchId, m.score_summary) : null, // N-R7-S141
  });

  if (!verdict.disagrees) {
    // They agree now. If an earlier disagreement was recorded and nobody has
    // resolved it, it is no longer true — more events arrived, or the result was
    // corrected — so it must not sit there accusing people forever.
    await supabase
      .from('result_discrepancies')
      .update({
        resolved_at: new Date().toISOString(),
        resolution: 'agreed_on_its_own',
      })
      .eq('match_id', matchId)
      .is('resolved_at', null);
    return { disagrees: false, recordedSide: verdict.recordedSide, derivedSide: verdict.derivedSide };
  }

  // Upsert-by-hand against the partial unique index: one OPEN row per match, so a
  // second detection of the same unresolved argument updates rather than piles up.
  const open = await mustRead(supabase
    .from('result_discrepancies')
    .select('id')
    .eq('match_id', matchId)
    .is('resolved_at', null)
    .maybeSingle(), 'the open disagreement');

  const row = {
    match_id: matchId,
    tournament_id: m.tournament_id,
    recorded_winner_team_id: m.winner_team_id,
    recorded_side: verdict.recordedSide,
    derived_winner_side: verdict.derivedSide,
    recorded_summary: null,
    derived_summary: m.score_summary ?? null,
    detected_by: detectedBy,
  };
  if (open) {
    await supabase.from('result_discrepancies')
      .update({ ...row, detected_at: new Date().toISOString() })
      .eq('id', (open as { id: string }).id);
  } else {
    await supabase.from('result_discrepancies').insert(row);
  }

  return { disagrees: true, recordedSide: verdict.recordedSide, derivedSide: verdict.derivedSide };
}

export { sideFromSummary };


/**
 * SC-433 · unsent play offered for a match that is already final.
 *
 * The other direction of the same argument, and the one a single check at upload
 * time misses. A scorer hands their ball-by-ball to one carrier and their result
 * to another; the result lands first and completes the match; the events then
 * arrive and are refused, because a finished match is immutable (SC-42) and
 * reopening one behind everybody's back would be far worse than refusing.
 *
 * But refusing quietly would leave a recorded result with unsent play behind it
 * and nobody any the wiser — which is the same silence this whole area exists to
 * remove. So the refusal is recorded as an argument for the organiser: this
 * fixture is final, and a scorer is still holding N actions for it.
 *
 * Deliberately NOT a comparison. Working out what those events "would have"
 * produced means inserting them, and that is exactly the thing we are declining
 * to do. The honest signal is that the disagreement exists, not a number invented
 * to describe it.
 */
export async function recordUnsentPlayForFinalMatch(
  matchId: string,
  opCount: number,
): Promise<void> {
  const { data: match } = await supabase
    .from('matches')
    .select('id, tournament_id, created_by, team_a_id, team_b_id, team_a_name, team_b_name, winner_team_id, score_summary')
    .eq('id', matchId)
    .maybeSingle();
  if (!match) return;
  const m = match as {
    tournament_id: string | null; created_by: string | null; team_a_id: string | null; team_b_id: string | null;
    team_a_name: string | null; team_b_name: string | null; winner_team_id: string | null; score_summary: unknown;
  };

  const open = await mustRead(supabase
    .from('result_discrepancies')
    .select('id').eq('match_id', matchId).is('resolved_at', null).maybeSingle(), 'the open disagreement');
  if (open) return; // one open argument per match is enough

  await supabase.from('result_discrepancies').insert({
    match_id: matchId,
    tournament_id: m.tournament_id,
    recorded_winner_team_id: m.winner_team_id,
    recorded_side: sideOfTeam({ team_a_id: m.team_a_id, team_b_id: m.team_b_id }, m.winner_team_id),
    // No derived side: nothing was derived, and inventing one would be a lie.
    derived_winner_side: null,
    recorded_summary: m.score_summary ?? null,
    derived_summary: { unsent_actions: opCount },
    detected_by: 'events',
  });

  // E-120 (Round 6): the scorer is told "The organiser has been told", but nobody was. Tell them:
  // a tournament fixture's organisers, a casual match's creator. Ungated (match_decided), once per
  // open argument (a second refusal returns above).
  const told = m.tournament_id ? await tournamentOrganiserIds(m.tournament_id) : [m.created_by].filter((x): x is string => !!x);
  const label = told.length ? (await matchLabel(m, 'A match')) : 'A match'; // E64 decisions D-30: a registered team's name too
  await notifyUsers(told, {
    type: 'match_decided',
    title: `${label}: play not sent in time`,
    body: `A scorer still had ${opCount} ${opCount === 1 ? 'action' : 'actions'} for this match after its result was recorded. They weren’t added. Check the result is right.`,
    data: { matchId, screen: 'MatchDetail' },
  }).catch(() => undefined);
}


/**
 * SC-433 · check a result BEFORE it is written, and record the argument if it
 * contradicts the play already here.
 *
 * The write is refused rather than made-and-flagged, because a match recording an
 * outcome its own ball-by-ball contradicts is precisely the silent overwrite this
 * whole area exists to prevent.
 */
export async function checkResultBeforeRecording(
  matchId: string,
  claimedWinnerTeamId: string | null,
  /** N-R7-S141: the shoot-out the result itself carries (a typed tally, no kicks sent). completeMatch still checks it. */
  claimedShootout?: { A: number; B: number } | null,
): Promise<{ disagrees: boolean; recordedSide: Side | null; derivedSide: Side | null }> {
  const match = await mustRead(supabase
    .from('matches')
    .select('id, tournament_id, team_a_id, team_b_id, winner_team_id, score_summary')
    .eq('id', matchId).maybeSingle(), 'the match');
  if (!match) return { disagrees: false, recordedSide: null, derivedSide: null };
  const m = match as {
    tournament_id: string | null; team_a_id: string | null; team_b_id: string | null;
    score_summary: unknown;
  };

  const count = await mustCount(supabase
    .from('match_events').select('id', { count: 'exact', head: true }).eq('match_id', matchId), 'the scored events');

  const verdict = resultWouldContradictPlay({
    teamAId: m.team_a_id,
    teamBId: m.team_b_id,
    claimedWinnerTeamId,
    currentSummary: m.score_summary,
    eventCount: count ?? 0,
    shootoutSide: sideFromSummary(m.score_summary) === 'draw' ? await shootoutSideOf(matchId, claimedShootout ? { shootout: claimedShootout } : null) : null, // N-R7-S141
  });
  if (!verdict.disagrees) {
    return { disagrees: false, recordedSide: verdict.recordedSide, derivedSide: verdict.derivedSide };
  }

  const open = await mustRead(supabase
    .from('result_discrepancies').select('id')
    .eq('match_id', matchId).is('resolved_at', null).maybeSingle(), 'the open disagreement');
  const row = {
    match_id: matchId,
    tournament_id: m.tournament_id,
    // The winner the CODE claimed — not the match's, which is still unset.
    recorded_winner_team_id: claimedWinnerTeamId,
    recorded_side: verdict.recordedSide,
    derived_winner_side: verdict.derivedSide,
    recorded_summary: null,
    derived_summary: m.score_summary ?? null,
    detected_by: 'result_op' as const,
  };
  if (open) {
    await supabase.from('result_discrepancies')
      .update({ ...row, detected_at: new Date().toISOString() })
      .eq('id', (open as { id: string }).id);
  } else {
    await supabase.from('result_discrepancies').insert(row);
  }
  return { disagrees: true, recordedSide: verdict.recordedSide, derivedSide: verdict.derivedSide };
}

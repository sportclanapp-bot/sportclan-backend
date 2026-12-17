/**
 * Stage 8 · F12 (Oct 2026) · deciding an abandoned (or unplayable) match, any
 * sport. POST /matches/:id/decide
 *   { decision: 'stands', reason }            — the score when it stopped is the result
 *   { decision: 'replay', reason, at? }       — play the rest later: back to scheduled,
 *                                               the score and events kept (the pad resumes);
 *                                               E64-016: at its new time, else its own slot
 *   { decision: 'awarded', reason, winner_side, score? } — the match goes to one
 *       side (a no-show, an ineligible player, the committee's call): the winner,
 *       an optional score ({A,B}; football's default is its walkover score, e.g.
 *       3–0) and the reason.
 * The organiser (or a casual match's creator) decides; a scheduled, live or
 * abandoned match only — a finished one is voided to take it off the table.
 * A decided match doesn't move ratings (they're scored on a played completion).
 * A knockout match can't end level, so "stands" needs a winner there; the
 * winner advances as with any result. The decision and reason stay on the
 * match (score_summary.decision) for its page and the table's notes.
 */
import { matchSideNames, sideTexts } from '../utils/matchNames';
import { deviceIdOf } from '../utils/deviceHeader';
import { hubRefusal } from '../utils/hubReadOnly';
import { Request, Response } from 'express';
import { supabase } from '../utils/supabase';
import { mustRead } from '../utils/mustRead'; // board audit round 2 (class sweep): a gate's read fails closed
import { isUuid } from '../utils/uuid';
import { isTournamentOrganiser } from '../utils/tournamentAuth';
import { getSport, normSportSlug } from '../utils/sportCache';
import { rulesOf } from '../utils/matchRules';
import { awardForfeitSettings, withWalkoverScore, withoutWalkover } from '../utils/walkoverScore';
import { sportName } from '../utils/displayNames';
import { isKnockoutBracketMatch } from '../utils/knockout';
import { advanceTournamentWinner, tournamentSettingsOf } from './tournaments.controller';
import { notifyUsers, matchAudienceIds, matchFollowerIds } from '../utils/notify';
import { notifyFollowers, resultFollowerIds } from '../utils/follows';
import { plural } from '../utils/plural';
import { sportTerms } from '../utils/sportTerms';
import { writeAbandonNotes } from '../utils/abandonNote';
import { isSportInactive } from '../utils/sports';
import { formatSlotIst } from '../utils/scheduleFixtures';
import { correctionImpactRead, gateMatchRead, laterRoundsGate } from '../utils/swissCorrectionImpact'; // Dipak, 17 Dec 2026 (decision 1)

export const REASON_MAX = 200;
const COLS = 'id, sport_id, tournament_id, created_by, umpire_id, scorer_id, status, is_ranked, round, group_label, next_match_id, next_slot, loser_next_match_id, loser_next_slot, winner_team_id, bracket, team_a_id, team_b_id, team_a_name, team_b_name, format, overs, rules, score_summary, voided_at, scheduled_at';

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : null);

/** The score a match has now (goal sports' A.score; a set sport's sets won), for "result stands". */
export function scoreNow(ss: Record<string, any> | null | undefined): { A: number; B: number } | null {
  if (!ss) return null;
  // N-R7-37 (Step 2): a cricket innings that never started (no ball bowled on either side) is not a 0–0 score.
  const unbowled = (x: any) => num(x?.balls) === 0 && !num(x?.runs) && !num(x?.wickets);
  if (unbowled(ss.A) && unbowled(ss.B)) return null;
  // N-R7-S9 (Step 2, SPP1-TEN-099): a set sport with nothing in it on either side (a tennis match
  // abandoned after the warm-up, before its first point) is not a 0–0 score either.
  const unplayed = (x: any) => Array.isArray(x?.sets) && x.sets.length === 0 && !num(x?.games) && !num(x?.points);
  if (unplayed(ss.A) && unplayed(ss.B)) return null;
  const a = num(ss.team_a_score ?? ss.A?.score ?? ss.A?.value);
  const b = num(ss.team_b_score ?? ss.B?.score ?? ss.B?.value);
  if (a != null && b != null) return { A: a, B: b };
  const sa = Array.isArray(ss.A?.sets) ? ss.A.sets : null; const sb = Array.isArray(ss.B?.sets) ? ss.B.sets : null;
  if (sa && sb) {
    let A = 0; let B = 0;
    for (let i = 0; i < Math.min(sa.length, sb.length); i++) { if (Number(sa[i]) > Number(sb[i])) A++; else if (Number(sb[i]) > Number(sa[i])) B++; }
    return { A, B };
  }
  return null;
}

export async function decideMatch(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const id = String(req.params.id);
    if (!isUuid(id)) return res.status(404).json({ error: 'Match not found' });
    const { data } = await supabase.from('matches').select(COLS).eq('id', id).maybeSingle();
    const m = data as Record<string, any> | null;
    if (!m) return res.status(404).json({ error: 'Match not found' });
    const allowed = m.tournament_id ? await isTournamentOrganiser(m.tournament_id, userId) : m.created_by === userId;
    if (!allowed) return res.status(403).json({ error: m.tournament_id ? 'Only the tournament organiser can decide a match.' : 'Only the match’s creator can decide it.' });
    // Q32 (Dipak, 21 Nov 2026: A): while the tournament's venue hub runs on another phone, this one only views.
    const hub = await hubRefusal(m.tournament_id, userId, deviceIdOf(req), m as { id: string }); // E64-020
    if (hub) return res.status(409).json(hub);
    // N-R7-S176 (REG-014): a deactivated sport's match is not decided (stands / replay / awarded) either.
    if (await isSportInactive(m.sport_id)) return res.status(400).json({ error: 'This sport is not available', code: 'SPORT_INACTIVE' });
    if (m.voided_at) return res.status(409).json({ error: 'This match is voided.', code: 'MATCH_VOIDED' });
    if (!['scheduled', 'live', 'abandoned'].includes(m.status)) {
      return res.status(409).json({ error: 'This match is finished. Void it to take it off the table.', code: 'MATCH_FINISHED' });
    }
    const body = (req.body ?? {}) as { decision?: unknown; reason?: unknown; winner_side?: unknown; score?: unknown; at?: unknown };
    const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
    if (!reason) return res.status(400).json({ error: 'Say why, in a few words.', code: 'REASON_REQUIRED' });
    if (reason.length > REASON_MAX) return res.status(400).json({ error: `A reason is up to ${REASON_MAX} characters.`, code: 'REASON_TOO_LONG' });
    // Dipak, 17 Dec 2026 (decision 1): Replay (and the other decisions — each changes what the table holds) of a Swiss
    // round's game with later rounds paired is asked first, before any write, as a correction is (a failed read: 503)
    if (m.tournament_id && ['replay', 'stands', 'awarded'].includes(String(body.decision))) {
      const later = await laterRoundsGate(async () => correctionImpactRead(await gateMatchRead(id)), req.body, `decide_${String(body.decision)}`);
      if (later) return res.status(later.status).json(later.body);
    }
    const now = new Date().toISOString();
    // N-R7-S151 (SIDE-X1b-1): an abandoned knockout match given as a walkover (football 3–0) is
    // decided from the score it stopped at: a replay carries on from it, a result stands on it.
    const ss = m.status === 'abandoned' ? withoutWalkover((m.score_summary ?? {}) as Record<string, any>) : { ...((m.score_summary ?? {}) as Record<string, any>) };
    const slug = normSportSlug((await getSport(String(m.sport_id)))?.slug);
    // E64 gaps (phone case decide_stands): a match between registered teams stores no names (they're attached when
    // read) — its decision read "Team A were ahead…". The teams' names, as completion does (audit #81 / #87).
    const side = await matchSideNames(m as never);
    // E64 final h: a side with no name at all is never "Team A" (the stored placeholder, else UNNAMED_SIDE).
    const names = sideTexts({ a: side.a ?? (String(m.team_a_name ?? '').trim() || null), b: side.b ?? (String(m.team_b_name ?? '').trim() || null) });
    const bracket = await isKnockoutBracketMatch(m as never);
    // D-26 (L3 DC-2): the winner kept by side is for a CASUAL match between typed names — a side with no team
    // row, in a match that isn't ranked (a ranked singles decision keeps what it stored before).
    const typedCasual = (s: 'A' | 'B') => !m.is_ranked && !(s === 'A' ? m.team_a_id : m.team_b_id);
    let update: Record<string, unknown>;
    // Closing check B1 (the class: follow-on writes of a decision): the replay's slots taken back in the next round are
    // checked, and put back if the decision itself isn't saved — never a winner gone from the next round with the match
    // still decided
    const slotsCleared: Array<{ id: string; back: Record<string, unknown> }> = [];
    const putSlotsBack = async () => { let ok = true; for (const x of slotsCleared) { const { error: bErr } = await supabase.from('matches').update(x.back).eq('id', x.id); if (bErr) ok = false; } return ok; };
    const NOT_SAVED = { error: 'Couldn’t save the decision. Try again.', code: 'DECISION_NOT_SAVED' };

    if (body.decision === 'replay') {
      if (m.status === 'scheduled') return res.status(409).json({ error: 'This match hasn’t been played yet.', code: 'NOT_STARTED' });
      // E64-016: a time that isn't one is said (it used to fall back to now without a word).
      const typed = typeof body.at === 'string' && body.at.trim() !== '';
      if ((typed && !Number.isFinite(Date.parse(body.at as string))) || (body.at != null && typeof body.at !== 'string')) {
        return res.status(400).json({ error: 'Pick a date and time for the replay, or leave it empty to keep the match’s slot.', code: 'BAD_TIME' });
      }
      const at = typed ? new Date(body.at as string).toISOString() : null;
      ss.decision = { kind: 'replay', reason, by: userId, at: now };
      // E64-016: with no new time the match keeps its slot — it was set to the moment of the decision
      // (a 5 Dec fixture decided on 28 Nov read 'Sat, 28 Nov · 11:03 pm'). Audit #57's worry (the old,
      // past time sent a casual match straight back to abandoned) is the sweep's now: it counts a
      // replay from the decision (sweepUnplayedScheduledMatches); a tournament fixture is never swept.
      update = { status: 'scheduled', winner_team_id: null, result_type: null, score_summary: ss, scheduled_at: at ?? m.scheduled_at ?? null, called_at: null };
      // Audit #57: a knockout winner already moved on comes back out of the next
      // round (which mustn't have started) — the match is being played again.
      // Re-audit R3-7 review: so does its loser where a loser goes on (an IPL Qualifier 1's loser to Qualifier 2, a
      // double elimination's to the losers' bracket) — left there, a replay won by the other side put one team in two
      // slots. Both next matches are checked first (L3 #2 SF-3: a refusal after the winner's slot was emptied left the
      // winner out of the Final), then both slots cleared.
      if (bracket && m.winner_team_id) {
        // board audit round 2 (class sweep): a failed read is never "no next match" (a started round replayed under it)
        const child = m.next_match_id ? await mustRead(supabase.from('matches').select('id, status, team_a_id, team_b_id').eq('id', m.next_match_id).maybeSingle(), 'the next round') : null;
        const c = child as { id: string; status: string; team_a_id: string | null; team_b_id: string | null } | null;
        const lc = m.loser_next_match_id && m.loser_next_slot ? await mustRead(supabase.from('matches').select('id, status').eq('id', m.loser_next_match_id).maybeSingle(), 'the losers\u2019 next match') : null;
        const l = lc as { id: string; status: string } | null;
        if ((c && c.status !== 'scheduled') || (l && l.status !== 'scheduled')) return res.status(409).json({ error: 'The next round has already started — it can’t be replayed now.', code: 'NEXT_ROUND_STARTED' });
        const winName = m.winner_team_id === m.team_a_id ? m.team_a_name : m.team_b_name;
        const loserId = m.winner_team_id === m.team_a_id ? m.team_b_id : m.team_a_id;
        const loserName = m.winner_team_id === m.team_a_id ? m.team_b_name : m.team_a_name;
        if (c) {
          const slotA = m.next_slot === 'A' || (m.next_slot == null && c.team_a_id === m.winner_team_id);
          const { error: cErr } = await supabase.from('matches').update(slotA ? { team_a_id: null, team_a_name: 'TBD' } : { team_b_id: null, team_b_name: 'TBD' }).eq('id', c.id);
          if (cErr) return res.status(503).json(NOT_SAVED);
          slotsCleared.push({ id: c.id, back: slotA ? { team_a_id: m.winner_team_id, team_a_name: winName ?? null } : { team_b_id: m.winner_team_id, team_b_name: winName ?? null } });
        }
        if (l) {
          const { error: lErr } = await supabase.from('matches').update(m.loser_next_slot === 'A' ? { team_a_id: null, team_a_name: 'TBD' } : { team_b_id: null, team_b_name: 'TBD' }).eq('id', l.id).eq('status', 'scheduled');
          if (lErr) return res.status(503).json((await putSlotsBack()) ? NOT_SAVED : { ...NOT_SAVED, error: 'The decision wasn’t saved, and the next round couldn’t be put back just now. Check the next round, then decide again.', partial: true });
          slotsCleared.push({ id: l.id, back: m.loser_next_slot === 'A' ? { team_a_id: loserId, team_a_name: loserName ?? null } : { team_b_id: loserId, team_b_name: loserName ?? null } });
        }
      }
    } else if (body.decision === 'stands') {
      const sc = scoreNow(ss);
      if (!sc) return res.status(409).json({ error: 'There’s no score to stand. Award it or replay it instead.', code: 'NO_SCORE' });
      const winner = sc.A > sc.B ? 'A' : sc.B > sc.A ? 'B' : null;
      if (!winner && bracket) return res.status(409).json({ error: 'A knockout match can’t end level — award it or replay it.', code: 'LEVEL_KNOCKOUT' });
      ss.decision = { kind: 'stands', reason, by: userId, at: now };
      ss.result = standsResultText(slug, names, sc, winner);
      // E64 decisions D-26 (G4-001): a side with no team row (typed names) has no winner_team_id, so its
      // win is kept by side, as /complete keeps one (score_summary.winner_side). New results only.
      if (winner && typedCasual(winner)) ss.winner_side = winner;
      // L3 DC-8: a level result has no winner — a side already in the summary (an earlier /complete) is cleared.
      else if (!winner && ss.winner_side != null) ss.winner_side = null;
      update = { status: 'completed', winner_team_id: winner ? (winner === 'A' ? m.team_a_id : m.team_b_id) : null, result_type: winner ? 'decisive' : 'draw', score_summary: ss, completed_at: now };
    } else if (body.decision === 'awarded') {
      const side = body.winner_side === 'A' || body.winner_side === 'B' ? body.winner_side : null;
      if (!side) return res.status(400).json({ error: 'Say which side it’s awarded to.', code: 'WINNER_REQUIRED' });
      const sc = body.score as { A?: unknown; B?: unknown } | undefined;
      let summary: Record<string, any> = ss;
      if (sc && (sc.A != null || sc.B != null)) {
        const a = num(sc.A); const b = num(sc.B);
        if (a == null || b == null || a < 0 || b < 0 || !Number.isInteger(a) || !Number.isInteger(b)) return res.status(400).json({ error: 'A score is two whole numbers.', code: 'BAD_SCORE' });
        if ((side === 'A' ? a <= b : b <= a)) return res.status(400).json({ error: 'The side it’s awarded to must have the higher score.', code: 'BAD_SCORE' });
        summary = { ...ss, A: { ...(ss.A ?? {}), score: a }, B: { ...(ss.B ?? {}), score: b }, team_a_score: a, team_b_score: b };
      } else {
        // Q29 (Dipak, 21 Nov 2026: A) · N-R3C2-7: the sport's official forfeit score (the tournament's
        // walkover score, else football 3–0, hockey 5–0, basketball 20–0, volleyball straight sets);
        // a sport with none (cricket, tennis…) is asked for a score — the live one stayed, so the
        // side it went to could show as losing.
        const rules = rulesOf(slug, m as never);
        const forfeit = awardForfeitSettings(slug, rules, await tournamentSettingsOf(m.tournament_id ?? null));
        if (!forfeit) return res.status(400).json({ error: `${sportName(slug)} has no official forfeit score. Type the score it’s awarded at.`, code: 'SCORE_REQUIRED' });
        summary = withWalkoverScore(slug, rules, ss, side, forfeit);
        const wo = summary.walkover_score as Record<string, number> | undefined;
        if (wo) { summary.team_a_score = wo.A; summary.team_b_score = wo.B; }
      }
      const fin = scoreNow(summary);
      summary.decision = { kind: 'awarded', reason, by: userId, at: now };
      // Audit #72: an awarded match wasn't played — it scores like a walkover
      // (the walkover points, no averages from its score, no record change).
      summary.walkover = true;
      if (typedCasual(side)) summary.winner_side = side; // E64 decisions D-26: typed names, casual
      summary.result = `${names[side]} awarded the match${fin ? ` ${Math.max(fin.A, fin.B)}–${Math.min(fin.A, fin.B)}` : ''}`;
      update = { status: 'completed', winner_team_id: side === 'A' ? m.team_a_id : m.team_b_id, result_type: 'awarded', score_summary: summary, completed_at: now };
    } else {
      return res.status(400).json({ error: 'Decide: the result stands, replay the rest, or award it.', code: 'BAD_DECISION' });
    }

    // A knockout's next round mustn't have started.
    if (bracket && body.decision !== 'replay') {
      // re-audit R3-7 review: the loser's next match too (an IPL Qualifier 2, a losers' bracket)
      for (const next of [m.next_match_id, m.loser_next_match_id].filter(Boolean)) {
        const child = await mustRead(supabase.from('matches').select('status').eq('id', next).maybeSingle(), 'the next round');
        if (child && (child as { status: string }).status !== 'scheduled') return res.status(409).json({ error: 'The next round has already started — resolve it there instead.' });
      }
    }
    const { data: updated, error } = await supabase.from('matches').update({ ...update, updated_at: now }).eq('id', id).select('*').single();
    if (error) {
      if (slotsCleared.length && !(await putSlotsBack())) return res.status(503).json({ ...NOT_SAVED, error: 'The decision wasn’t saved, and the next round couldn’t be put back just now. Check the next round, then decide again.', partial: true });
      return res.status(500).json({ error: 'Couldn’t save the decision.' });
    }
    // N-R7-S174 (SIDE-B18-1): a LIVE match sent to 'Replay the rest' stopped here as if abandoned, with no
    // abandon line in its log — the app's clock (N-R7-706/708) stops only at that line, so the replay counted
    // the time it stood. The line, with the decision's reason, as the pad's Abandon writes it.
    if (body.decision === 'replay' && m.status === 'live') await writeAbandonNotes([{ match_id: id, reason }], userId);
    if (m.tournament_id && body.decision !== 'replay') {
      try { await advanceTournamentWinner(id); } catch { /* the table still reads it */ }
    }
    try {
      // P2-010: its followers hear how it ended too (W-5: they're told a completed result).
      const [players, followers] = await Promise.all([matchAudienceIds(id, m.team_a_id, m.team_b_id), matchFollowerIds(id)]);
      const audience = Array.from(new Set([...players, ...followers]));
      // E64-016: a replay at a new time says when.
      const newAt = body.decision === 'replay' && typeof body.at === 'string' && body.at.trim() ? (updated as { scheduled_at?: string | null }).scheduled_at : null;
      const said = body.decision === 'replay' ? `will be replayed from where it stopped${newAt ? ` on ${formatSlotIst(newAt, null)}` : ''}` : body.decision === 'stands' ? 'result stands' : `was awarded to ${names[(body.winner_side as 'A' | 'B')]}`; // N-R7-S133 (SIDE-A4c-2): 'The match was awarded to …'
      const notice = { type: 'match_decided', title: `${names.A} vs ${names.B}`, body: `The match ${said} — ${reason}`, data: { matchId: id, screen: 'MatchDetail' } };
      await notifyUsers(audience, notice, { actorId: userId });
      // E64 decisions D-29.2 (L3 G7 F-023-2): a decided result (not a replay) reaches whoever follows the
      // tournament or either team too, as a completed one does (completeMatch) — once each, never someone
      // told above, and minding the Matches switch and a muted team as a result does (notifyFollowers).
      if (body.decision !== 'replay') await notifyFollowers(await resultFollowerIds(m), audience, notice, { actorId: userId });
    } catch { /* best-effort */ }
    return res.json({ match: updated });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

/**
 * Audit #139 · "result stands" in the sport's own way. Cricket counts a margin
 * in runs ("Lions were ahead by 30 runs when play stopped") — it read like a
 * goal score, "Lions won 150–120"; a level score uses the sport's word.
 */
export function standsResultText(slug: string | null, names: { A: string; B: string }, sc: { A: number; B: number }, winner: 'A' | 'B' | null): string {
  if (slug === 'cricket') {
    if (!winner) return `Tied on ${sc.A} (result stands)`;
    return `${names[winner]} were ahead by ${plural(Math.abs(sc.A - sc.B), 'run')} when play stopped (result stands)`;
  }
  return winner ? `${names[winner]} won ${Math.max(sc.A, sc.B)}–${Math.min(sc.A, sc.B)} (result stands)` : `${sportTerms(slug).level} ${sc.A}–${sc.B} (result stands)`;
}

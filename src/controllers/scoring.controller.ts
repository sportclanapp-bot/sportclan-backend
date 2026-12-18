import { plural } from '../utils/plural';
import { hubRefusal } from '../utils/hubReadOnly';
import { inBackground } from '../utils/background';
import { logThenDeleteEvent, recordScoreAfter } from '../utils/scoringAudit';
import { Request, Response } from 'express';
import { matchEventsAll } from '../utils/matchEventsAll';
import { checkLease } from '../utils/scoringLease';
import { deviceIdOf } from '../utils/deviceHeader';
import { isRangeError } from '../utils/pagination';
import { matchSideLabelsCached, matchSideTexts, matchSideTextsCached, sideTexts, UNNAMED_SIDE } from '../utils/matchNames';
import { supabase } from '../utils/supabase';
import { ReadFailed, mustCount, mustRead } from '../utils/mustRead';
import { DB_UNAVAILABLE, DB_UNAVAILABLE_STATUS } from '../utils/dbUnavailable';
import { pendingRankedOpponent } from '../utils/singles';
import { tennisReplayEvents, type TennisScore } from '../utils/tennisCore';
import { scorePush, quarterPush, matchStartPush } from '../utils/scorePush';
import { sanitizeError } from '../utils/response';
import { normalizeClientKey } from '../utils/idempotency';
import { notifyUsers } from '../utils/notify';
import { correctionEditor, correctionEventsFor, correctionHadBalls, isBeingCorrected } from '../utils/correctionMask'; // audit D3 · PB-135
import { INT_MAX, PG_INT_MAX, isTerminalMatchStatus } from '../utils/validation';
import { canOfficiateMatch, canDefault } from '../utils/tournamentAuth';
import { isSportInactive } from '../utils/sports';
import { isKnownEventType } from '../utils/scoringEvents';
import { leaseRefusal } from '../utils/leaseCore';
import { getSport, normSportSlug } from '../utils/sportCache';
import { tiedOnDlsTarget } from '../utils/matchResult';
import { bestOfFor } from '../utils/matchLength';
import { foulKindRefusal } from '../utils/foulKinds'; // CR-4 C
import { carromBoardCounts } from '../utils/carromCounts'; // CR-9 B
import { carromReplay, carromPieces, CARROM_MAX_PIECES, CARROM_QUEEN_MAX, pointCarromReplay, pointCoinValue, type PointCoin } from '../utils/carromCore';
import { isKnockoutBracketMatch, superOverDecides } from '../utils/knockout';
import { gameEndSuperOver, superOverWinner, allOutBySide, allowedOnFreeHit, bowlerQuotaDone, extraPenaltyOf, freeHitNext, isBallOfOver, isDismissal, penaltyRunsOf, mainEvents, superOversOf, superOverNumber, cricketSeries, cricketGameEvents, cricketGameOf, sideTotals, wicketRuns, lineupFromPlay, outBatterOf, wicketShapeProblem, bowlerCredited } from '../utils/cricketRules';
import { typedChessBoards, typedMatchPoints, typedPeriodPoints, typedPeriodSport, typedSeriesPoints, typedScoreSport, typedScoreText, typedTiePoints, type TypedSet } from '../utils/typedScore';
import { canStartNextPeriodOf } from '../utils/basketballRules';
import { gameShootout, shootoutKicksOf, shootoutProblem } from '../utils/shootoutRules'; // Stage 15 follow-up
import { BASKETBALL_STAT_KEYS, goalHowFor, DOUBLES_PLAYERS, RALLY_TIMED, carromOptsOf, conductLadder, doublesLineupProblem, gamesWinner, ladderStepDef, rulesOf, setConfigOf, standardRules, tennisOptsOf, tieSpecOf, winsToWin, type MatchRules, expediteCutoff, expediteTooLate, chessPhysicalClock, chessSpeedOf } from '../utils/matchRules';
import { boardPointsFor, boardWhite, splitTie, tieNeed, unitsFor, unitsOf, type RubberResult, type TieRubber, type TieSpec } from '../utils/tieCore';
import { trumpsFor } from '../utils/tieTrumps';
import { pbRetirementGames, pbTimeoutsPerGame, sideOutReplay } from '../utils/pickleballCore';
import { takesSideOutRally, tieHasTimedMatch } from '../utils/sideOutRally';
import { CRICKET_EXTRA_TYPES, isKnownWicketType, ruleOffWicketRefusal } from '../utils/cricketEventTypes';
import { chessPenaltySeconds, isValidChessReason } from '../utils/chessRules';
import { lineupToStartProblem, shortSquadGate } from './squads.controller';
import { pagedRead } from '../utils/selectAll';

// Fire-and-forget: push the big moments of a live match (wickets, goals) to
// every participant in the match. Failures are swallowed — the fan-out must
// never block the scorer's UI.
async function fanoutScoreUpdate(
  matchId: string,
  title: string,
  body: string,
  actorId?: string,
  type: 'score_update' | 'match_start' = 'score_update',
): Promise<void> {
  try {
    // Audit D3: no live / score notices at all while an organiser corrects the match (it isn't live to anyone else)
    if (await isBeingCorrected(matchId)) return;
    // Voided-live gaps (Dipak, 8 Dec 2026): a voided match isn't live to anyone. The event was taken before the
    // void landed (scoring refuses a voided match); its push, sent after, says nothing.
    const { data: vm } = await supabase.from('matches').select('voided_at').eq('id', matchId).maybeSingle();
    if ((vm as { voided_at?: string | null } | null)?.voided_at) return;
    // Participants + anyone who followed the match (SC-A1) — deduped.
    const [{ data: participants }, { data: followers }] = await Promise.all([
      pagedRead(() => supabase.from('match_participants').select('user_id').eq('match_id', matchId)),
      pagedRead(() => supabase.from('match_followers').select('user_id').eq('match_id', matchId)),
    ]);
    const userIds = Array.from(new Set([
      ...(participants || []).map((p) => p.user_id),
      ...(followers || []).map((f) => f.user_id),
    ]));
    if (userIds.length === 0) return;
    await notifyUsers(userIds, {
      type,
      title,
      body,
      data: { matchId, screen: 'MatchDetail' },
    }, { actorId });
  } catch (err) {
    // SC-112: best-effort fanout, but log the failure so it isn't invisible.
    console.error('[fanout-score-update] failed:', err instanceof Error ? err.message : err);
  }
}

/**
 * N-R7-S134 (Step 2 B11, SP-BKB-C32): a scheduled match that has just gone live (its first play) tells its
 * players and followers once — 'match_start', behind the same Match updates switch as the result. Sent
 * once per match: a start already notified (a second first-play racing this one) sends nothing.
 */
export async function fanoutMatchStart(matchId: string, actorId?: string): Promise<void> {
  try {
    const [{ data: sent }, { data: m }] = await Promise.all([
      supabase.from('notifications').select('id').eq('type', 'match_start').eq('data->>matchId', matchId).limit(1),
      supabase.from('matches').select('sport_id, team_a_id, team_b_id, team_a_name, team_b_name').eq('id', matchId).maybeSingle(),
    ]);
    if ((sent as unknown[] | null)?.length || !m) return;
    const slug = normSportSlug((await getSport((m as { sport_id: string }).sport_id))?.slug);
    // E64 decisions D-30: a match between registered teams stores no names (they're attached when read).
    const side = await matchSideTextsCached(m as never); // E64 final h: never "Team A"
    const { title, body } = matchStartPush({
      slug,
      teamAName: side.A,
      teamBName: side.B,
    });
    await fanoutScoreUpdate(matchId, title, body, actorId, 'match_start');
  } catch (err) {
    console.error('[fanout-match-start] failed:', err instanceof Error ? err.message : err);
  }
}

/**
 * The one gate for "may this person score this match from this device, right now".
 *
 * Exported for SC-432: the QR handoff has to ask the same question about the
 * SIGNER that this asks about the caller. A second, parallel copy of these checks
 * is exactly how a courier path quietly becomes more permissive than the direct
 * one.
 */
/** N-R3A-2: a series game's deciding super over — typed in at its end, or the last one played ball by ball. */
export function superOverOfGame(typed: { A: number; B: number } | undefined, gameEvents: readonly { event_type: string; payload: any }[], first: 'A' | 'B'): { super_over?: { A: number; B: number } } {
  if (typed) return { super_over: typed };
  const last = superOversOf(gameEvents, first).filter((so) => so.winner).pop();
  return last ? { super_over: { A: last.A.runs, B: last.B.runs } } : {};
}

export async function authorizeScorer(matchId: string, userId: string, deviceId?: string | null) {
  const { data: match, error: readError } = await supabase
    .from('matches')
    .select('id, created_by, umpire_id, scorer_id, score_summary, sport_id, status, is_ranked, tournament_id, voided_at, team_a_id, team_b_id, team_a_name, team_b_name, format, overs, rules, round, group_label, created_at')
    .eq('id', matchId)
    .maybeSingle();
  // N-R7-S7: a failed read is not a missing match — 503, so the outbox keeps the point and retries.
  if (readError) return { ok: false as const, status: DB_UNAVAILABLE_STATUS, error: DB_UNAVAILABLE.error, code: DB_UNAVAILABLE.code };
  if (!match) return { ok: false as const, status: 404, error: 'Match not found' };
  if (!(await canOfficiateMatch(match, userId))) {
    return { ok: false as const, status: 403, error: match.tournament_id ? 'Only a tournament organiser, the umpire or a scorer can score' : 'Only the umpire, the scorer or the creator can score' };
  }  // Audit D3 v2: its organiser correcting a finished match scores it as the live match it is being corrected into —
  // the checks (bowler quota, decided, super over…) read the score from the corrected balls, not the frozen one
  if (isTerminalMatchStatus(match.status) && !(match as { voided_at?: string | null }).voided_at && (await correctionEditor(match as never, userId))) {
    // PB-135: every ball undone → the empty log is the score (as an undo on a live match) when the match was scored on
    // the pad; read only then. Before, the old finished score stood and the first corrected point was refused (decided).
    const fresh = await recomputeSummary(matchId, { persist: false, emptyMeansZero: () => correctionHadBalls(matchId) }).catch(() => null);
    Object.assign(match, { status: 'live', winner_team_id: null, ...(fresh ? { score_summary: fresh } : {}) });
  }

  // Q32 (Dipak, 21 Nov 2026: A): while the tournament's venue hub runs on another phone, this one only views.
  const hub = await hubRefusal(match.tournament_id, userId, deviceId, match); // E64-020: only a match the hub has taken
  if (hub) return { ok: false as const, status: 409, error: hub.error, code: hub.code, match };
  // SC-430: one scorer per match. Authorised is not the same as holding the pad —
  // two officiants scoring the same game do not corrupt anything, they simply BOTH
  // count, which is the quieter and worse failure. 409 so the client's outbox
  // treats it as an ordinary rejection: the queue halts, keeps every point, and
  // asks the human. See utils/scoringLease.
  const verdict = await checkLease(matchId, userId, deviceId);
  if (!verdict.ok) {
    // N-R7-S45: a match ended on the phone that took scoring over is finished, not "taken over" — the
    // pad says the match was ended elsewhere instead of offering to take scoring back.
    if ((isTerminalMatchStatus(match.status) && !(await correctionEditor(match as never, userId))) || (match as { voided_at?: string | null }).voided_at) { // N-R7-S58: voided = finished for scoring · audit D3 v2: not while its organiser corrects it
      return { ok: false as const, status: 409, error: 'This match is finished and can no longer be scored', code: 'MATCH_FINISHED', match };
    }
    const refusal = leaseRefusal(verdict, userId);
    return {
      ok: false as const,
      status: 409,
      error: refusal.error,
      code: refusal.code,
      lease: verdict.lease,
    };
  }
  return { ok: true as const, match };
}


/**
 * N-R7-107 (Step 2 B6, SPP1-TTN-091): when the scorer's phone RECORDED an action, as an ISO time, or
 * null. An offline queue or a QR hand-over sends actions later than they were tapped, and created_at is
 * the arrival — the pad's warm-up / break timers counted from the upload. The phone's time (ms or ISO,
 * on the server's clock via serverNow) is kept only when sane: never after now, never before the match
 * was created; anything else (missing, garbage) is left out and the reader falls back to created_at.
 */
export function recordedAtOf(raw: unknown, matchCreatedAt?: string | null, nowMs = Date.now()): string | null {
  const t = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() ? Date.parse(raw) : NaN;
  if (!Number.isFinite(t)) return null;
  const floor = matchCreatedAt ? Date.parse(matchCreatedAt) : NaN;
  const ms = Math.min(nowMs, Number.isFinite(floor) ? Math.max(floor, t) : t);
  return new Date(ms).toISOString();
}

/**
 * SC-432 · the ONE idempotent way an event reaches the log.
 *
 * Extracted from createEvent so the QR handoff applies a scorer's queued ops
 * through exactly the same path rather than a parallel one that could drift. That
 * matters more than tidiness here: the handoff writes events with the SCORER as
 * `createdBy`, not the scanner, and `record_match_event` dedupes on
 * (created_by, client_key). Write them as the scanner and the scorer's own phone
 * would later re-send the same balls under a different author and DOUBLE-COUNT
 * every one of them.
 *
 * The fallback ladder is unchanged: 8-arg RPC (with p_client_key) → 7-arg → direct
 * insert, so this stays safe to deploy ahead of any migration.
 */
export async function recordEventIdempotent(args: {
  matchId: string;
  createdBy: string;
  eventType: string;
  period?: string | null;
  clockSeconds?: number | null;
  payload?: Record<string, unknown>;
  clientKey?: string | null;
  /** N-R7-107: when the scorer's phone recorded it (sent by the queue / a QR hand-over), and the match's
   *  created_at to bound it. Kept as payload.recorded_at (sane, or left out); created_at stays the arrival. */
  recordedAt?: unknown;
  matchCreatedAt?: string | null;
}): Promise<{ event: any; error: any; wasNew: boolean }> {
  const { recorded_at: _clientOwn, ...cleanPayload } = (args.payload || {}) as Record<string, unknown>;
  const recordedAt = recordedAtOf(args.recordedAt, args.matchCreatedAt);
  const payload = recordedAt ? { ...cleanPayload, recorded_at: recordedAt } : cleanPayload;
  const baseArgs = {
    p_match_id: args.matchId,
    p_created_by: args.createdBy,
    p_event_type: args.eventType,
    p_period: args.period ?? null,
    p_clock_seconds: args.clockSeconds ?? null,
    p_payload: payload,
  };
  let rpc = await supabase.rpc('record_match_event', {
    ...baseArgs,
    p_client_key: normalizeClientKey(args.clientKey),
  });
  if (rpc.error && rpc.error.code === 'PGRST202') {
    rpc = await supabase.rpc('record_match_event', baseArgs);
  }
  if (rpc.error && rpc.error.code === 'PGRST202') {
    const ins = await supabase
      .from('match_events')
      .insert({
        match_id: args.matchId,
        event_type: args.eventType,
        period: args.period ?? null,
        clock_seconds: args.clockSeconds ?? null,
        payload,
        created_by: args.createdBy,
      })
      .select('*')
      .single();
    return { event: ins.data, error: ins.error, wasNew: true };
  }
  const d = Array.isArray(rpc.data) ? rpc.data[0] : rpc.data;
  if (d && typeof d === 'object' && 'was_new' in d) {
    return { event: (d as any).event, error: rpc.error, wasNew: (d as any).was_new };
  }
  return { event: d, error: rpc.error, wasNew: true };
}

/**
 * B06-F1 · every check on ONE scoring event, shared by live scoring
 * (createEvent) and the signed QR handoff (uploadHandoff). A handoff's signature
 * only proves which phone made the bytes — the scorer controls that phone — so
 * its events are the same "buggy or crafted client" case these checks exist for.
 *
 * Returns the refusal to send, or null when the event may be recorded. Player
 * names in `payload` are cleaned in place, as before. Match-level gates (auth,
 * inactive sport, a finished match) stay with each caller.
 */
export async function validateScoringEvent(
  matchId: string,
  match: { id: string; status?: string | null; is_ranked?: boolean | null; team_a_id?: string | null; team_b_id?: string | null; team_a_name?: string | null; team_b_name?: string | null; tournament_id?: string | null; score_summary?: unknown; format?: string | null; overs?: number | null; rules?: unknown; sport_id?: string | null; round?: number | null; group_label?: string | null },
  ev: { event_type: unknown; period?: unknown; clock_seconds?: unknown; payload?: any },
  userId?: string,
  /** A QR hand-over's ops are all checked against the score before the first of them (no per-op state checks). */
  opts: {
    batch?: boolean;
    /** N-R7-S117: a QR hand-over's op just before this one (null for its first op: the match's last stored event counts). */
    prev?: { event_type: unknown; payload?: unknown } | null;
    /** N-R7-S117: this event's idempotency key — a re-send of a stored add_time is still the ladder's. */
    clientKey?: string | null;
  } = {},
): Promise<{ status: number; body: { error: string; code?: string } } | null> {
  const refuse = (status: number, body: { error: string; code?: string }) => ({ status, body });
  // N-R7-S20: the chess arbiter's calls (an illegal move, a wrong draw claim, a game lost for a
  // second illegal move, a phone or misconduct) are the arbiter's or the organiser's — a plain
  // scorer could send them through the API although the pad hides them.
  if (userId && chessArbiterOnly(ev.event_type, ev.payload) && !(await canDefault(match as never, userId))) {
    return refuse(403, { error: 'That’s the arbiter’s call — only the arbiter or the organiser can record it.', code: 'NOT_ARBITER' });
  }
  // N-R7-S117 (SP-CHS-042): added time is the arbiter's too (the pad shows 'Add time' only to them) —
  // except the misconduct ladder's time step, which any scorer records: its time note goes straight
  // after the 'violation' note, to the other player, for the game's penalty seconds.
  if (userId && ev.event_type === 'note' && ev.payload?.kind === 'add_time' && !(await addTimeIsLadderPenalty(matchId, match, ev.payload, opts))
    && !(await canDefault(match as never, userId))) {
    return refuse(403, { error: 'That’s the arbiter’s call — only the arbiter or the organiser can add time.', code: 'NOT_ARBITER' });
  }
  // N-R7-S31: a conduct step that ends the match (a default / match forfeit) is the referee's or the
  // organiser's, as at /complete — a plain scorer's "default" note was stored though the default was refused.
  if (userId && ev.event_type === 'note' && ev.payload?.kind === 'violation' && typeof ev.payload.penalty === 'string') {
    const slugV = match.sport_id ? normSportSlug((await getSport(match.sport_id))?.slug) : '';
    if (ladderStepDef(slugV, ev.payload.penalty).effect === 'match' && !(await canDefault(match as never, userId))) {
      return refuse(403, { error: 'Only the referee, the umpire or the organiser can default a player.', code: 'NOT_REFEREE' });
    }
  }
  // BUILD 2.4 (found on the device): a tournament fixture waiting on earlier
  // results has no teams yet — a knockout final before its semis. It took
  // scoring events, so a result could exist before anyone knew who played.
  if (match.tournament_id && (!match.team_a_id || !match.team_b_id)) {
    return refuse(409, { error: 'Both teams aren’t known yet — this fixture waits on earlier results.', code: 'TEAMS_NOT_SET' });
  }
  const { event_type, period, clock_seconds, payload } = ev;
  if (!isKnownEventType(event_type)) {
    return refuse(400, { error: `Unknown event_type "${String(event_type)}".`, code: 'UNKNOWN_EVENT_TYPE' });
  }
  // B06-F6: a payload is an object or nothing. A string, number or list used to
  // skip every check below and still count as a legal ball.
  if (payload != null && (typeof payload !== 'object' || Array.isArray(payload))) {
    return refuse(400, { error: 'payload must be an object' });
  }
  // Cricket gap 9: a super over is played only when a knockout cricket match
  // ended level — and the next one only when the last was level too. P2C-27: or a league / group match whose
  // tournament sends a tie to a super over.
  const soNo = superOverNumber(payload);
  if (payload && 'super_over' in payload && !soNo) {
    return refuse(400, { error: 'A super over is numbered 1, 2, 3…', code: 'BAD_SUPER_OVER' });
  }
  if (soNo) {
    const slugSo = normSportSlug((await getSport(String(match.sport_id)))?.slug);
    const ss = (match.score_summary ?? {}) as { A?: { runs?: number; balls?: number; wickets?: number }; B?: { runs?: number; balls?: number; wickets?: number }; super_overs?: Array<{ done?: boolean; winner?: string | null }> };
    const batted = (x?: { balls?: number; wickets?: number }) => Number(x?.balls ?? 0) > 0 || Number(x?.wickets ?? 0) > 0;
    // F139: level on the runs, or on a DLS target.
    // F139: with a DLS target in force only the target says tied (level runs can be a DLS win).
    const level = batted(ss.A) && batted(ss.B) && ((ss as { dls_applied?: unknown }).dls_applied
      ? tiedOnDlsTarget(ss as never, (match as { toss_choice?: string | null }).toss_choice ?? null)
      : Number(ss.A?.runs ?? 0) === Number(ss.B?.runs ?? 0));
    // P2C-27 (Dipak, 3 Dec 2026: A): a league / group match too, when its tournament sends a tied match to a super over
    const bracket = !!(await superOverDecides(match as { tournament_id: string | null; round: number | null; group_label: string | null }));
    // Stage 15 follow-up: a tied game of a cricket series is decided by a super over too.
    const soSeries = slugSo === 'cricket' && !!tieSpecOf('cricket', rulesOf('cricket', match as never))?.series;
    if (slugSo !== 'cricket' || (!bracket && !soSeries) || !level) {
      return refuse(409, { error: 'A super over decides only a cricket match that ended level in a knockout, a series, or a league set to play one.', code: 'SUPER_OVER_NOT_ALLOWED' });
    }
    const sos = ss.super_overs ?? [];
    const last = sos[sos.length - 1];
    // E64 gaps (L3 review): a wicket off its own extra (a run-out while running a bye that was the super over's 6th
    // ball, or off a wide / no-ball that ended it) belongs to that super over even though its balls are done — it
    // is no further ball. Only when the event just before it is that extra, in the same super over.
    let offItsExtra = false;
    if (event_type === 'wicket' && payload?.is_extra === true && payload?.off != null && soNo === sos.length && last?.done) {
      const { data: prev } = await supabase.from('match_events').select('event_type, payload').eq('match_id', matchId).order('created_at', { ascending: false }).limit(1).maybeSingle();
      const pv = (Array.isArray(prev) ? prev[prev.length - 1] : prev) as { event_type?: string; payload?: Record<string, unknown> } | null;
      offItsExtra = pv?.event_type === 'extra' && superOverNumber(pv.payload) === soNo && pv.payload?.team_side === payload.team_side;
    }
    if (!offItsExtra && last?.done && last.winner) {
      return refuse(409, { error: 'The super over has decided the match — end it.', code: 'SUPER_OVER_DECIDED' });
    }
    if (!offItsExtra && (soNo > sos.length + 1 || (soNo === sos.length + 1 && sos.length > 0 && !last?.done) || soNo < sos.length || (soNo === sos.length && last?.done))) {
      return refuse(409, { error: sos.length && !last?.done ? `Finish super over ${sos.length} first.` : 'That super over isn’t the one being played.', code: 'SUPER_OVER_OUT_OF_ORDER' });
    }
  }
  // B06-F6: cricket extras and dismissals are closed lists — an unknown one
  // counted a run or a wicket nobody can name.
  if (event_type === 'extra' && payload && payload.type != null && !CRICKET_EXTRA_TYPES.has(String(payload.type))) {
    return refuse(400, { error: 'An extra must be a wide, no-ball, bye or leg bye.', code: 'BAD_EXTRA_TYPE' });
  }
  if (event_type === 'wicket' && payload && payload.wicket_type != null && !isKnownWicketType(payload.wicket_type)) {
    return refuse(400, { error: 'That isn’t a way a batter can be out.', code: 'BAD_WICKET_TYPE' });
  }
  // F141: the non-striker run out; a wicket off a wide or a no-ball — and nothing that can't happen.
  if (event_type === 'wicket' && payload) {
    const shape = wicketShapeProblem(payload);
    if (shape) return refuse(400, { error: shape, code: 'BAD_WICKET' });
  }
  // Audit #48: a run-out's completed runs count (utils/cricketRules wicketRuns);
  // they're a whole number, 0 or more. (L3 FF-S1: obstructing the field's too.) Runs on any other wicket count for
  // nothing, and aren't refused (an older client's event goes in as before).
  if (event_type === 'wicket' && payload && payload.runs != null) {
    const r = Number(payload.runs);
    if (!Number.isInteger(r) || r < 0 || r > Number.MAX_SAFE_INTEGER) return refuse(400, { error: 'Runs completed are a whole number, 0 or more.', code: 'BAD_WICKET_RUNS' });
  }

  // SC-228: validate numeric scoring inputs so a buggy/malicious client can't
  // corrupt a score (negative subtracts, huge inflates). Clean 400, no write.
  // Bounds by family: point/board `value` 1..3 (basketball 3-pointer, carrom
  // queen 3, rally 1); cricket `runs` 0..7 (dot ball .. six + overthrow buffer);
  // `period`/set/ply and `clock_seconds` 0 or more (Stage 13 · CR3: no tops —
  // a chess clock can be any length; only the integer column's limit). team_side A|B.
  const outOfRange = (v: unknown, min: number, max: number): boolean =>
    v != null && (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max);
  if (outOfRange(period, 0, PG_INT_MAX)) {
    return refuse(400, { error: 'period must be a whole number, 0 or more' });
  }
  if (outOfRange(clock_seconds, 0, PG_INT_MAX)) {
    return refuse(400, { error: 'clock_seconds must be a whole number, 0 or more' });
  }
  if (payload && typeof payload === 'object') {
    if (payload.team_side != null && payload.team_side !== 'A' && payload.team_side !== 'B') {
      return refuse(400, { error: 'team_side must be "A" or "B"' });
    }
    // A5: a carrom BOARD result carries what the board was worth (pieces left
    // 0–9, +3 queen) — the only score event worth more than 3 (or 0).
    const isBoard = payload.kind === 'board';
    if (isBoard) {
      if (outOfRange(payload.pieces_left, 0, CARROM_MAX_PIECES)) {
        return refuse(400, { error: `pieces_left must be an integer between 0 and ${CARROM_MAX_PIECES}` });
      }
      if (payload.queen != null && typeof payload.queen !== 'boolean') {
        return refuse(400, { error: 'queen must be true or false' });
      }
      // BUILD 3.72: the score is recomputed anyway. Stage 13 · CR3: the queen is
      // worth the match's own number (no top), so a board is at most 9 + that.
      const boardRules = match.sport_id ? rulesOf('carrom', match) : null;
      const queenWorth = Math.min(CARROM_QUEEN_MAX, Math.max(3, Number(boardRules?.queenPoints ?? 3)));
      if (outOfRange(payload.value, 0, CARROM_MAX_PIECES + queenWorth)) {
        return refuse(400, { error: 'value is out of range for a board' });
      }
    } else if (payload.kind === 'coin') {
      // BUILD 3.77: point carrom — one piece, worth its colour; only in a point-carrom match.
      const slug = match.sport_id ? normSportSlug((await getSport(match.sport_id))?.slug) : '';
      const r = slug === 'carrom' ? rulesOf(slug, match) : null;
      if (!r || r.carromMode !== 'points') return refuse(400, { error: 'A piece is scored only in point carrom.', code: 'BAD_COIN' });
      if (payload.coin !== 'white' && payload.coin !== 'black' && payload.coin !== 'queen') return refuse(400, { error: 'A piece is white, black or the queen.', code: 'BAD_COIN' });
      if (payload.value != null && Number(payload.value) !== pointCoinValue(payload.coin, r.queenValue ?? 50)) {
        return refuse(400, { error: 'That piece isn’t worth that.', code: 'BAD_COIN' });
      }
      // N-R7-S30: a piece already pocketed this board (the queen is one piece) is refused, not stored as a no-op.
      const prior = (opts.batch ? [] : (await matchEventsAll(match.id, 'event_type, payload', (q) => q.eq('event_type', 'score'))) ?? []) as Array<{ payload?: { kind?: unknown; coin?: unknown } }>;
      const pc = pointCarromReplay(prior.filter((e) => e.payload?.kind === 'coin').map((e) => ({ side: sideOfPayload(e.payload), coin: e.payload!.coin as PointCoin }))
        .filter((x) => x.coin === 'white' || x.coin === 'black' || x.coin === 'queen'), { gamesToWin: winsToWin(r), queenValue: r.queenValue ?? 50 });
      if (!pc.winner && pc.left[payload.coin as PointCoin] <= 0) {
        return refuse(409, { error: payload.coin === 'queen' ? 'The queen is already pocketed this board.' : `No ${payload.coin} pieces are left on this board.`, code: 'PIECE_GONE' });
      }
    } else if (outOfRange(payload.value, 1, 3)) {
      return refuse(400, { error: 'value must be an integer between 1 and 3' });
    }
    // BUILD 3.14: a roof penalty (box cricket) rides on a ball: −1 or less (Stage 13 · CR3: no bottom).
    if (payload.penalty_runs !== undefined) {
      if (event_type !== 'ball' || penaltyRunsOf(payload) === 0) {
        return refuse(400, { error: 'penalty_runs is a whole number, -1 or less, on a ball.', code: 'BAD_PENALTY_RUNS' });
      }
      if (rulesOf('cricket', match).style !== 'box') {
        return refuse(400, { error: 'Roof penalties are for box cricket.', code: 'BAD_PENALTY_RUNS' });
      }
    }
    // BUILD 3.6: a wide / no-ball worth 2 makes a no-ball six 8.
    const wideOrNb = event_type === 'extra' && (payload.type === 'Wd' || payload.type === 'Nb');
    // Stage 13 · CR3 (Dipak): no top on runs off a ball (all-run overthrows);
    // only the integer column's limit.
    if (outOfRange(payload.runs, 0, INT_MAX)) {
      return refuse(400, { error: 'runs must be a whole number, 0 or more' });
    }
    // BUILD 3.6: a wide / no-ball carries the match's penalty. An older app
    // sends none and adds 1 — right only where a wide is worth 1, so it can't
    // score a match that counts them otherwise.
    if (wideOrNb) {
      const want = rulesOf('cricket', match).extraRuns ?? 1;
      // BUILD 3.7: where wides / no-balls aren't bowled again the app marks
      // each one `rebowl: false` (a ball of the over); an older app can't.
      const rebowl = rulesOf('cricket', match).rebowl !== false;
      if (payload.penalty === undefined && !rebowl) {
        return refuse(409, {
          error: 'This match counts a wide or no-ball as a ball of the over. Update SportClan to score it.',
          code: 'EXTRA_RUNS_UPDATE_APP',
        });
      }
      if (payload.penalty !== undefined && (payload.rebowl === false) === rebowl) {
        return refuse(400, {
          error: rebowl ? 'A wide or no-ball is bowled again in this match.' : 'A wide or no-ball counts as a ball of the over in this match.',
          code: 'BAD_REBOWL',
        });
      }
      if (payload.penalty === undefined) {
        if (want !== 1) {
          return refuse(409, {
            error: `This match counts a wide or no-ball as ${want} run${want === 1 ? '' : 's'}. Update SportClan to score it.`,
            code: 'EXTRA_RUNS_UPDATE_APP',
          });
        }
      } else if (payload.penalty !== want) {
        return refuse(400, { error: `A wide or no-ball is worth ${want} run${want === 1 ? '' : 's'} in this match.`, code: 'BAD_PENALTY' });
      } else if (typeof payload.runs === 'number' && payload.runs < want) {
        return refuse(400, { error: `A wide or no-ball here is at least ${want} run${want === 1 ? '' : 's'}.`, code: 'BAD_PENALTY' });
      }
    }
  }

  // BUILD 3.32: a first-to basketball game is over once a side reaches the
  // target — a basket after it is refused (the app closes its pad there too).
  // N-R7-S27: a free throw ('ft') too — it slipped past this check.
  if (event_type === 'score' && payload && typeof payload === 'object' && /^([123]pt|ft)$/.test(String(payload.kind ?? ''))) {
    // BUILD 3.33: 3x3 scores 1s and 2s — no 3.
    if (rulesOf('basketball', match).pointSet === '12' && Number(payload.value) === 3) {
      return refuse(400, { error: 'This game scores 1s and 2s (3x3) — there’s no 3.', code: 'BAD_POINTS' });
    }
    const target = rulesOf('basketball', match).targetScore;
    const ss = (match.score_summary ?? {}) as { A?: { score?: number; points?: number }; B?: { score?: number; points?: number } };
    const pts = (x?: { score?: number; points?: number }) => Number(x?.score ?? x?.points ?? 0);
    // N-R7-S27: 3x3's overtime is won by the first to `overtimeTo` points in it — the game is over there too.
    const otTo = rulesOf('basketball', match).overtimeTo;
    const regulation = Number(rulesOf('basketball', match).periods ?? 4) || 4;
    const periods = Array.isArray((ss as { periods?: unknown }).periods) ? (ss as { periods: Array<{ A?: number; B?: number }> }).periods : [];
    // N-R7-S132: with an overtime target the first-to target (3x3's 21) ends regular time only — from 20–20 the overtime goes on past 21.
    const inOvertimeTo = !!otTo && periods.length > regulation;
    if (target && !inOvertimeTo && (pts(ss.A) >= target || pts(ss.B) >= target)) {
      return refuse(409, { error: `A side has reached ${target} — the game is over. End the match.`, code: 'TARGET_REACHED' });
    }
    if (otTo && periods.length > regulation) {
      let otA = 0; let otB = 0;
      for (const p of periods.slice(regulation)) { otA += Number(p?.A ?? 0); otB += Number(p?.B ?? 0); }
      if (otA >= otTo || otB >= otTo) {
        return refuse(409, { error: `A side has reached ${otTo} in overtime — the game is over. End the match.`, code: 'TARGET_REACHED' });
      }
    }
  }
  // N-R7-S32: after regulation (and after each overtime) a basketball game moves on only while level —
  // a lead there is the result (the app's canStartNextPeriodOf hides the button; the server took it).
  if (event_type === 'period_change' && match.sport_id && !opts.batch) {
    const slugP = normSportSlug((await getSport(match.sport_id))?.slug);
    const ssP = (match.score_summary ?? {}) as { A?: { score?: number; points?: number }; B?: { score?: number; points?: number }; periods?: unknown };
    if (slugP === 'basketball' && !tieSpecOf(slugP, rulesOf(slugP, match))?.series && Array.isArray(ssP.periods)) {
      const regulation = Number(rulesOf('basketball', match).periods ?? 4) || 4;
      const n = ssP.periods.length;
      const ptsP = (x?: { score?: number; points?: number }) => Number(x?.score ?? x?.points ?? 0);
      const a = ptsP(ssP.A); const b = ptsP(ssP.B);
      // A level 0–0 one-period game is "played" once anything was recorded (N-TC-1, as the app).
      const played = n >= regulation && a === b && a + b === 0 && n <= 1
        ? (((await supabase.from('match_events').select('id', { count: 'exact', head: true }).eq('match_id', match.id)) as { count?: number | null }).count ?? 0) > 0
        : false;
      if (!canStartNextPeriodOf(n, a, b, regulation, played)) {
        return refuse(409, { error: a === b ? 'Nothing has been played yet — there’s no overtime at 0–0.' : 'A side leads after the last period — that’s the result. End the match.', code: 'NO_NEXT_PERIOD' });
      }
    }
  }

  // Phase 3 · decision 2: a RANKED singles match cannot start until the
  // opponent has accepted. Checked only before the first point (status still
  // scheduled) — once it is live, it was accepted. 409 so the scorer's outbox
  // halts and asks rather than dropping the point.
  // V-3: a serve swap before the first rally is a pre-match setting (the
  // toss), not play — it neither starts the match nor needs the opponent's yes.
  if (event_type !== 'serve_swap' && match.status === 'scheduled') {
    const gate = await pendingRankedOpponent(match);
    if (gate.pending) {
      return refuse(409, {
        error: `${gate.opponentName ?? 'Your opponent'} hasn't accepted this ranked match yet. It can start once they do.`,
        code: 'OPPONENT_NOT_ACCEPTED',
      });
    }
  }

  // BUILD 3.58: a side-out 'rally' event only in a side-out pickleball match —
  // in any other it would score as a point (the rollups count every score).
  if (event_type === 'score' && payload && payload.kind === 'rally') {
    const slug = match.sport_id ? normSportSlug((await getSport(match.sport_id))?.slug) : '';
    if (!takesSideOutRally(slug, rulesOf(slug, match))) { // N-R7-S17: and a pickleball tie with a side-out match (MLP)
      return refuse(400, { error: 'A rally without a point is for side-out pickleball.', code: 'BAD_RALLY' });
    }
  }
  // A side-out match takes rallies, not points (a point would bypass the serve) —
  // Stage 9 · T9: except a penalty point (a technical foul), which is one.
  if (event_type === 'score' && payload && payload.kind !== 'rally' && payload.kind !== 'penalty' && match.sport_id) {
    const slug = normSportSlug((await getSport(match.sport_id))?.slug);
    if (slug === 'pickleball' && rulesOf(slug, match).scoring === 'sideout') {
      return refuse(409, { error: 'This match uses side-out scoring — update SportClan to score it.', code: 'SIDEOUT_NEEDS_UPDATE' });
    }
  }

  // N-R7-S178 (Step 2 FINAL, SPP1-PKB-106): a best-of match (pickleball, badminton, table tennis, volleyball,
  // tennis, carrom; a team tie too) already decided takes no more points — another phone's queued match point,
  // sent after this server had the winning one, was stored (a 2nd winning point; the player's points 23 for 22).
  // As /complete reads it (bestOfState). An action the server already has (its key) is a replay, not a new point.
  if (event_type === 'score' && match.sport_id) {
    const slugD = normSportSlug((await getSport(match.sport_id))?.slug);
    const bo = bestOfState(slugD, (match.score_summary ?? null) as Record<string, any> | null, match);
    if (bo?.decided) {
      const had = opts.clientKey
        ? (await supabase.from('match_events').select('id').eq('match_id', matchId).eq('client_key', opts.clientKey).maybeSingle()).data
        : null;
      if (!had) return refuse(409, { error: 'The match is already decided — this point wasn’t counted. End the match.', code: 'MATCH_DECIDED' });
    }
  }

  // Audit #51: a score event the score can't use was stored anyway — the
  // timeline said GOAL, the score stayed 0–0. In football and hockey a score is
  // a goal or an own goal; in basketball it carries its points (1–3).
  if (event_type === 'score' && match.sport_id) {
    const slug51 = normSportSlug((await getSport(match.sport_id))?.slug);
    const p51 = (payload && typeof payload === 'object' ? payload : {}) as { kind?: unknown; value?: unknown };
    if ((slug51 === 'football' || slug51 === 'hockey') && p51.kind !== 'goal' && p51.kind !== 'own_goal') {
      return refuse(400, { error: 'A goal is scored as a goal or an own goal.', code: 'BAD_SCORE_KIND' });
    }
    if (slug51 === 'basketball' && p51.value == null) {
      return refuse(400, { error: 'A basket says how many points it’s worth (1, 2 or 3).', code: 'BAD_SCORE_KIND' });
    }
  }

  // BD-10 review MUST-1: a "new shuttle" note names a game of this match (1 … its games) — never an open-ended number
  if (event_type === 'note' && payload && payload.kind === 'shuttle') {
    const g = Number(payload.game);
    const games = Math.max(1, Math.floor(Number((match.rules as { bestOf?: unknown } | null)?.bestOf ?? 3)) || 3);
    if (!Number.isInteger(g) || g < 1 || g > games) return refuse(400, { error: `A new shuttle is for game 1 to ${games} of this match.`, code: 'BAD_NOTE' });
  }
  // BUILD 3.66: time called at the buzzer — a timed tennis match only.
  if (event_type === 'note' && payload && payload.kind === 'buzzer') {
    const slug = match.sport_id ? normSportSlug((await getSport(match.sport_id))?.slug) : '';
    // BUILD 3.76: and a timed carrom game.
    // Stage 11 · PB9: and a timed badminton, table tennis, pickleball or volleyball match.
    const timedHere = slug === 'tennis' || RALLY_TIMED.has(slug) ? !!rulesOf(slug, match).timeLimitMinutes || tieHasTimedMatch(rulesOf(slug, match)) /* N-R7-S19: a tie's timed match (WPBL) */ : slug === 'carrom' ? !!rulesOf(slug, match).gameMinutes : false;
    if (!timedHere) {
      return refuse(400, { error: 'Time is called only in a timed match (or a timed carrom game).', code: 'BAD_NOTE' });
    }
  }
  // Stage 11 · PB6: a point off the offender, or the game forfeited — a step of
  // this match's conduct ladder, in a sport scored in games (rally sports).
  if (event_type === 'note' && payload && (payload.kind === 'point_off' || payload.kind === 'game_forfeit')) {
    const slug = match.sport_id ? normSportSlug((await getSport(match.sport_id))?.slug) : '';
    const effect = payload.kind === 'point_off' ? 'point_off' : 'forfeit_game';
    const onLadder = conductLadder(slug, rulesOf(slug, match)).some((k) => ladderStepDef(slug, k).effect === effect);
    if (!SET_CONFIG[slug] || !onLadder) {
      return refuse(400, { error: payload.kind === 'point_off' ? 'A point off isn’t a penalty in this match.' : 'Forfeiting a game isn’t a penalty in this match.', code: 'BAD_NOTE' });
    }
    if (payload.team_side !== 'A' && payload.team_side !== 'B') return refuse(400, { error: 'Say whose penalty it is.', code: 'BAD_NOTE' });
  }
  // Stage 15 · BB2: a basketball foul's kind is one FIBA has. CR-4 C: carrom's is 'time' (or none).
  if (event_type === 'foul' && payload && payload.kind != null) {
    const slugF = match.sport_id ? normSportSlug((await getSport(match.sport_id))?.slug) : '';
    const badFoul = foulKindRefusal(slugF, payload.kind);
    if (badFoul) return refuse(400, badFoul);
  }
  // N-R7-S175 (SIDE-C26x-1): a series is played game by game — a game's end that names its game
  // names the game in play (the games ended so far + 1), and an event tagged with a game can't name
  // a later one. A game 3 end with game 1 still in play was stored; only a decided series refused
  // (that refusal still answers first). A QR hand-over's ops are checked against the score before
  // them (no per-op state checks), so it is left out, as the period check.
  if (!opts.batch && payload && payload.game != null && match.sport_id) {
    const slugGm = normSportSlug((await getSport(match.sport_id))?.slug);
    const specGm = tieSpecOf(slugGm, rulesOf(slugGm, match));
    const tGm = (match.score_summary as { tie?: { decided?: unknown } } | null)?.tie;
    if (specGm?.series && tGm?.decided !== 'A' && tGm?.decided !== 'B') {
      const g = payload.game;
      if (!(typeof g === 'number' && Number.isInteger(g) && g >= 1)) return refuse(400, { error: 'A series game is numbered 1, 2, 3…', code: 'BAD_GAME' });
      const notesGm = ((await matchEventsAll(match.id, 'event_type, payload', (q) => q.eq('event_type', 'note'))) ?? []) as Array<{ payload?: { kind?: unknown } }>; // audit #38
      const inPlay = notesGm.filter((n) => n.payload?.kind === 'game_end').length + 1;
      const games = specGm.rubbers.length;
      if (event_type === 'note' && payload.kind === 'game_end' && (g !== inPlay || inPlay > games)) {
        return refuse(409, { error: inPlay > games ? 'Every game of the series is played — end the match.' : `Game ${inPlay} is the game in play — end it first.`, code: 'NOT_GAME_IN_PLAY' });
      }
      if (g > inPlay || g > games) {
        return refuse(409, { error: g > games ? `The series has ${games} games.` : `Game ${g} hasn’t started — game ${inPlay} is in play.`, code: 'NOT_GAME_IN_PLAY' });
      }
    }
  }
  // Stage 15 · BB6 / BB9: a series game's end, the possession arrow.
  if (event_type === 'note' && payload && (payload.kind === 'game_end' || payload.kind === 'arrow' || payload.kind === 'arrow_flip')) {
    const slug = match.sport_id ? normSportSlug((await getSport(match.sport_id))?.slug) : '';
    if (payload.kind === 'game_end' && !tieSpecOf(slug, rulesOf(slug, match))?.series) return refuse(400, { error: 'A game ends that way only in a series.', code: 'BAD_NOTE' });
    // A series game is won: a level one plays on (overtime, or the next goal) — it would count for nobody.
    // Stage 15 follow-up: a cricket series game ends with its winner (from its result, a super over or an award) and who bats first next.
    if (payload.kind === 'game_end' && slug === 'cricket') {
      if (payload.winner != null && payload.winner !== 'A' && payload.winner !== 'B') return refuse(400, { error: 'A game’s winner is one of the two sides.', code: 'BAD_NOTE' });
      if (payload.next_first != null && payload.next_first !== 'A' && payload.next_first !== 'B') return refuse(400, { error: 'Say which side bats first next.', code: 'BAD_NOTE' });
      // N-R3A-2: a typed super over — whole runs, not level, and its winner is the game's.
      if (payload.super_over_runs != null) {
        const so = gameEndSuperOver(payload);
        if (!so) return refuse(400, { error: 'Enter each side’s super over runs — whole numbers, not level.', code: 'BAD_NOTE' });
        if (payload.winner !== superOverWinner(so.A, so.B)) return refuse(400, { error: 'The game’s winner is the side that won the super over.', code: 'BAD_NOTE' });
      }
      const t = (match.score_summary as { tie?: { decided?: unknown } } | null)?.tie;
      if (t?.decided === 'A' || t?.decided === 'B') return refuse(409, { error: 'The series is decided — end the match.', code: 'SERIES_DECIDED' });
    } else if (payload.kind === 'game_end') {
      // N-R7-S39: a decided series has no more games — the same refusal as cricket's (it used to say 'the game is level').
      const dt = (match.score_summary as { tie?: { decided?: unknown } } | null)?.tie;
      if (dt?.decided === 'A' || dt?.decided === 'B') return refuse(409, { error: 'The series is decided — end the match.', code: 'SERIES_DECIDED' });
      const ss = (match.score_summary ?? {}) as { A?: { points?: unknown }; B?: { points?: unknown } };
      if (Number(ss.A?.points ?? 0) === Number(ss.B?.points ?? 0)) {
        // Stage 15 follow-up: football / hockey — a level game ends once its shoot-out is decided (kept apart from the goals).
        let decided = false;
        if (slug === 'football' || slug === 'hockey') {
          const notes = await matchEventsAll(match.id, 'event_type, payload', (q) => q.eq('event_type', 'note')); // audit #38
          const all = (notes ?? []) as Array<{ event_type: string; payload: any }>;
          let last = -1; all.forEach((e, i) => { if (e.payload?.kind === 'game_end') last = i; });
          decided = !!gameShootout(all.slice(last + 1), shootoutKicksOf(rulesOf(slug, match)));
        }
        if (!decided) return refuse(400, { error: slug === 'basketball' ? 'The game is level — play on (overtime) until one side leads.' : `The game is level — ${slug === 'hockey' ? 'a shoot-out decides' : 'penalties decide'} it first.`, code: 'GAME_LEVEL' });
      }
    }
    if (payload.kind !== 'game_end' && slug !== 'basketball') return refuse(400, { error: 'The possession arrow is basketball’s.', code: 'BAD_NOTE' });
    if (payload.kind === 'arrow' && payload.team_side !== 'A' && payload.team_side !== 'B') return refuse(400, { error: 'Say which team.', code: 'BAD_NOTE' });
  }
  // Stage 16 · HK4: a card's own length is a whole number of minutes.
  if (event_type === 'card' && payload && payload.minutes != null && !(Number.isInteger(payload.minutes) && payload.minutes > 0)) {
    return refuse(400, { error: 'A card’s length is a whole number of minutes.', code: 'BAD_CARD' });
  }
  // N-TC-2 (launch test plan): once a shoot-out has started (and wasn't backed out of), the match's
  // goals are over — a stray GOAL tap turned a level knockout into a win and orphaned the kicks.
  if (event_type === 'score' && payload && match.sport_id) {
    const slugS = normSportSlug((await getSport(match.sport_id))?.slug);
    if (slugS === 'football' || slugS === 'hockey') {
      const notes = (await matchEventsAll(match.id, 'event_type, payload', (q) => q.eq('event_type', 'note'))) as Array<{ payload?: { kind?: unknown } }> | null; // audit #38
      let on = false;
      for (const n of notes ?? []) {
        const k = n.payload?.kind;
        if (k === 'shootout_start') on = true;
        else if (k === 'shootout_cancel' || k === 'game_end') on = false; // backed out of; or a series' next game
      }
      if (on) return refuse(409, { error: `The ${slugS === 'hockey' ? 'shoot-out' : 'penalty shoot-out'} has started — score its kicks, or go back to the match first.`, code: 'IN_SHOOTOUT' });
    }
  }
  // Stage 16 · HK2: how a goal was scored is one the sport has.
  if (event_type === 'score' && payload && payload.how != null && payload.kind === 'goal') {
    const slugG = match.sport_id ? normSportSlug((await getSport(match.sport_id))?.slug) : '';
    if (!goalHowFor(slugG).some((h) => h.key === payload.how)) return refuse(400, { error: 'That isn’t a way a goal is scored here.', code: 'BAD_GOAL_HOW' });
  }
  // N-R2-2 (launch test plan, found in Round 2): a player sent off (a red) can't score, assist or come
  // back on (football; hockey's red is permanent). Only the app's picker left them in.
  if ((event_type === 'score' || event_type === 'assist' || event_type === 'sub') && payload && typeof payload.player_id === 'string' && payload.player_id) {
    const slugR = match.sport_id ? normSportSlug((await getSport(match.sport_id))?.slug) : '';
    if (slugR === 'football' || slugR === 'hockey') {
      const reds = await mustRead(supabase.from('match_events').select('id').eq('match_id', match.id).eq('event_type', 'card').eq('payload->>kind', 'red').eq('payload->>player_id', payload.player_id).limit(1), 'the cards shown');
      if ((reds ?? []).length) return refuse(400, { error: event_type === 'sub' ? 'A player sent off can’t come back on.' : 'A player sent off can’t be credited — they’re off the field.', code: 'PLAYER_SENT_OFF' });
    }
  }
  // Stage 16 · HK7: a sent-off player can't take a shoot-out kick.
  if (event_type === 'note' && payload && payload.kind === 'shootout_kick' && typeof payload.player_id === 'string') {
    const reds = await mustRead(supabase.from('match_events').select('id').eq('match_id', match.id).eq('event_type', 'card').eq('payload->>kind', 'red').eq('payload->>player_id', payload.player_id).limit(1), 'the cards shown');
    if ((reds ?? []).length) return refuse(400, { error: 'A player sent off can’t take a shoot-out kick.', code: 'SHOOTOUT_SENT_OFF' });
  }
  // FOUND-1 (football audit round 1 · R1-2, 9 Dec 2026): without rolling subs a football player who has been
  // replaced takes no further part (IFAB Law 3.3). FOUND-3: only players on the pitch at the end take shoot-out
  // kicks (Law 10) — not one who went off and stayed off. This game's subs only (a series' next game starts afresh).
  if (((event_type === 'sub') || (event_type === 'note' && payload?.kind === 'shootout_kick')) && payload && typeof payload.player_id === 'string' && payload.player_id) {
    const slugF = match.sport_id ? normSportSlug((await getSport(match.sport_id))?.slug) : '';
    const rollingF = rulesOf(slugF, match).rollingSubs === true;
    if (slugF === 'football' && (event_type === 'note' || !rollingF)) {
      const evs = ((await matchEventsAll(match.id, 'event_type, payload', (q) => q.in('event_type', ['sub', 'note']))) ?? []) as Array<{ event_type: string; payload?: Record<string, unknown> | null }>;
      const sideF = payload.team_side === 'B' ? 'B' : 'A';
      const off = new Set<string>();
      for (const e of evs) {
        const p = e.payload ?? {};
        if (e.event_type === 'note' && p.kind === 'game_end') { off.clear(); continue; }
        if (e.event_type !== 'sub' || (p.team_side === 'B' ? 'B' : 'A') !== sideF) continue;
        if (typeof p.player_id === 'string' && rollingF) off.delete(p.player_id); // rolling: back on the pitch
        if (typeof p.off_id === 'string') off.add(p.off_id);
      }
      if (off.has(payload.player_id)) {
        return refuse(400, event_type === 'sub'
          ? { error: 'A player who has been replaced can’t come back on in this match (no rolling subs).', code: 'NO_REENTRY' }
          : { error: 'Only players on the pitch at the end take shoot-out kicks — this player was replaced.', code: 'SHOOTOUT_OFF_PITCH' });
      }
    }
  }
  // Stage 15 follow-up: a series game's shoot-out tally (football, hockey) — kept apart from the goals.
  if (event_type === 'note' && payload && payload.kind === 'shootout') {
    const slug = match.sport_id ? normSportSlug((await getSport(match.sport_id))?.slug) : '';
    if ((slug !== 'football' && slug !== 'hockey') || !tieSpecOf(slug, rulesOf(slug, match))?.series) return refuse(400, { error: 'A shoot-out tally is kept this way only in a football or hockey series.', code: 'BAD_NOTE' });
    const sp = shootoutProblem(payload.A, payload.B, null, slug); // N-RWD3-1
    if (sp) return refuse(400, { error: sp, code: 'BAD_NOTE' });
  }
  // Stage 14 · VB1 / VB7 / VB12 / VB8: volleyball's court notes and its PVL extras, basketball's stats.
  if ((event_type === 'note' && payload && ['rotation', 'libero', 'super_point', 'stat'].includes(payload.kind))
    || (event_type === 'score' && payload && (payload.kind === 'fault' || payload.super_serve === true || payload.super_point === true || Number(payload.value ?? 1) > 1))) {
    const slug = match.sport_id ? normSportSlug((await getSport(match.sport_id))?.slug) : '';
    const r = rulesOf(slug, match);
    const vbNote = event_type === 'note' && payload.kind !== 'stat';
    if (vbNote && slug !== 'volleyball') return refuse(400, { error: 'Line-ups, liberos and Super Points are volleyball’s.', code: 'BAD_NOTE' });
    if (payload.kind === 'stat' && (slug !== 'basketball' || !BASKETBALL_STAT_KEYS.has(String(payload.stat)))) return refuse(400, { error: 'That stat isn’t kept here.', code: 'BAD_NOTE' });
    if (payload.kind === 'stat' && payload.stat === 'miss' && !['ft', '2', '3'].includes(String(payload.shot))) return refuse(400, { error: 'A missed shot is a free throw, a 2 or a 3.', code: 'BAD_NOTE' });
    if (vbNote && payload.team_side !== 'A' && payload.team_side !== 'B') return refuse(400, { error: 'Say which team.', code: 'BAD_NOTE' });
    if (payload.kind === 'rotation' && (!Array.isArray(payload.slots) || payload.slots.some((x: any) => !x || typeof x.name !== 'string' || !x.name.trim()))) {
      return refuse(400, { error: 'A line-up is a list of players by name.', code: 'BAD_NOTE' });
    }
    if (payload.kind === 'super_point' && !r.superPoint) return refuse(400, { error: 'This match has no Super Point.', code: 'BAD_NOTE' });
    // Stage 14 follow-up · VB11: a casual co-ed match — each set's line-up has its women (typed names say).
    if (payload.kind === 'rotation' && r.minWomen && Array.isArray(payload.slots)) {
      const women = payload.slots.filter((x: any) => x?.gender === 'female').length;
      if (women < r.minWomen) return refuse(400, { error: `This match needs at least ${r.minWomen} ${r.minWomen === 1 ? 'woman' : 'women'} on court — the line-up has ${women}.`, code: 'TOO_FEW_WOMEN' });
    }
    if (slug === 'volleyball' && event_type === 'score') {
      // A rally is 1; 2 only for a Super Point won or a Super Serve, when the match plays them.
      const v = Number(payload.value ?? 1);
      if (payload.kind === 'fault' && v !== 1 && !(v === 2 && r.superPoint)) return refuse(400, { error: 'A fault is a point.', code: 'BAD_POINTS' });
      if (payload.super_serve === true && (!r.superServe || v !== 2)) return refuse(400, { error: 'This match has no Super Serve.', code: 'BAD_POINTS' });
      if (payload.super_point === true && (!r.superPoint || v !== 2)) return refuse(400, { error: 'This match has no Super Point.', code: 'BAD_POINTS' });
      if (v > 1 && payload.super_serve !== true && payload.super_point !== true && payload.kind !== 'fault') return refuse(400, { error: 'A volleyball rally is worth 1.', code: 'BAD_POINTS' });
    } else if (payload.kind === 'fault' || payload.super_serve === true || payload.super_point === true) {
      if (event_type === 'score') return refuse(400, { error: 'That’s volleyball’s.', code: 'BAD_POINTS' });
    }
  }
  // Stage 12 · CH8: the chess arbiter's time — added to a clock, or to the
  // opponent of an illegal move or a wrong draw claim. Chess only; whole seconds.
  if (event_type === 'note' && payload && (payload.kind === 'add_time' || payload.kind === 'illegal_move' || payload.kind === 'wrong_claim')) {
    const slug = match.sport_id ? normSportSlug((await getSport(match.sport_id))?.slug) : '';
    if (slug !== 'chess') return refuse(400, { error: 'That’s a chess arbiter’s call.', code: 'BAD_NOTE' });
    if (payload.side !== 'A' && payload.side !== 'B') return refuse(400, { error: 'Say which player.', code: 'BAD_NOTE' });
    const secs = payload.seconds;
    if (typeof secs !== 'number' || !Number.isInteger(secs) || secs < 0 || (payload.kind === 'add_time' && secs === 0)) {
      return refuse(400, { error: 'The time is a whole number of seconds.', code: 'BAD_NOTE' });
    }
  }
  // Stage 12 · CH8: the official corrects a running match clock (football, hockey) by whole seconds.
  // F177: basketball's countdown too — it always has a clock (10-minute quarters unless set).
  if (event_type === 'note' && payload && payload.kind === 'clock_adjust') {
    const slug = match.sport_id ? normSportSlug((await getSport(match.sport_id))?.slug) : '';
    if (slug !== 'basketball' && ((slug !== 'football' && slug !== 'hockey') || !rulesOf(slug, match).periodMinutes)) {
      return refuse(400, { error: 'Only a running match clock can be corrected.', code: 'BAD_NOTE' });
    }
    if (typeof payload.seconds !== 'number' || !Number.isInteger(payload.seconds) || payload.seconds === 0) {
      return refuse(400, { error: 'The correction is a whole number of seconds.', code: 'BAD_NOTE' });
    }
  }
  // TD-1 (review #4): table tennis — one time-out a side in a match (ITTF 3.4.4.2; in a team tie, in each rubber): a
  // second is refused, so a stale phone or a replay can't restart the pad's minute or add a timeline line.
  if (event_type === 'timeout' && match.sport_id && !opts.batch) {
    const slug = normSportSlug((await getSport(match.sport_id))?.slug);
    if (slug === 'tabletennis') {
      const sideOfP = (p: any): 'A' | 'B' => (p?.team_side === 'B' ? 'B' : 'A');
      const side = sideOfP(payload);
      const evs = ((await matchEventsAll(match.id, 'event_type, payload')) ?? []) as Array<{ event_type: string; payload: any }>;
      const rules = rulesOf('tabletennis', match);
      const spec = tieSpecOf('tabletennis', rules);
      const from = spec ? (rollupTieSpec('tabletennis', rules, spec, evs, sideOfP).ends.at(-1) ?? -1) + 1 : 0; // the rubber in play
      if (evs.slice(from).some((e) => e.event_type === 'timeout' && sideOfP(e.payload) === side)) {
        return refuse(409, { error: 'Each side has one time-out in a match.', code: 'TIMEOUT_USED' });
      }
    }
    // PB-5 A (pickleball, 5 Dec 2026): USA Pickleball 2026 Rule 21.A — two standard time-outs a side a game (three
    // in a game to 21). One past the game's allowance is refused (a stale phone, a replay); a team tie's matches
    // are counted by the pad's engine (which ignores one past it).
    if (slug === 'pickleball') {
      const rules = rulesOf('pickleball', match);
      if (!tieSpecOf('pickleball', rules)) {
        const sideOfP = (p: any): 'A' | 'B' => (p?.team_side === 'B' ? 'B' : 'A');
        const side = sideOfP(payload);
        const evs = ((await matchEventsAll(match.id, 'event_type, payload')) ?? []) as Array<{ event_type: string; payload: any }>;
        const cfg = setConfigOf(rules);
        const allowed = pbTimeoutsPerGame(cfg.target);
        let used = 0;
        if (rules.scoring === 'sideout') {
          used = sideOutReplay(evs, { target: cfg.target, winBy2: cfg.winBy2, maxGames: cfg.maxSets, doubles: rules.players === DOUBLES_PLAYERS, ...(cfg.allGames ? { allGames: true } : {}) }).to?.[side] ?? 0;
        } else {
          const gamesDone = (xs: typeof evs) => rollupSets(cfg, xs, sideOfP).setScoresA.length;
          const now = gamesDone(evs);
          used = evs.reduce((n, e, i) => n + (e.event_type === 'timeout' && sideOfP(e.payload) === side && gamesDone(evs.slice(0, i)) === now ? 1 : 0), 0);
        }
        if (used >= allowed) return refuse(409, { error: `Each side has ${allowed} time-outs a game.`, code: 'TIMEOUT_USED' });
      }
    }
  }
  // BUILD 3.53: table tennis's expedite rule — table tennis only, and never
  // once 18 points have been scored in the game (TD-2, ITTF 2.15.2).
  if (event_type === 'note' && payload && payload.kind === 'expedite') {
    const slug = match.sport_id ? normSportSlug((await getSport(match.sport_id))?.slug) : '';
    if (slug !== 'tabletennis') return refuse(400, { error: 'The expedite rule is for table tennis.', code: 'BAD_NOTE' });
    const ss = (match.score_summary ?? {}) as { A?: { points?: number }; B?: { points?: number } };
    // TD-2: by the game's target — 18 points in a game to 11, 38 in a game to 21 (both sides together).
    const target = rulesOf('tabletennis', match).target;
    if (expediteTooLate(target, Number(ss.A?.points ?? 0), Number(ss.B?.points ?? 0))) {
      return refuse(409, { error: `The expedite rule can’t come in once ${plural(expediteCutoff(target), 'point')} have been scored in the game.`, code: 'EXPEDITE_TOO_LATE' });
    }
  }

  // BUILD 3.47: badminton doubles is two a side — play can't start with a side
  // of one (a typed-in side, with no players listed, is fine). Checked before
  // the first point only, like the ranked gate above.
  if (event_type !== 'serve_swap' && match.status === 'scheduled' && match.sport_id) {
    const slug = normSportSlug((await getSport(match.sport_id))?.slug);
    const rules = rulesOf(slug, match);
    if (slug === 'badminton' && rules.players === DOUBLES_PLAYERS) {
      const { data: parts } = await supabase.from('match_participants').select('team_side').eq('match_id', matchId);
      const rows = (parts ?? []) as Array<{ team_side?: string | null }>;
      const counts = { A: rows.filter((r) => r.team_side === 'A').length, B: rows.filter((r) => r.team_side === 'B').length };
      // E64 final h: the teams' names; L3 FB-N3: read only when refusing.
      if (doublesLineupProblem(slug, rules, counts, UNNAMED_SIDE, 'start')) {
        const problem = doublesLineupProblem(slug, rules, counts, await matchSideTexts(match as never), 'start');
        if (problem) return refuse(409, { error: problem, code: 'DOUBLES_TWO_A_SIDE' });
      }
    }
  }

  // A3: a chess result's reason must be one of the shared list (chessRules —
  // the same list the app offers, incl. insufficient material / 50-move rule).
  if (event_type === 'result' && payload && typeof payload === 'object'
    && (payload.winner === 'white' || payload.winner === 'black' || payload.winner === 'draw')
    && !isValidChessReason(payload.winner, payload.reason)) {
    return refuse(400, { error: 'That isn’t a way this result can happen.', code: 'BAD_CHESS_REASON' });
  }

  // F-05 (confirmed live, session 1): a chess result names the player who won.
  // The app sent the WHITE player's id for "Black wins" (it always dispatched
  // results as side A), so the loser was credited and became Player of the
  // Match. A registered player named on a result must be on the winning side.
  if (event_type === 'result' && payload && typeof payload === 'object'
    && (payload.winner === 'white' || payload.winner === 'black')
    && typeof payload.player_id === 'string' && !isGuestId(payload.player_id)) {
    // Stage 12 · CH5: on a team chess board the winning team is named (its colour depends on the board).
    const wantSide = payload.team_side === 'A' || payload.team_side === 'B' ? payload.team_side : payload.winner === 'white' ? 'A' : 'B';
    const part = await mustRead(supabase
      .from('match_participants').select('team_side')
      .eq('match_id', matchId).eq('user_id', payload.player_id).maybeSingle(), 'the line-up');
    if (part && (part as { team_side?: string }).team_side !== wantSide) {
      return refuse(400, {
        error: `That player is on the other side — ${payload.winner === 'white' ? 'White' : 'Black'}'s player won.`,
        code: 'RESULT_PLAYER_WRONG_SIDE',
      });
    }
  }

  // Guest players (manual entry for casual matches) + untrusted-name hygiene.
  // Ranked matches are real-users-only (ELO/leaderboards) — reject guest ids
  // there as defence-in-depth (the app also hides guest mode for ranked).
  if (payload && typeof payload === 'object') {
    const ids = [payload.player_id, payload.batsman_id, payload.bowler_id];
    if (match.is_ranked && ids.some((v: unknown) => isGuestId(v as string))) {
      return refuse(400, { error: 'Ranked matches require registered players, not guests.' });
    }
    // Q55 (Dipak, 21 Nov 2026): a typed-in name ("Add a player…") is for casual
    // matches. A tournament match keeps its teams' registered players only, so
    // its leaders boards and player stats stay to real accounts.
    if (match.tournament_id && ids.some((v: unknown) => isGuestId(v as string))) {
      return refuse(400, { error: 'A tournament match counts the team’s registered players only. Add the player to the team first, or skip the name.', code: 'GUEST_IN_TOURNAMENT' });
    }
    for (const k of ['player_name', 'batsman_name', 'bowler_name'] as const) {
      if (payload[k] != null) {
        const clean = sanitizePlayerName(payload[k]);
        if (clean) payload[k] = clean;
        else delete payload[k];
      }
    }

    // SC-442 (M6) · one person cannot bat and bowl the same delivery.
    //
    // The app's picker was letting a player from the FIELDING side be chosen
    // as striker, and then the same person as bowler — so one player batted
    // and bowled to himself, and the finished scorecard credited him with runs
    // he had scored for both teams. The picker is now restricted by side, but
    // the server must refuse it too: an old build keeps posting whatever it
    // likes, and this is the only place that sees every delivery.
    //
    // Deliberately narrow. The server cannot cheaply verify squad membership
    // for free-text and guest sides without a per-ball roster lookup, so it
    // asserts the one thing that is impossible in any form of cricket rather
    // than guessing at the rest.
    const batId = payload.batsman_id ?? payload.player_id;
    const bowlId = payload.bowler_id;
    if (batId && bowlId && batId === bowlId) {
      return refuse(400, {
        error: 'The batter and the bowler cannot be the same player.',
        code: 'SAME_PLAYER_BOTH_ROLES',
      });
    }

    // BUILD 3.8: off a free hit the batter is out only as off a no-ball (run
    // out, obstructing, hit twice). Read from the log — only when the match
    // plays free hits and the wicket is one a free hit rules out.
    if (event_type === 'wicket' && payload.is_extra !== true && !allowedOnFreeHit(payload.wicket_type ?? payload.type)
      && rulesOf('cricket', match).freeHit) {
      const log = await matchEventsAll(matchId, 'event_type, payload'); // audit #38: every event
      // Gap 9: within the same innings — the match's own, or this super over's.
      // Stage 15 follow-up: and within the same game of a series.
      const sameInnings = (log ?? []).filter((e: { payload?: unknown }) => superOverNumber(e.payload) === superOverNumber(payload) && cricketGameOf(e.payload) === cricketGameOf(payload));
      if (freeHitNext(sameInnings as never, payload.team_side === 'B' ? 'B' : 'A')) {
        return refuse(400, {
          error: 'It’s a free hit — the batter can only be run out (or out obstructing the field or hitting the ball twice).',
          code: 'FREE_HIT',
        });
      }
    }

    // Cricket gap 1 (5 Oct 2026): a match played without LBW (tennis-ball and
    // box cricket) refuses an LBW. Older apps still show the button; this keeps
    // the scorecard to the match's rules.
    if (event_type === 'wicket' && String(payload.wicket_type ?? payload.type ?? '').toLowerCase().replace(/[^a-z]/g, '') === 'lbw'
      && rulesOf('cricket', match).noLbw) {
      return refuse(400, { error: 'This match is played without LBW — it isn’t a way out here.', code: 'NO_LBW' });
    }
    // NEW-1 (E64): one tip, one hand and six and out are ways out only when the match plays them.
    if (event_type === 'wicket') {
      const off = ruleOffWicketRefusal(payload.wicket_type ?? payload.type, rulesOf('cricket', match));
      if (off) return refuse(400, off);
    }

    // BUILD 3.5: a bowler who has bowled the match's max overs can't bowl
    // again. A delivery of theirs — a ball, a wide, a no-ball, a bye — is
    // refused; a wicket off no ball (a run-out on a wide, a retirement) is not
    // their delivery and goes through. The summary's rollup counts their balls.
    const isDelivery = event_type === 'ball' || event_type === 'extra' || (event_type === 'wicket' && payload.is_extra !== true);
    // Gap 9: the match's quota doesn't stop anyone bowling a super over.
    if (bowlId && isDelivery && !superOverNumber(payload)) {
      const limit = rulesOf('cricket', match).bowlerOvers;
      let bowled = (match.score_summary as { players?: Record<string, { bowl_balls?: number }> } | null)?.players?.[bowlId]?.bowl_balls;
      // Stage 15 follow-up: in a series the limit is a game's — count this game's balls only.
      if (limit != null && tieSpecOf('cricket', rulesOf('cricket', match))?.series) {
        const log = await matchEventsAll(matchId, 'event_type, payload'); // audit #38
        bowled = aggregateCricketPlayers(mainEvents(cricketGameEvents((log ?? []) as Array<{ event_type: string; payload: any }>, cricketGameOf(payload))))[bowlId]?.bowl_balls;
      }
      if (bowlerQuotaDone(bowled, limit)) {
        return refuse(409, {
          error: `This bowler has bowled their ${limit} over${limit === 1 ? '' : 's'} — the most one bowler may bowl in this match.`,
          code: 'BOWLER_QUOTA_DONE',
        });
      }
      // F144 (launch test plan; Law 17.8): no bowler bowls two overs in a row — only the app checked.
      // Asked only at the start of an over (the summary's legal balls, a whole number of overs).
      const batSide: 'A' | 'B' = payload.team_side === 'B' ? 'B' : 'A';
      const ballsSoFar = Number((match.score_summary as Record<string, { balls?: unknown } | undefined> | null)?.[batSide]?.balls ?? 0);
      if (ballsSoFar > 0 && ballsSoFar % 6 === 0) {
        const log = ((await matchEventsAll(matchId, 'event_type, payload')) ?? []) as Array<{ event_type: string; payload: any }>; // audit #38
        const series = !!tieSpecOf('cricket', rulesOf('cricket', match))?.series;
        const inn = mainEvents(series ? cricketGameEvents(log, cricketGameOf(payload)) : log)
          .filter((e) => e.payload?.team_side === batSide && isBallOfOver(e.event_type, e.payload));
        const lastBowler = inn.length > 0 && inn.length % 6 === 0 ? inn[inn.length - 1]!.payload?.bowler_id : null;
        if (lastBowler && lastBowler === bowlId) {
          return refuse(409, { error: 'This bowler bowled the last over — someone else bowls this one.', code: 'BOWLER_CONSECUTIVE' });
        }
      }
    }
  }

  return null;
}

/**
 * V-3 · N-R7-S15 (Step 2, SPP1-TTN-138): does this event start play (flip a scheduled match to live)?
 * A serve swap, the warm-up, a misconduct before the first point and a receiver swap are pre-play:
 * the match goes live on the first point (a penalty point included) or any other event.
 */
export function startsPlayEvent(eventType: string, payload: unknown): boolean {
  if (eventType === 'serve_swap') return false;
  const kind = (payload as { kind?: unknown } | null | undefined)?.kind;
  return !(eventType === 'note' && (kind === 'warmup' || kind === 'violation' || kind === 'receiver_swap' || kind === 'shuttle')); // BD-10 review: an opening shuttle isn't play
}

/**
 * A scheduled match goes live on its first accepted play (never a downgrade of
 * a finished one). Shared with the QR handoff, which used to leave a first-play
 * match on `scheduled` (B06-F1).
 */
export async function promoteToLive(matchId: string, match: { status?: string | null }): Promise<void> {
  if (match.status !== 'scheduled') return;
  try {
    await supabase.from('matches').update({ status: 'live' }).eq('id', matchId).eq('status', 'scheduled');
  } catch {
    // best-effort — don't block scoring on the status flip
  }
}

/**
 * N-R7-S129 (Step 2 B10, SIDE-X7b-UNDOSTART): chess only. The pad's '▶ Start clock' note makes the game
 * live (N-R7-268); when Undo takes that start away and nothing that starts play is left (no move, no
 * result), the pad is back to READY — so the game goes back to scheduled, as it was before the start.
 * Before, it stayed 'live' with 0 events and Match detail read LIVE · In progress beside an idle banner.
 * Never a finished or voided game; other sports keep their status after an undo.
 */
// N-R7-S181 (Step 3 final pass, SIDE-A5r6-1, SP-BKB-134): the kick-off sports' '⏱ KICK-OFF / PUSH-BACK / TIP-OFF ·
// start the clock' is the same kind of start as chess's '▶ Start clock' — undoing it (nothing else that starts
// play left) put the pad back to READY while the server stayed 'live' with 0 events ('BASKETBALL · LIVE').
const UNSTART_ON_UNDO = new Set(['chess', 'football', 'hockey', 'basketball']);
export async function unstartChessIfNoPlay(matchId: string): Promise<boolean> {
  try {
    const { data: m } = await supabase.from('matches').select('sport_id, status, voided_at').eq('id', matchId).maybeSingle();
    if (!m || m.status !== 'live' || m.voided_at) return false;
    if (!UNSTART_ON_UNDO.has(normSportSlug((await getSport(m.sport_id as string))?.slug))) return false;
    const rest = await matchEventsAll<{ event_type: string; payload: unknown }>(matchId, 'event_type, payload');
    if (rest.some((e) => startsPlayEvent(e.event_type, e.payload))) return false;
    await supabase.from('matches').update({ status: 'scheduled' }).eq('id', matchId).eq('status', 'live');
    return true;
  } catch {
    return false; // best-effort — the undo itself already succeeded
  }
}

// POST /scoring/:matchId/event
export async function createEvent(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const matchId = String(req.params.matchId);
    const { event_type, period, clock_seconds, payload, idempotency_key, recorded_at } = req.body || {};
    if (!event_type) return res.status(400).json({ error: 'event_type is required' });
    // SC-408: an event nobody can read must not be accepted. Unknown types used
    // to persist with a 201 and then leak into the partnership view (which sums
    // payload.runs broadly) while the innings aggregator ignored them — two
    // numbers on one screen disagreeing, from the same ledger.
    if (!isKnownEventType(event_type)) {
      return res.status(400).json({
        error: `Unknown event_type "${String(event_type)}".`,
        code: 'UNKNOWN_EVENT_TYPE',
      });
    }

    const auth = await authorizeScorer(matchId, userId, deviceIdOf(req));
    if (!auth.ok) {
      // N-R7-S45: finished (on the phone that took over): an action it already has is still answered as recorded (N-R3-4).
      // N-R7-S105: so is one refused for the pad (another phone took over after a QR hand-off carried it) —
      // the courier already delivered it; only a NEW action from this phone is refused.
      const key = auth.status === 409 ? normalizeClientKey(idempotency_key) : null;
      if (key) {
        const { data: had } = await supabase.from('match_events').select('*').eq('match_id', matchId).eq('client_key', key).maybeSingle();
        if (had) return res.json({ event: had, replayed: true });
      }
      return res.status(auth.status).json({ error: auth.error, ...(auth.code ? { code: auth.code } : {}) });
    }
    const match = auth.match;

    // SC-335: an out-of-scope (deactivated) sport can't be scored at all — even a
    // crafted request against a leftover kabaddi/athletics seed match is rejected,
    // whatever the match status. Checked before the terminal guard so it's the
    // authoritative reason.
    if (await isSportInactive(match.sport_id)) {
      return res.status(400).json({ error: 'This sport is not available', code: 'SPORT_INACTIVE' });
    }

    // N-R3-4 (launch test plan, found on the phone): an action this server already has (its idempotency
    // key) is answered as already recorded, finished match or not — after a QR hand-off carried the
    // scorer's actions and the result, the scorer's own phone sent the same actions and was told the
    // match had ended elsewhere and they "weren't sent".
    const knownKey = normalizeClientKey(idempotency_key);
    // N-R7-S58: a voided match (even one voided while live) takes no more points, like a finished one.
    const ended = (isTerminalMatchStatus(match.status) && !(await correctionEditor(match as never, userId))) || !!(match as { voided_at?: string | null }).voided_at; // audit D3 v2
    if (knownKey && ended) {
      const { data: had } = await supabase.from('match_events').select('*').eq('match_id', matchId).eq('client_key', knownKey).maybeSingle();
      if (had) return res.json({ event: had, replayed: true });
    }
    // SC-42: a finished match is immutable — no more scoring events.
    if (ended) {
      // B06-F5: a code, so the scorer's outbox can tell "ended elsewhere" from
      // any other refusal and stop offering a retry that can never succeed.
      return res.status(409).json({ error: 'This match is finished and can no longer be scored', code: 'MATCH_FINISHED' });
    }

    // B06-F1: every check on the event itself lives in validateScoringEvent, so
    // the signed QR handoff (qrHandoff.controller) runs exactly the same ones.
    const refused = await validateScoringEvent(matchId, match, { event_type, period, clock_seconds, payload }, userId, { clientKey: knownKey });
    if (refused) {
      // N-R7-S142 (SCR-M-F05): a refusal judged against a match that has moved on is wrong for an
      // action the server ALREADY has — a QR hand-off carried the scorer's goal and the shoot-out
      // after it, then the scorer's phone re-sent the same goal and was told 'the shoot-out has
      // started', stopping its queue (its match end never went). Same key → answered as recorded.
      if (knownKey) {
        const { data: had } = await supabase.from('match_events').select('*').eq('match_id', matchId).eq('client_key', knownKey).maybeSingle();
        if (had) return res.json({ event: had, replayed: true });
      }
      return res.status(refused.status).json(refused.body);
    }
    const startsPlay = startsPlayEvent(event_type, payload); // V-3 · N-R7-S15: pre-play events don't start the match
    // E64 final F-a (D-24 hole a): the first play on a tournament fixture needs each side's line-up at the
    // tournament's fewest players (a tie: its order) — read only while the match is still scheduled.
    if (startsPlay && match.status === 'scheduled') {
      const short = await lineupToStartProblem(match as never);
      if (short) return res.status(409).json(short);
    }

    // Catch-all: any scored event means the match is in progress, so promote it
    // to `live`. The toss handler already does this for the normal flow; this
    // covers the "skip toss" path where scoring starts without a recorded toss.
    // Guard so we never downgrade a completed/cancelled match.
    // F-24: only once every check above has passed — a REFUSED event (a chess
    // result with a bad reason or the wrong player, a guest in a ranked match,
    // one player batting and bowling) used to start the match anyway.
    if (startsPlay) await promoteToLive(matchId, match);
    // N-R7-S134 (SP-BKB-C32): the match has just started — its players and followers hear it once.
    if (startsPlay && match.status === 'scheduled') inBackground(fanoutMatchStart(matchId, userId), 'fanoutMatchStart');

    // SC-113: atomic, race-safe insert. record_match_event serializes per-match
    // (advisory lock) and dedupes a rapid/concurrent IDENTICAL submit (double-tap
    // / retry) → exactly one event, so recomputeSummary can't inflate the score.
    // Falls back to the direct insert until migration 049 (the RPC) is applied,
    // so deploying this ahead of the migration is safe (pre-fix behaviour).
    const rec = await recordEventIdempotent({
      matchId,
      createdBy: userId,
      eventType: event_type,
      period: period ?? null,
      clockSeconds: clock_seconds ?? null,
      payload: payload || {},
      clientKey: idempotency_key,
      recordedAt: recorded_at, // N-R7-107
      matchCreatedAt: (match as { created_at?: string | null }).created_at ?? null,
    });
    const { event, error, wasNew } = rec;
    if (error || !event) return res.status(500).json({ error: sanitizeError(error) });

    // Recompute the canonical score_summary from the full event log for ALL
    // sports (cricket runs/balls/wickets, football/hockey goals, basketball
    // points, rally/carrom sets/boards). Replaces the old cricket-only
    // incremental update — non-cricket scores were never persisted before
    // (A5-002), and recomputing from events kills drift entirely.
    try {
      await recomputeSummary(matchId);
    } catch {
      // ignore best-effort update errors
    }

    // PRD 12.1: fan out push notifications for wickets and goals. We don't
    // await — the scorer shouldn't block on push delivery.
    try {
      // Every sport notifies followers on a scoring event. Cricket emits
      // `wicket`; every other ruleset (football/hockey goals, basketball
      // points, rally/tennis/carrom points) emits the generic `score` event
      // (`goal` kept as a legacy alias). Non-scoring events (ball, note, card,
      // period_change) don't notify. Read the freshly-recomputed summary so the
      // notified score reflects this event.
      const isScoreEvent =
        event_type === 'wicket' || event_type === 'score' || event_type === 'goal';
      // SC-133: skip the fan-out on a dedup-hit (retry) — a deduped event is not new.
      if (isScoreEvent && wasNew) {
        const { data: fresh } = await supabase
          .from('matches')
          .select('score_summary, team_a_id, team_b_id, team_a_name, team_b_name')
          .eq('id', matchId)
          .maybeSingle();
        const summary: any = fresh?.score_summary || {};
        const side = (payload?.team_side as string) || 'A';
        // E64 decisions D-30: a registered team's name (none is stored on its match) — read once per match, kept.
        const names = sideTexts(await matchSideLabelsCached((fresh ?? {}) as never)); // E64 final h: never "Team A"
        const teamName = (s: string) => (s === 'A' ? names.A : names.B);

        if (event_type === 'wicket') {
          // F-15: the app sends batsman_id / batsman_name. This read batter_name,
          // which nothing sends, so every wicket push said "Batter out". The
          // batter's runs come from the rollup the summary already carries.
          // F141 / E64 final 39 (L3 FB-S1): the batter OUT — the non-striker can be (run out, obstructing the field);
          // the push named the striker, who is still batting.
          const otherOut = typeof payload?.out_batsman_id === 'string' && !!payload.out_batsman_id;
          const outBat = outBatterOf(payload as never);
          const batId = (otherOut ? outBat.id : null) || (payload?.batsman_id as string) || (payload?.player_id as string) || '';
          const line = batId ? summary?.players?.[batId] : null;
          const playerName = otherOut
            ? (outBat.name || (line?.name as string) || 'Batter')
            : (payload?.batsman_name as string) || (payload?.batter_name as string) ||
              (payload?.player_name as string) || (line?.name as string) || 'Batter';
          const runs = otherOut
            ? (typeof line?.runs === 'number' ? line.runs : '')
            : payload?.batter_runs ?? payload?.runs_scored ?? (typeof line?.runs === 'number' ? line.runs : '');
          const inning: any = summary[side] || {};
          const scoreStr = `${inning.runs ?? 0}/${inning.wickets ?? 0}`;
          // Retired hurt is not a wicket — say what happened.
          const hurt = !isDismissal(payload?.wicket_type ?? payload?.type);
          // BUILD 3.4: retired at the match's limit — not hurt, not out.
          const atLimit = String(payload?.wicket_type ?? '').toLowerCase().replace(/[^a-z]/g, '') === 'retirednotout';
          const title = atLimit ? 'Retired' : hurt ? 'Retired hurt' : 'Wicket!';
          const verb = atLimit ? 'retired not out on' : hurt ? 'retired hurt on' : 'out for';
          const body =
            runs !== ''
              ? `${playerName} ${verb} ${runs} | ${teamName(side)} ${scoreStr}`
              : `${playerName} ${atLimit ? 'retired not out' : hurt ? 'retired hurt' : 'out'} | ${teamName(side)} ${scoreStr}`;
          inBackground(fanoutScoreUpdate(matchId, title, body, userId), 'fanoutScoreUpdate'); // audit #99
        } else {
          // V-5: sports scored in games/sets push when a game (tennis: a set)
          // ends, quoting it — not on every rally, and never "scores! 0-0".
          const slug = normSportSlug((await getSport(match.sport_id as string))?.slug);
          // F-15: an own goal is scored FOR the other side; team_side is the side
          // that conceded it. The push said the conceding team "scores!".
          const ownGoal = payload?.kind === 'own_goal';
          const forSide: 'A' | 'B' = ownGoal ? (side === 'B' ? 'A' : 'B') : side === 'B' ? 'B' : 'A';
          const push = scorePush({
            slug, summary, side: forSide, teamName: teamName(forSide), kind: payload?.kind as string | undefined,
            concedingName: ownGoal ? teamName(side) : undefined,
            prevSummary: (match.score_summary ?? null) as never, // before this event (F-04)
          });
          if (!push) return res.json({ event });
          const { title, body } = push;
          inBackground(fanoutScoreUpdate(matchId, title, body, userId), 'fanoutScoreUpdate'); // audit #99
        }
      }
    } catch {
      // ignore
    }

    // Basketball pushes once a quarter, not once a basket: the end of a quarter
    // is a period_change event. Q1–Q3 end here; the final is match_result.
    if (event_type === 'period_change' && wasNew) {
      try {
        const slug = normSportSlug((await getSport(match.sport_id as string))?.slug);
        if (slug === 'basketball') {
          const [{ count }, { data: fresh }] = await Promise.all([
            supabase.from('match_events').select('id', { count: 'exact', head: true })
              .eq('match_id', matchId).eq('event_type', 'period_change'),
            supabase.from('matches').select('score_summary, team_a_id, team_b_id, team_a_name, team_b_name').eq('id', matchId).maybeSingle(),
          ]);
          const names = sideTexts(await matchSideLabelsCached((fresh ?? {}) as never)); // E64 decisions D-30; final h
          const { title, body } = quarterPush({
            quarter: count ?? 1,
            regulation: rulesOf('basketball', match).periods ?? null, // BUILD 3.30
            summary: (fresh?.score_summary ?? {}) as never,
            teamAName: names.A,
            teamBName: names.B,
          });
          inBackground(fanoutScoreUpdate(matchId, title, body, userId), 'fanoutScoreUpdate'); // audit #99
        }
      } catch {
        // best-effort, like every push
      }
    }

    return res.json({ event });
  } catch (e) {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

// GET /scoring/:matchId/events
export async function listEvents(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const matchId = String(req.params.matchId);
    const { since, limit, offset } = req.query as Record<string, unknown>;
    // B06-F7: a bad limit or since went straight to PostgREST and came back a 500.
    const n = typeof limit === 'string' && /^\d+$/.test(limit) ? parseInt(limit, 10) : 0;
    const off = typeof offset === 'string' && /^\d+$/.test(offset) ? Math.min(parseInt(offset, 10), 10_000_000) : 0;
    if (since != null && (typeof since !== 'string' || Number.isNaN(Date.parse(since)))) {
      return res.status(400).json({ error: 'since must be a date' });
    }
    // Oct 2026 sweep: the app read one answer (500 events, no "more") and
    // replayed it as the whole match — a 50-over game has more. Pages now have
    // a stable order (created_at, then id: an offline batch shares one
    // timestamp), an offset, and has_more.
    // 25 Nov 2026 (found with item 15): 999, not 1000 — PostgREST sends at most 1000 rows, so a page of 1000
    // never got its one extra row: has_more said false and a match past 1000 events lost the rest (the pads
    // replayed 1000 of 1224).
    const size = n >= 1 ? Math.min(n, 999) : 500;
    // Audit D3: while an organiser corrects this match, everyone else reads its balls as they stood
    const was = await correctionEventsFor(matchId, userId);
    if (was) {
      const after = since ? was.filter((e) => Date.parse(String(e.created_at)) > Date.parse(String(since))) : was;
      const page = after.slice(off, off + size);
      return res.json({ events: page, has_more: after.length > off + size, next_offset: off + page.length });
    }
    let query = supabase
      .from('match_events')
      .select('*')
      .eq('match_id', matchId)
      .order('created_at', { ascending: true })
      .order('id', { ascending: true })
      .range(off, off + size); // one extra row says whether there is more
    if (since) query = query.gt('created_at', since);
    const { data, error } = await query;
    if (error && !isRangeError(error)) return res.status(500).json({ error: sanitizeError(error) });
    const rows = data || [];
    return res.json({ events: rows.slice(0, size), has_more: rows.length > size, next_offset: off + Math.min(rows.length, size) });
  } catch (e) {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

// Per-sport set/board config for rally + carrom replay (mirrors the frontend
// rulesets in src/scoring/rules/*). target = points to win a set/board;
// cap = hard ceiling that ends a set without a 2-lead (badminton 30); maxSets =
// best-of; finalTarget = different target for the deciding set (volleyball 15);
// winBy2 = needs a 2-point lead (false for carrom boards).
export const SET_CONFIG: Record<
  string,
  { target: number; cap?: number; maxSets: number; finalTarget?: number; winBy2: boolean }
> = Object.fromEntries(
  // BUILD 2.3: the standards live in the shared matchRules (the app's rally
  // engine reads the same file); this is only their standard-rules view.
  // Tennis is NOT here (T-1): it scores POINTS, through tennisCore.
  ['badminton', 'tabletennis', 'pickleball', 'volleyball', 'carrom'].map((sport) => [sport, setConfigOf(standardRules(sport))]),
);

/**
 * F-01 (confirmed live, session 1): for the best-of sports, how many sets/games/
 * boards win the match, and whether a canonical summary says someone has.
 * Null for sports that are not best-of (goals, points, runs, chess).
 */
export function bestOfState(
  slug: string,
  summary: Record<string, any> | null | undefined,
  match?: { format?: string | null; overs?: number | null; rules?: unknown } | string | null,
): { needed: number; decided: boolean; scored: boolean; leader: 'A' | 'B' | null } | null {
  // Decision B / BUILD 2.3: the match's own length — its rules (matchRules,
  // shared with the app), or for an older caller just its format.
  if (bestOfFor(slug, null) === null) return null;
  const m = typeof match === 'string' || match == null ? { format: match ?? null } : match;
  const needed = winsToWin(rulesOf(slug, m));
  const a = Number(summary?.A?.score ?? 0);
  const b = Number(summary?.B?.score ?? 0);
  // BUILD 3.66: a timed tennis match after the buzzer goes to the leader — on
  // sets, then games in the set in play, then points in the game in play.
  // Stage 11 · PB9: a timed rally match that ended level at the buzzer is decided — a draw.
  if (summary?.timed_level === true) return { needed, decided: true, scored: true, leader: null };
  if (summary?.buzzer === true) {
    const cmp = (x: unknown, y: unknown) => Number(x ?? 0) - Number(y ?? 0);
    const d = cmp(a, b) || cmp(summary?.A?.games, summary?.B?.games) || cmp(summary?.A?.points, summary?.B?.points);
    return { needed, decided: d !== 0, scored: true, leader: d > 0 ? 'A' : d < 0 ? 'B' : null };
  }
  // Stage 9 · T3: a team tie says itself whether it's decided (its win rule; a draw has no leader).
  if (summary?.tie && typeof summary.tie === 'object') {
    const t = summary.tie as { decided?: 'A' | 'B' | 'draw' | null; rubbersA?: number; rubbersB?: number };
    const spec = tieSpecOf(slug, rulesOf(slug, m));
    const need = spec ? (spec.win === 'first' ? tieNeed(spec) : spec.rubbers.length) : needed;
    return { needed: need, decided: t.decided != null, scored: true, leader: t.decided === 'A' || t.decided === 'B' ? t.decided : null };
  }
  const scored = a + b > 0
    || (summary?.A?.sets?.length ?? 0) > 0 || (summary?.B?.sets?.length ?? 0) > 0
    || Number(summary?.A?.points ?? 0) + Number(summary?.B?.points ?? 0) > 0
    || Number(summary?.A?.games ?? 0) + Number(summary?.B?.games ?? 0) > 0;
  // Stage 10 · TT5: every game played — decided once all are played.
  const r = rulesOf(slug, m) as MatchRules;
  if (r.allGames) return { needed: r.bestOf ?? needed, decided: gamesWinner(a, b, r.bestOf ?? 3, true) != null, scored, leader: a > b ? 'A' : b > a ? 'B' : null };
  return { needed, decided: Math.max(a, b) >= needed, scored, leader: a > b ? 'A' : b > a ? 'B' : null };
}

function setWon(
  a: number, b: number, target: number, cap: number | undefined, winBy2: boolean,
): 'A' | 'B' | null {
  if (cap != null) {
    if (a >= cap) return 'A';
    if (b >= cap) return 'B';
  }
  if (a >= target && (!winBy2 || a - b >= 2)) return 'A';
  if (b >= target && (!winBy2 || b - a >= 2)) return 'B';
  return null;
}

/** F-PB-4 / QUEUE 4b (AD-56): the rally tie sports whose rubber retired inside a game keeps that game's points in its units. */
export const RALLY_TIE_SPORTS: ReadonlySet<string> = new Set(['badminton', 'tabletennis', 'pickleball']);

/**
 * Replay rally/carrom score events into sets.
 *
 * U-29: once a side has won ceil(maxSets/2) sets the match is decided and
 * nothing after it counts. The loop used to open a new set after the decider
 * like after any other, so a finished best-of-3 carried an empty 4th set, and
 * any stray point after the decider was scored into it.
 */
export function rollupSets(
  cfg: { target: number; cap?: number; maxSets: number; finalTarget?: number; finalCap?: number; winBy2: boolean; allGames?: boolean },
  events: { event_type: string; payload: any }[],
  sideOf: (p: any) => 'A' | 'B',
  /** Stage 11 · PB9: a timed match — what a level score at the buzzer does. */
  timed: { level: 'next_point' | 'draw' } | null = null,
): { setsA: number; setsB: number; setScoresA: number[]; setScoresB: number[]; curA: number; curB: number; decided: 'A' | 'B' | null; buzzer?: boolean; level?: boolean } {
  const need = Math.ceil(cfg.maxSets / 2);
  let curA = 0, curB = 0, setsA = 0, setsB = 0, period = 1;
  let decided: 'A' | 'B' | null = null;
  let buzzer = false; let level = false;
  const setScoresA: number[] = [], setScoresB: number[] = [];
  // Stage 11 · PB9: at the buzzer (or the first point after a level buzzer) the
  // side ahead — on games, then on points in the game in play — wins; the game
  // in play is recorded, and counts for its leader when games were level.
  const leader = (): 'A' | 'B' | null => (setsA !== setsB ? (setsA > setsB ? 'A' : 'B') : curA !== curB ? (curA > curB ? 'A' : 'B') : null);
  const endAtTime = (w: 'A' | 'B' | null) => {
    if (curA + curB > 0) {
      const wasLevel = setsA === setsB;
      setScoresA.push(curA); setScoresB.push(curB);
      if (wasLevel && w === 'A') setsA += 1; else if (wasLevel && w === 'B') setsB += 1;
      curA = 0; curB = 0;
    }
    if (w) decided = w; else level = true;
  };
  for (const e of events) {
    if (decided || level) break;
    const p: any = e.payload || {};
    if (timed && e.event_type === 'note' && p.kind === 'buzzer') {
      if (buzzer) continue;
      buzzer = true;
      const l = leader();
      if (l) endAtTime(l); else if (timed.level === 'draw') endAtTime(null);
      continue;
    }
    const target = cfg.finalTarget && period === cfg.maxSets ? cfg.finalTarget : cfg.target;
    // Stage 11 · PB6: a technical foul takes a point off the offender; a
    // forfeited game goes to the other side at its target to 0 (11-0).
    if (e.event_type === 'note' && p.kind === 'point_off') {
      if (sideOf(p) === 'A') curA = Math.max(0, curA - 1); else curB = Math.max(0, curB - 1);
      if (buzzer) { const l = leader(); if (l) endAtTime(l); } // N-R7-S51: after time, the side now ahead wins
      continue;
    }
    if (e.event_type === 'note' && p.kind === 'game_forfeit') {
      if (sideOf(p) === 'A') { curA = 0; curB = target; } else { curB = 0; curA = target; }
    } else {
      if (e.event_type !== 'score') continue;
      // Rally points are 1; carrom pieces/queen carry value (1 or 3).
      const v = Number(p.value ?? 1);
      if (sideOf(p) === 'A') curA += v; else curB += v;
    }
    const w = setWon(curA, curB, target, cfg.finalCap != null && cfg.finalTarget && period === cfg.maxSets ? cfg.finalCap : cfg.cap, cfg.winBy2); // VB-11 B: the deciding set's own cap
    if (w) {
      setScoresA.push(curA); setScoresB.push(curB);
      if (w === 'A') setsA += 1; else setsB += 1;
      curA = 0; curB = 0; period += 1;
      void need;
      decided = gamesWinner(setsA, setsB, cfg.maxSets, cfg.allGames); // Stage 10 · TT5: or every game played
    }
    if (buzzer && !decided) { const l = leader(); if (l) endAtTime(l); } // Stage 11 · PB9: the next point after a level buzzer
  }
  return { setsA, setsB, setScoresA, setScoresB, curA, curB, decided, ...(buzzer ? { buzzer: true } : {}), ...(level ? { level: true } : {}) };
}

/**
 * Stage 9 · T3 · a team tie, any tie sport (tennis, badminton, table tennis,
 * pickleball): the shared tieCore splits the events into the organiser's
 * rubbers, each read by the sport's own engine — tennis's tennisCore, side-out
 * pickleball's pickleballCore, the rally sports' set rollup. A rubber's A/B is
 * the sets (tennis) or games (rally) it was won by, as before; its units are its
 * games (tennis) or points (rally). The score is rubbers won — or, in a tie won
 * on games, the games / points.
 */
export function rollupTieSpec(
  slug: string, rules: MatchRules, spec: TieSpec,
  events: { event_type: string; payload: any }[], sideOf: (p: any) => 'A' | 'B',
): { scoreA: number; scoreB: number; setsA: number[]; setsB: number[]; gamesA: number; gamesB: number; curA: number; curB: number; rubber: number; results: Array<{ A: number; B: number; winner: 'A' | 'B' | 'draw'; retired?: 'A' | 'B'; key: string; label: string; unitsA: number; unitsB: number; pens?: { A: number; B: number } }>; tie: { win: string; rubbersA: number; rubbersB: number; unitsA: number; unitsB: number; decided: 'A' | 'B' | 'draw' | null; decider?: boolean }; finished: RubberResult[]; ends: number[]; setTiebreaks?: Array<{ A: number; B: number } | null> } {
  let lastTbs: Array<{ A: number; B: number } | null> = []; const tbsByKey = new Map<string, Array<{ A: number; B: number } | null>>();
  const own = !!rules.tie;
  const single = { ...rules, tie: null, rubbers: null } as MatchRules;
  // Stage 11 · PB3: a match with its own rules (the DreamBreaker) plays those over the tie's.
  const rulesFor = (r: TieRubber) => (own ? { ...single, ...((r.rules ?? {}) as Partial<MatchRules>), players: r.players === 2 ? DOUBLES_PLAYERS : null, tie: null, rubbers: null } : single) as MatchRules;
  type Read = { winner: 'A' | 'B' | 'draw' | null; sets: { A: number[]; B: number[] }; games: { A: number; B: number }; points: { A: number; B: number } };
  const seriesPens = new Map<string, { A: number; B: number }>(); // Stage 15 follow-up: each series game's shoot-out
  const read = (evs: { event_type: string; payload: any }[], r: TieRubber): Read => {
    const rr = rulesFor(r);
    // Stage 15 · BB6: a game of a series in a timed team sport — its score; it ends on END GAME (or a basketball target).
    if (slug === 'football' || slug === 'hockey' || slug === 'basketball') {
      let a = 0; let b = 0; let ended = false;
      for (const e of evs) {
        const p: any = e.payload || {};
        if (e.event_type === 'score') {
          const v = slug === 'basketball' ? Number(p.value ?? 0) : p.kind === 'goal' || p.kind === 'own_goal' ? 1 : 0;
          const to = p.kind === 'own_goal' ? (sideOf(p) === 'A' ? 'B' : 'A') : sideOf(p);
          if (to === 'A') a += v; else b += v;
        } else if (e.event_type === 'note' && p.kind === 'game_end') ended = true;
      }
      const target = slug === 'basketball' ? rr.targetScore ?? null : null;
      const done = ended || (target != null && (a >= target || b >= target));
      // Stage 15 follow-up: a level football / hockey game decided on penalties — kept apart from its goals.
      const so = done && a === b && slug !== 'basketball' ? gameShootout(evs) : null;
      if (so) seriesPens.set(r.key, { A: so.A, B: so.B }); else seriesPens.delete(r.key);
      return { winner: done ? (so ? so.winner : a === b ? 'draw' : a > b ? 'A' : 'B') : null, sets: { A: [a], B: [b] }, games: { A: 0, B: 0 }, points: { A: a, B: b } };
    }
    // Stage 12 · CH5: a board of a team chess match — its result, by its colours, worth the board's points.
    if (slug === 'chess') {
      let w: 'white' | 'black' | 'draw' | undefined;
      for (const e of evs) if (e.event_type === 'result') w = e.payload?.winner;
      if (!w) return { winner: null, sets: { A: [], B: [] }, games: { A: 0, B: 0 }, points: { A: 0, B: 0 } };
      const white = boardWhite(spec, Math.max(0, spec.rubbers.indexOf(r)));
      const bp = boardPointsFor(spec, w);
      const a = white === 'A' ? bp.white : bp.black; const b = white === 'A' ? bp.black : bp.white;
      const winner: 'A' | 'B' | 'draw' = w === 'draw' ? 'draw' : w === 'white' ? white : (white === 'A' ? 'B' : 'A');
      return { winner, sets: { A: [a], B: [b] }, games: { A: 0, B: 0 }, points: { A: 0, B: 0 } };
    }
    // Stage 12 · CH5: a carrom match in a team event — the shared carromCore, as a single match.
    if (slug === 'carrom') {
      if (rr.carromMode === 'points') {
        const pc = pointCarromReplay(evs.filter((e) => e.event_type === 'score' && e.payload?.kind === 'coin').map((e) => ({ side: sideOf(e.payload || {}), coin: e.payload.coin })).filter((x) => x.coin === 'white' || x.coin === 'black' || x.coin === 'queen'),
          { gamesToWin: winsToWin(rr), queenValue: rr.queenValue ?? 50 });
        const done = pc.gamesWon.A >= winsToWin(rr) ? 'A' : pc.gamesWon.B >= winsToWin(rr) ? 'B' : null;
        return { winner: done, sets: { A: pc.games.map((g) => g.A), B: pc.games.map((g) => g.B) }, games: pc.gamesWon, points: pc.points };
      }
      // Stage 13 · CR5: a timed game's time call too (a typed one ends that way).
      const c = carromReplay(evs.filter((e) => (e.event_type === 'score' && e.payload?.kind === 'board') || (!!rr.gameMinutes && e.event_type === 'note' && e.payload?.kind === 'buzzer'))
        .map((e) => (e.event_type === 'note' ? { buzzer: true as const } : { winner: sideOf(e.payload || {}), piecesLeft: carromPieces(e.payload.pieces_left), queen: e.payload.queen === true })), carromOptsOf(rr));
      return { winner: c.winner ?? null, sets: { A: c.games.map((g) => g.A), B: c.games.map((g) => g.B) }, games: c.gamesWon, points: c.points };
    }
    if (slug === 'tennis') {
      const tr = tennisReplayEvents(evs.map((e) => ({ event_type: e.event_type, payload: { ...(e.payload || {}), team_side: sideOf(e.payload || {}) } })), tennisOptsOf(rr));
      const t = tr.score;
      lastTbs = t.sets.map((x) => x.tiebreak ?? null); // N-R7-84: each set's tiebreak points
      return { winner: t.winner, sets: { A: t.sets.map((x) => x.A), B: t.sets.map((x) => x.B) }, games: t.games, points: t.points };
    }
    const cfg = setConfigOf(rr);
    // Stage 11 · PB9: a timed match inside a tie can end level ('draw').
    if (slug === 'pickleball' && rr.scoring === 'sideout') {
      const sx = sideOutReplay(evs.filter((e) => rr.timeLimitMinutes || !(e.event_type === 'note' && e.payload?.kind === 'buzzer')), { target: cfg.target, winBy2: cfg.winBy2, maxGames: cfg.maxSets, doubles: rr.players === DOUBLES_PLAYERS, ...(cfg.allGames ? { allGames: true } : {}), ...(rr.timeLimitMinutes ? { timedLevel: rr.timedLevel ?? 'next_point' } : {}) });
      return { winner: sx.level ? 'draw' : sx.winner, sets: { A: sx.games.map((g) => g.A), B: sx.games.map((g) => g.B) }, games: sx.won, points: sx.cur };
    }
    const x = rollupSets(cfg, evs, sideOf, rr.timeLimitMinutes ? { level: rr.timedLevel === 'draw' ? 'draw' : 'next_point' } : null);
    return { winner: x.level ? 'draw' : x.decided, sets: { A: x.setScoresA, B: x.setScoresB }, games: { A: x.setsA, B: x.setsB }, points: { A: x.curA, B: x.curB } };
  };
  const split = splitTie(events, spec, (evs, r) => {
    const x = read(evs, r);
    // F-TN-1 (tennis Phase 2, 5 Dec 2026): a tennis rubber that ended inside a set (retired, time called) keeps that
    // set's games, as a match does (N-R7-S11) — they were played. A rubber won in full has none in play (0–0).
    const left = slug === 'tennis' ? x.games : { A: 0, B: 0 };
    // F-PB-4 (pickleball Phase 2, 5 Dec 2026): a pickleball rubber that ended inside a game (retired) keeps that game's points
    // in its units, as a match does (they were played) — in play is 0–0 once a rubber is won in full. Not games won.
    // QUEUE 4b (AD-56, Dipak 6 Dec 2026): every rally tie sport — badminton and table tennis too.
    const inGame = RALLY_TIE_SPORTS.has(slug) ? x.points : { A: 0, B: 0 };
    const units = { A: unitsOf(x.sets.A) + left.A + inGame.A, B: unitsOf(x.sets.B) + left.B + inGame.B };
    const gamesWon = { A: unitsFor(slug, x.sets.A, x.sets.B) + left.A, B: unitsFor(slug, x.sets.B, x.sets.A) + left.B }; // F165: games won beside the points
    // N-R7-S108: a player who retires hands the rubber in play to the other side; the tie goes on.
    const ret = evs.find((e) => e.event_type === 'note' && e.payload?.kind === 'retire');
    if (ret) {
      const rs = sideOf(ret.payload);
      if (slug === 'pickleball') {
        // AD-58 (pickleball audit R1-1, 6 Dec 2026): USA Pickleball 2026 Rule 23.A.4 — the game in play is recorded with the
        // retiring side's score and a winning score for the other side, games not played target–0; units and games follow.
        const c = setConfigOf(rulesFor(r));
        const g = pbRetirementGames(x.sets, x.points, rs, { target: c.target, winBy2: c.winBy2, maxGames: c.maxSets, ...(c.allGames ? { allGames: true } : {}) });
        return { winner: rs === 'A' ? 'B' : 'A', retired: rs, sets: g, units: { A: unitsOf(g.A), B: unitsOf(g.B) }, games: { A: unitsFor(slug, g.A, g.B), B: unitsFor(slug, g.B, g.A) } };
      }
      return { winner: rs === 'A' ? 'B' : 'A', retired: rs, sets: x.sets, units, games: gamesWon };
    }
    if (slug === 'tennis') tbsByKey.set(r.key, lastTbs); // the last read of a rubber is the one that ended it
    return { winner: x.winner, sets: x.sets, units, games: gamesWon };
  });
  const o = split.outcome;
  const cur = o.finished ? null : read(split.currentEvents, spec.rubbers[split.current] ?? spec.rubbers[0]!);
  const curTbs = lastTbs;
  const won = (a: number[], b: number[]) => a.filter((v, i) => v > (b[i] ?? 0)).length;
  return {
    // F165: a tie won on games scores the games won (a rally sport's units are its points).
    scoreA: spec.win === 'games' ? (o.gamesA ?? o.unitsA) : o.rubbersA, scoreB: spec.win === 'games' ? (o.gamesB ?? o.unitsB) : o.rubbersB,
    setsA: [...split.results.flatMap((r) => r.sets.A), ...(cur ? cur.sets.A : [])], setsB: [...split.results.flatMap((r) => r.sets.B), ...(cur ? cur.sets.B : [])],
    gamesA: cur?.games.A ?? 0, gamesB: cur?.games.B ?? 0, curA: cur?.points.A ?? 0, curB: cur?.points.B ?? 0,
    rubber: o.finished ? split.results.length : split.results.length + 1,
    results: split.results.map((r) => ({ A: won(r.sets.A, r.sets.B), B: won(r.sets.B, r.sets.A), winner: r.winner, ...(r.retired ? { retired: r.retired } : {}), key: r.key, label: spec.rubbers.find((x) => x.key === r.key)?.label ?? r.key, unitsA: r.units.A, unitsB: r.units.B, ...(seriesPens.has(r.key) ? { pens: seriesPens.get(r.key)! } : {}) })),
    tie: { win: spec.win, rubbersA: o.rubbersA, rubbersB: o.rubbersB, unitsA: o.unitsA, unitsB: o.unitsB, decided: o.decided, ...(o.decider ? { decider: true } : {}), // Stage 11 · PB3: won in the deciding match
      // Stage 12 follow-up: boards on their own clocks — how many are finished.
      ...(split.boards ? { boards: { done: split.results.length, of: spec.rubbers.length } } : {}) },
    // 2.14: each finished match as the engine read it, and the event that ended it (the timeline's trump lines).
    finished: split.results, ends: split.ends,
    // N-R7-84: a tennis tie's tiebreak points, one per set in setsA/setsB order — the final line read 6–7, not 6–7(4).
    ...(slug === 'tennis' ? { setTiebreaks: [...split.results.flatMap((r) => tbsByKey.get(r.key) ?? r.sets.A.map(() => null)), ...(cur ? curTbs : [])] } : {}),
  };
}

/**
 * BUILD 3.49 · a badminton team tie: rubbers of `cfg.maxSets` games each, the
 * tie to whoever wins floor(rubbers/2)+1 of them (no dead rubbers). The app's
 * tie ruleset (scoring/rules/_tie) splits the same events the same way.
 * `setScores` are every game played, in order, across the rubbers.
 */
export function rollupTie(
  cfg: { target: number; cap?: number; maxSets: number; finalTarget?: number; finalCap?: number; winBy2: boolean; allGames?: boolean },
  rubbers: number,
  events: { event_type: string; payload: any }[],
  sideOf: (p: any) => 'A' | 'B',
): { rubbersA: number; rubbersB: number; results: Array<{ A: number; B: number; winner: 'A' | 'B' }>; rubber: number; gamesA: number; gamesB: number; setScoresA: number[]; setScoresB: number[]; curA: number; curB: number; decided: 'A' | 'B' | null } {
  const needGames = Math.ceil(cfg.maxSets / 2);
  const needRubbers = Math.floor(rubbers / 2) + 1;
  let curA = 0, curB = 0, gamesA = 0, gamesB = 0, period = 1, rubbersA = 0, rubbersB = 0;
  let decided: 'A' | 'B' | null = null;
  const setScoresA: number[] = [], setScoresB: number[] = [];
  const results: Array<{ A: number; B: number; winner: 'A' | 'B' }> = [];
  for (const e of events) {
    if (decided) break;
    if (e.event_type !== 'score') continue;
    const p: any = e.payload || {};
    if (sideOf(p) === 'A') curA += 1; else curB += 1;
    const target = cfg.finalTarget && period === cfg.maxSets ? cfg.finalTarget : cfg.target;
    const w = setWon(curA, curB, target, cfg.finalCap != null && cfg.finalTarget && period === cfg.maxSets ? cfg.finalCap : cfg.cap, cfg.winBy2); // VB-11 B: the deciding set's own cap
    if (!w) continue;
    setScoresA.push(curA); setScoresB.push(curB);
    if (w === 'A') gamesA += 1; else gamesB += 1;
    curA = 0; curB = 0; period += 1;
    void needGames;
    const rw = gamesWinner(gamesA, gamesB, cfg.maxSets, cfg.allGames); // Stage 10 · TT5
    if (!rw) continue;
    results.push({ A: gamesA, B: gamesB, winner: rw });
    if (rw === 'A') rubbersA += 1; else rubbersB += 1;
    gamesA = 0; gamesB = 0; period = 1;
    if (rubbersA >= needRubbers) decided = 'A';
    else if (rubbersB >= needRubbers) decided = 'B';
  }
  return { rubbersA, rubbersB, results, rubber: decided ? results.length : results.length + 1, gamesA, gamesB, setScoresA, setScoresB, curA, curB, decided };
}

// Per-player cricket rollup (A5-003/004). Player identity rides in the event
// payload (`batsman_id` / `bowler_id`, or `player_id` as a batting fallback) —
// there are no dedicated columns on match_events. The batting `team_side` in
// the payload is the batter's team; the bowler is always on the opposite side,
// so a given user resolves to the same `side` whether batting or bowling.
//
// Returns a map keyed by user_id. Events without attribution simply don't
// contribute here (the per-side totals in recomputeSummary still count them),
// so casual/unattributed matches yield an empty map and behave as before.
export interface CricketPlayerLine {
  side: 'A' | 'B';
  name?: string; // SC-14/guest: display name captured from the event payload
  runs: number; balls: number; fours: number; sixes: number;
  out: boolean; dismissal?: string;
  /**
   * F-36 · who ELSE was in the dismissal, so a scorecard can read "c Sharma b
   * Khan" rather than the bare kind. Carried on the line because the rollup is
   * the only thing the app reads — it never sees the raw events.
   */
  dismissal_fielder?: string; dismissal_bowler?: string;
  bowl_balls: number; bowl_runs: number; bowl_wickets: number;
  /** F-15: overs of six legal balls with nothing charged to this bowler (maidens were always 0). */
  bowl_maidens: number;
  /**
   * Fielding credit. These have existed as columns on innings_stats since the
   * table was created and were written as a literal 0 for every player of every
   * match, because the app sent no fielder and there was nothing to count.
   */
  catches: number; runouts: number; stumpings: number;
}

export function aggregateCricketPlayers(
  events: { event_type: string; payload: any }[],
): Record<string, CricketPlayerLine> {
  const players: Record<string, CricketPlayerLine> = {};
  const ensure = (id: string, side: 'A' | 'B', name?: string): CricketPlayerLine => {
    if (!players[id]) {
      players[id] = {
        side, runs: 0, balls: 0, fours: 0, sixes: 0, out: false,
        bowl_balls: 0, bowl_runs: 0, bowl_wickets: 0, bowl_maidens: 0,
        catches: 0, runouts: 0, stumpings: 0,
      };
    }
    // First non-empty name wins — lets the scorecard/MVP resolve a real name
    // straight from the rollup (fixes SC-52) and names guest players too.
    if (name && !players[id]!.name) players[id]!.name = name;
    return players[id]!;
  };
  // F-15 · maidens. The over in progress per batting side: its legal balls, its
  // bowler (undefined until the first delivery; a change mid-over spoils it),
  // and the runs charged to the bowler (bat runs, wides, no-balls — not byes or
  // leg-byes). Needs the events in order, which both callers that persist it
  // (recompute and writeCricketInningsStats) read by created_at.
  const overs: Record<'A' | 'B', { legal: number; bowler?: string | null; charged: number; clean: boolean }> = {
    A: { legal: 0, charged: 0, clean: true },
    B: { legal: 0, charged: 0, clean: true },
  };
  const delivery = (side: 'A' | 'B', bowlId: string | undefined, legal: boolean, charged: number) => {
    const o = overs[side];
    if (o.bowler === undefined) o.bowler = bowlId ?? null;
    if ((bowlId ?? null) !== o.bowler) o.clean = false;
    o.charged += charged;
    if (!legal) return;
    o.legal += 1;
    if (o.legal < 6) return;
    if (o.clean && o.bowler && o.charged === 0 && players[o.bowler]) players[o.bowler]!.bowl_maidens += 1;
    overs[side] = { legal: 0, charged: 0, clean: true };
  };
  // A retired-hurt batter who bats again is back in: the "retired hurt" note
  // goes (they end not out, or out by whatever gets them later).
  const resumed = (id: string | undefined) => {
    const b = id ? players[id] : undefined;
    if (b && !b.out && (b.dismissal === 'retired_hurt' || b.dismissal === 'retired_not_out')) delete b.dismissal;
  };
  for (const e of events) {
    const p: any = e.payload || {};
    const batSide: 'A' | 'B' = p.team_side === 'B' ? 'B' : 'A';
    const bowlSide: 'A' | 'B' = batSide === 'A' ? 'B' : 'A';
    const batId: string | undefined = p.batsman_id || p.player_id;
    const bowlId: string | undefined = p.bowler_id;
    const batName: string | undefined = p.batsman_name || p.player_name;
    const bowlName: string | undefined = p.bowler_name;
    if (bowlId && (e.event_type === 'ball' || e.event_type === 'extra' || e.event_type === 'wicket')) ensure(bowlId, bowlSide, bowlName);
    if (e.event_type === 'ball') delivery(batSide, bowlId, isBallOfOver('ball', p), Number(p.runs ?? 0));
    else if (e.event_type === 'extra') {
      const legalExtra = isBallOfOver('extra', p);
      delivery(batSide, bowlId, legalExtra, p.type === 'B' || p.type === 'Lb' ? 0 : Number(p.runs ?? 0));
    } else if (e.event_type === 'wicket' && isBallOfOver('wicket', p)) delivery(batSide, bowlId, true, wicketRuns(p)); // audit #48
    // F141: the batter a wicket puts out (the non-striker can be run out).
    const outBat = e.event_type === 'wicket' ? outBatterOf(p) : null;
    const outId: string | undefined = outBat?.id ?? batId;
    const outName: string | undefined = outBat?.name ?? batName;
    if (e.event_type === 'ball' || e.event_type === 'extra') resumed(batId);
    else if (e.event_type === 'wicket' && isDismissal(p.wicket_type || p.type)) { resumed(batId); if (outId !== batId) resumed(outId); }
    if (e.event_type === 'ball') {
      const runs = Number(p.runs ?? 0);
      if (batId) {
        const b = ensure(batId, batSide, batName);
        if (!p.is_extra) b.balls += 1;
        b.runs += runs;
        if (runs === 4 && p.boundary !== false) b.fours += 1; // audit #136: four runs RUN is not a four
        if (runs === 6) b.sixes += 1;
      }
      if (bowlId) {
        const w = ensure(bowlId, bowlSide, bowlName);
        if (!p.is_extra) w.bowl_balls += 1;
        w.bowl_runs += runs;
      }
    } else if (e.event_type === 'extra') {
      const runs = Number(p.runs ?? 0);
      const legal = isBallOfOver('extra', p); // byes/leg-byes are legal balls
      const bye = p.type === 'B' || p.type === 'Lb';
      if (batId && bye) ensure(batId, batSide, batName).balls += 1; // ball faced, runs are extras (not the batter's)
      // Decision 2026-09-26 (MATCH_CREATE_TEST_5): runs on a no-ball are off the
      // bat. Stored runs include the 1-run penalty, so NB + N gives the striker N
      // and a ball faced; the bowler is still charged all of it (below), and it is
      // still no ball of the over. The app's utils/cricketCredit is the same rule.
      if (batId && p.type === 'Nb') {
        const b = ensure(batId, batSide, batName);
        const offBat = Math.max(0, runs - extraPenaltyOf(p)); // BUILD 3.6: the event's own penalty
        b.balls += 1;
        b.runs += offBat;
        if (offBat === 4) b.fours += 1;
        if (offBat === 6) b.sixes += 1;
      }
      if (bowlId) {
        const w = ensure(bowlId, bowlSide, bowlName);
        if (legal) w.bowl_balls += 1;
        if (!bye) w.bowl_runs += runs; // wides/no-balls ARE charged to the bowler; byes/leg-byes are not
      }
    } else if (e.event_type === 'wicket') {
      // Normalised once, and used by all three of the rules below. Until F-36
      // the app sent nothing at all, so this was the empty string for EVERY
      // wicket ever recorded — which is not 'runout', so the bowler was credited
      // with every run-out in the match. The rule was right; it was never fed.
      const wt = String(p.wicket_type || p.type || '').toLowerCase().replace(/[^a-z]/g, '');
      const fielderId: string | undefined = p.fielder_id;
      const fielderName: string | undefined = p.fielder_name;
      // Audit #48: a run-out's completed runs are the batter's, and the bowler is charged them.
      const ro = wicketRuns(p);
      if (ro && bowlId) ensure(bowlId, bowlSide, bowlName).bowl_runs += ro;
      if (batId) {
        // The batter who faced: the ball and any runs completed. F141: the one OUT may be the other.
        const faced = ensure(batId, batSide, batName);
        if (!p.is_extra) faced.balls += 1;
        faced.runs += ro;
      }
      if (outId) {
        const b = ensure(outId, batSide, outName);
        if (!isDismissal(wt)) {
          // Retired hurt: off the field, NOT out — "retired hurt" on the
          // scorecard until they bat again (see resumed() above).
          b.out = false;
          b.dismissal = wt === 'retirednotout' ? 'retired_not_out' : 'retired_hurt'; // BUILD 3.4
          delete b.dismissal_fielder;
          delete b.dismissal_bowler;
        } else {
          b.out = true;
          b.dismissal = p.wicket_type || p.type || 'out';
          if (fielderName) b.dismissal_fielder = fielderName;
          if (bowlName && wt !== 'retiredout' && (bowlerCredited(wt) || wt === 'runout')) b.dismissal_bowler = bowlName; // E64 NEW-2: not for the rare outs (run-out unchanged)
        }
      }
      if (bowlId) {
        const w = ensure(bowlId, bowlSide, bowlName);
        if (!p.is_extra) w.bowl_balls += 1;
        // Run-outs, retirements and (E64 NEW-2, the Laws) obstructing / handled / hit twice / timed out / other
        // aren't credited to the bowler — still a team wicket and the batter's out.
        if (bowlerCredited(wt)) w.bowl_wickets += 1;
      }
      // The fielder is on the BOWLING side — crediting them to the batting side
      // would put a catch in the batting card, which is how a fielding stat gets
      // quietly attributed to the wrong team.
      if (fielderId) {
        const f = ensure(fielderId, bowlSide, fielderName);
        if (wt === 'caught') f.catches += 1;
        else if (wt === 'runout') f.runouts += 1;
        else if (wt === 'stumped') f.stumpings += 1;
      }
    }
  }
  return players;
}

// ─── Non-cricket per-player rollups (SC-14) ─────────────────────────────────
// Same contract as aggregateCricketPlayers: keyed by user_id, driven by the
// `player_id` the scorer credits per event (the SportScoringScreen "Credit
// player" picker). Events without player_id don't contribute — casual/skipped
// attribution yields an empty map, exactly like cricket.
export interface GoalPlayerLine {
  side: 'A' | 'B'; name?: string; goals: number; assists: number;
  /** 2026-09-26: cards credited to this player (the pad asks who got it; optional). */
  yellow_cards?: number; red_cards?: number; green_cards?: number;
  /**
   * Stage 16 · HK2: goals by how, once there's one — hockey's penalty corner /
   * stroke, football's penalty / free kick — and the spot kicks missed.
   */
  pc_goals?: number; stroke_goals?: number; pen_goals?: number; fk_goals?: number; pens_missed?: number; strokes_missed?: number;
}
export interface PointPlayerLine {
  side: 'A' | 'B'; name?: string; points: number; assists: number; /** BUILD 3.35: only once they've fouled. */ fouls?: number;
  /** Stage 14 · VB8: rebounds / steals / blocks, once they have one. */ rebounds?: number; steals?: number; blocks?: number;
  /**
   * Stage 15 · BB8 · the box score, once there's one: offensive / defensive
   * rebounds (both in `rebounds` too), turnovers, and shots made / attempted —
   * field goals (2s and 3s; 3x3's 1s and 2s), threes (5x5), free throws (5x5).
   */
  oreb?: number; dreb?: number; turnovers?: number; fgm?: number; fga?: number; tpm?: number; tpa?: number; ftm?: number; fta?: number;
}
/** Stage 14 · VB8: `how_<key>` — the points a player won each way (attack, block, ace…), when the scorer said. */
export interface RallyPlayerLine { side: 'A' | 'B'; name?: string; points: number; [how: `how_${string}`]: number | undefined }
export type PlayerLine = CricketPlayerLine | GoalPlayerLine | PointPlayerLine | RallyPlayerLine;

const sideOfPayload = (p: any): 'A' | 'B' => (p?.team_side === 'B' ? 'B' : 'A');

// ─── Guest players (manual entry for casual matches) ────────────────────────
// Casual/free-text matches have no roster. The scorer can type player names;
// the app mints a stable `guest:<uuid>` id per player and stamps it (with
// `player_name`) on each event, so guests ride the SAME player_id-keyed
// attribution rails as registered users. Guest ids must NEVER be treated as a
// real user_id — they carry no users row, and must be excluded from any
// users/FK lookup (MVP mvp_user_id, innings_stats, ELO/leaderboard).
export const GUEST_PREFIX = 'guest:';
export const isGuestId = (id: string | null | undefined): boolean =>
  typeof id === 'string' && id.startsWith(GUEST_PREFIX);

// Scorer-typed player name is untrusted input — trim, strip control chars,
// collapse whitespace, and cap length so it can't bloat the payload or break
// display. Returns undefined for empty/whitespace-only names.
export function sanitizePlayerName(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  // eslint-disable-next-line no-control-regex
  // N-R7-26 (Step 2): a control character is a gap, not nothing — a pasted "Ravi\tKumar" read "RaviKumar".
  const clean = raw.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40);
  return clean.length ? clean : undefined;
}

// Capture the display name a payload carries for a given player-id key, so the
// aggregates can store it once (first non-empty wins).
const nameFromPayload = (p: any): string | undefined =>
  sanitizePlayerName(p?.player_name);

// Goal sports (football, hockey): goals + assists per scorer.
export function aggregateGoalPlayers(events: { event_type: string; payload: any }[]): Record<string, GoalPlayerLine> {
  const players: Record<string, GoalPlayerLine> = {};
  for (const e of events) {
    const p = e.payload ?? {};
    const id: string | undefined = p.player_id;
    if (!id) continue;
    const isGoal = e.event_type === 'score' && p.kind === 'goal';
    const isAssist = e.event_type === 'assist';
    const card = e.event_type === 'card' && (p.kind === 'yellow' || p.kind === 'red' || p.kind === 'green') ? (p.kind as 'yellow' | 'red' | 'green') : null;
    // Stage 16 · HK2: a missed penalty (football) or penalty stroke (hockey), credited to who took it.
    const missed = e.event_type === 'note' && (p.kind === 'pen_missed' || (p.kind === 'pen_stroke' && p.scored === false)) ? (p.kind === 'pen_missed' ? 'pens_missed' : 'strokes_missed') : null;
    if (!isGoal && !isAssist && !card && !missed) continue;
    const line = (players[id] ??= { side: sideOfPayload(p), goals: 0, assists: 0 });
    if (!line.name) { const nm = nameFromPayload(p); if (nm) line.name = nm; }
    if (missed) { line[missed] = (line[missed] ?? 0) + 1; continue; }
    if (isGoal) {
      line.goals += 1;
      const how = p.how === 'pc' ? 'pc_goals' : p.how === 'stroke' ? 'stroke_goals' : p.how === 'penalty' || p.penalty === true ? 'pen_goals' : p.how === 'free_kick' ? 'fk_goals' : null;
      if (how) line[how] = (line[how] ?? 0) + 1;
    }
    if (isAssist) line.assists += 1;
    if (card) line[`${card}_cards`] = (line[`${card}_cards`] ?? 0) + 1;
  }
  return players;
}

// Point sports (basketball): points (payload.value) + assists per scorer.
export function aggregatePointPlayers(events: { event_type: string; payload: any }[], threeByThree = false): Record<string, PointPlayerLine> {
  const players: Record<string, PointPlayerLine> = {};
  for (const e of events) {
    const p = e.payload ?? {};
    const id: string | undefined = p.player_id;
    if (!id) continue;
    if (e.event_type === 'score' || e.event_type === 'basket') {
      const line = (players[id] ??= { side: sideOfPayload(p), points: 0, assists: 0 });
      if (!line.name) { const nm = nameFromPayload(p); if (nm) line.name = nm; }
      line.points += Number(p.value ?? 0);
      // Stage 15 · BB8: a made shot, by its kind ('1pt' a free throw in 5x5; in 3x3 a 1 is a field goal — `threeByThree`).
      const v = Number(p.value ?? 0);
      // Stage 15 follow-up: 3x3's free-throw button sends kind 'ft'; older 3x3 matches' '1pt' stay field goals.
      if (e.event_type === 'score' && /^([123]pt|ft)$/.test(String(p.kind ?? ''))) {
        const ft = p.kind === 'ft' || (v === 1 && !threeByThree);
        if (ft) { line.ftm = (line.ftm ?? 0) + 1; line.fta = (line.fta ?? 0) + 1; }
        else { line.fgm = (line.fgm ?? 0) + 1; line.fga = (line.fga ?? 0) + 1; if (v === 3) { line.tpm = (line.tpm ?? 0) + 1; line.tpa = (line.tpa ?? 0) + 1; } }
      }
    } else if (e.event_type === 'assist') {
      const line = (players[id] ??= { side: sideOfPayload(p), points: 0, assists: 0 });
      if (!line.name) { const nm = nameFromPayload(p); if (nm) line.name = nm; }
      line.assists += 1;
    } else if (e.event_type === 'foul') {
      // BUILD 3.35: a player's fouls, on the scorecard (and the career stat already counts them).
      const line = (players[id] ??= { side: sideOfPayload(p), points: 0, assists: 0 });
      if (!line.name) { const nm = nameFromPayload(p); if (nm) line.name = nm; }
      line.fouls = (line.fouls ?? 0) + 1;
    } else if (e.event_type === 'note' && p.kind === 'stat') {
      // Stage 14 · VB8: basketball's rebounds, steals and blocks. Stage 15 · BB8: the box score.
      const line = (players[id] ??= { side: sideOfPayload(p), points: 0, assists: 0 });
      if (!line.name) { const nm = nameFromPayload(p); if (nm) line.name = nm; }
      const inc = (k: 'rebounds' | 'steals' | 'blocks' | 'oreb' | 'dreb' | 'turnovers' | 'fga' | 'tpa' | 'fta') => { line[k] = (line[k] ?? 0) + 1; };
      if (p.stat === 'rebound') inc('rebounds');
      else if (p.stat === 'oreb' || p.stat === 'dreb') { inc(p.stat); inc('rebounds'); }
      else if (p.stat === 'steal') inc('steals');
      else if (p.stat === 'block') inc('blocks');
      else if (p.stat === 'turnover') inc('turnovers');
      else if (p.stat === 'miss') { if (p.shot === 'ft') inc('fta'); else { inc('fga'); if (p.shot === '3' && !threeByThree) inc('tpa'); } }
    }
  }
  return players;
}

// Rally/set + board + generic score sports (badminton, tennis, tabletennis,
// pickleball, volleyball, carrom, kabaddi, athletics): points/rallies won.
// Carrom's queen carries value 3, so summing payload.value (default 1) is right.
export function aggregateRallyPlayers(events: { event_type: string; payload: any }[]): Record<string, RallyPlayerLine> {
  const players: Record<string, RallyPlayerLine> = {};
  for (const e of events) {
    const p = e.payload ?? {};
    const id: string | undefined = p.player_id;
    if (!id) continue;
    if (e.event_type !== 'score' && e.event_type !== 'point') continue;
    const line = (players[id] ??= { side: sideOfPayload(p), points: 0 });
    if (!line.name) { const nm = nameFromPayload(p); if (nm) line.name = nm; }
    // F167: a side-out rally (pickleball) is credited to the player who won it, but scores no point.
    line.points += p.side_out === true ? 0 : Number(p.value ?? 1);
    // Stage 14 · VB8: how it was won (attack, block, ace…), counted per player.
    if (typeof p.how === 'string' && /^[a-z_]{1,20}$/.test(p.how)) line[`how_${p.how}`] = (line[`how_${p.how}`] ?? 0) + 1;
    else if (p.super_serve === true || (p.kind === 'ace' && e.event_type === 'score')) line.how_ace = (line.how_ace ?? 0) + 1;
  }
  return players;
}

// Dispatcher: route a match's events to the right per-family rollup. Cricket
// goes through the EXISTING, verified aggregateCricketPlayers unchanged (its
// output is byte-identical). Chess has no scoring events → empty map (MVP is
// decided by winner side). `slug` must be the normalised form.
export function aggregatePlayers(slug: string, events: { event_type: string; payload: any }[], rules?: { pointSet?: string | null } | null): Record<string, PlayerLine> {
  // Cricket gap 9: a super over's balls don't count in anyone's figures.
  if (slug === 'cricket') return aggregateCricketPlayers(mainEvents(events));
  if (slug === 'football' || slug === 'hockey') return aggregateGoalPlayers(events);
  if (slug === 'basketball') return aggregatePointPlayers(events, rules?.pointSet === '12'); // Stage 15 · BB8: 3x3's 1s are field goals
  return aggregateRallyPlayers(events);
}

// Recompute a match's score_summary from the authoritative event log, for ALL
// sports, into the canonical shape:
//   { A: { score, …sport detail }, B: { … }, …preserved keys (result/winner_side) }
// `score` is the single cross-sport comparator (cricket: runs; football/hockey:
// goals; basketball: points; rally/carrom: sets/boards won). Recomputing from
// events (rather than incremental updates) means the stored summary can never
// drift out of sync with the events. Used after every scored event, after an
// undo, and at completion. Replaces the old cricket-only recompute.
/**
 * `persist: false` builds the summary without writing it — for completion,
 * whose result patch writes this same summary (plus the result) one step later.
 */
export async function recomputeSummary(
  matchId: string,
  opts: { persist?: boolean; emptyMeansZero?: boolean | (() => Promise<boolean>); force?: boolean; strict?: boolean } = {}, // PB-135: or asked only when the log is empty
): Promise<Record<string, any> | null> {
  // The match and its events are independent reads — fetched together, and the
  // sport comes from the process cache: this runs on EVERY scoring event and at
  // completion, and each sequential round-trip costs ~300 ms from Render.
  // Audit #38: every event, read 1000 at a time — a plain read stopped at 1000
  // and the score froze there.
  const [{ data: match, error: matchErr }, eventRows] = await Promise.all([
    supabase.from('matches').select('sport_id, score_summary, format, overs, rules, status, tournament_id').eq('id', matchId).maybeSingle(), // + status, tournament_id: audit D3 v2
    matchEventsAll<{ event_type: string; payload: any; clock_seconds: number | null; period: number | null }>(matchId, 'event_type, payload, clock_seconds, period')
      .catch(() => null), // a failed read must not rebuild the score from nothing
  ]);
  // Board audit round 2 (class sweep): a gate that reads the score (completion: best-of decided, level, super over;
  // abandon: decided) asks strict — a failed read is said, never a null score its checks read as "nothing to check".
  if (opts.strict && (matchErr || (match && !eventRows))) throw new ReadFailed('the score', matchErr ?? undefined);
  if (!match || !eventRows) return null;
  // Audit D3 v2: a finished match being corrected keeps its stored score for everyone until the corrected result is in
  // (the finish rebuilds it once the row is live again); worked out, not written
  if (!opts.force && (match as { status?: string }).status === 'completed' && (match as { tournament_id?: string | null }).tournament_id && (await isBeingCorrected(matchId, true))) opts = { ...opts, persist: false };
  const sportRow = await getSport(match.sport_id as string);
  // Normalise the slug so hyphenated/underscored slugs (e.g. 'table-tennis')
  // match the single-token keys in SET_CONFIG / the family checks below.
  // Previously 'table-tennis' fell through to the generic point tally instead
  // of set scoring — the same class of gap as SC-15 (tennis).
  const slug = normSportSlug(sportRow?.slug);

  const existing = (match.score_summary as Record<string, any>) || {};
  // Never wipe a pre-existing summary (e.g. seeded/legacy data) when there are
  // no scoring events to recompute from — except after an undo or delete took
  // the last one away (B06-F2): then the empty log IS the score, and keeping the
  // old summary left Home's live card on "Game 1 1-0" with nothing scored.
  const events = eventRows ?? [];
  if (events.length === 0 && !(typeof opts.emptyMeansZero === 'function' ? await opts.emptyMeansZero() : opts.emptyMeansZero)) return existing;

  const A: Record<string, any> = { score: 0 };
  const B: Record<string, any> = { score: 0 };
  let tennisState: TennisScore | null = null;
  let tieTiebreaks: Array<{ A: number; B: number } | null> | null = null; // N-R7-84: a tennis tie's
  let carromBoardsPlayed: number | null = null; // A5: boards played in the carrom game in play
  let carromSlams: { A: number; B: number } | null = null; // Stage 13 · CR6: White / Black slams each side
  let carromSlamKinds: { A: { white: number; black: number }; B: { white: number; black: number } } | null = null; // CR-9 B
  let carromQueens: { A: number; B: number } | null = null; // CR-9 B: queens covered each side (a board-scored carrom match: always)
  let tieRubbers: { rubber: number; results: Array<{ A: number; B: number; winner: 'A' | 'B' | 'draw' }> } | null = null; // BUILD 3.49 · Stage 11 · PB9: a level timed match
  let tieSummary: (ReturnType<typeof rollupTieSpec>['tie'] & { series?: boolean }) | null = null; // Stage 9 · T3 (N-FMT-5: a series says so)
  let sideOutServe: { side: 'A' | 'B'; number: 1 | 2 } | null = null; // BUILD 3.58
  let tennisBuzzer = false; // BUILD 3.66
  let rallyBuzzer = false; let rallyLevel = false; let rallyTimedWinner: 'A' | 'B' | null = null; // Stage 11 · PB9
  const sides: Record<'A' | 'B', Record<string, any>> = { A, B };
  const sideOf = (p: any): 'A' | 'B' => ((p?.team_side as 'A' | 'B') === 'B' ? 'B' : 'A');
  let chessResult: string | null = null; // SC-47
  let chessWinner: 'A' | 'B' | 'tie' | null = null;
  // The winning player the scorer credited on the last decisive result event
  // (guest-capable). Populates score_summary.players so casual/guest chess has
  // an MVP candidate — chess has no scoring events, so the generic rollup is
  // empty. A draw clears these (no winner → no MVP).
  let chessWinnerId: string | null = null;
  let chessWinnerName: string | null = null;
  // SC-191 follow-up (chess move/clock tracking, no fabricated data): fold the
  // real `move` events (each carries the mover's remaining clock in
  // clock_seconds + move number in period) into dual clocks + a move count, and
  // the result event's `reason` (checkmate/resignation/timeout/draw_*).
  let chessReason: string | null = null;
  let chessMoveCount = 0;
  let chessLastPly = 0;
  let chessClockWhite: number | null = null; // seconds remaining after White's last move
  const chessBonus = { A: 0, B: 0 }; // N-R7-S177: arbiter time added since each side's last stored clock
  let chessClockBlack: number | null = null;

  let cricketFirstBat: 'A' | 'B' | null = null;
  // Stage 15 follow-up: a cricket series — the summary's innings are the game in play (the last, once decided).
  const crSpec = slug === 'cricket' ? tieSpecOf('cricket', rulesOf('cricket', match)) : null;
  const crSeries = crSpec?.series ? cricketSeries(events, crSpec.rubbers.length) : null;
  const crEvents = crSeries ? cricketGameEvents(events, crSeries.current) : events;
  if (slug === 'cricket') {
    for (const s of ['A', 'B'] as const) Object.assign(sides[s], { runs: 0, balls: 0, wickets: 0 });
    // A6: a side is all out one short of its line-up (shared cricketRules); a
    // side with no line-up at 10, as before.
    const { data: lineup } = await pagedRead(() => supabase.from('match_participants').select('team_side').eq('match_id', matchId));
    const allOut = allOutBySide(lineupFromPlay(lineup, mainEvents(crEvents)), rulesOf('cricket', match).players, rulesOf('cricket', match).lastManStands); // BUILD 3.2 · N-R7-S145: batters added mid-match count
    // Cricket gap 9: the match's innings are its own events; super overs are kept apart.
    for (const e of mainEvents(crEvents)) {
      const p: any = e.payload || {};
      const inn = sides[sideOf(p)];
      // F-15: who batted first, from play — the side on the first delivery. The
      // result reads it when no toss was recorded, to tell a chase from a defence.
      if (cricketFirstBat === null && (e.event_type === 'ball' || e.event_type === 'extra' || e.event_type === 'wicket')) {
        cricketFirstBat = sideOf(p);
      }
      if (e.event_type === 'ball') { inn.runs += Number(p.runs ?? 0) + penaltyRunsOf(p); if (!p.is_extra) inn.balls += 1; } // BUILD 3.14: a roof penalty
      else if (e.event_type === 'extra') {
        inn.runs += Number(p.runs ?? 0);
        // Byes / leg-byes ARE legal deliveries (the over progresses); wides /
        // no-balls are not. Count the ball accordingly (A5-010/A5-012).
        if (isBallOfOver('extra', p)) inn.balls += 1;
      }
      // Retired hurt is not a wicket (cricketRules.isDismissal): the batter
      // leaves and may return; the side is not a wicket down.
      else if (e.event_type === 'wicket') { inn.runs += wicketRuns(p); if (isDismissal(p.wicket_type ?? p.type)) inn.wickets = Math.min(allOut[sideOf(p)], inn.wickets + 1); if (!p.is_extra) inn.balls += 1; } // audit #48: a run-out's completed runs
      // A batting side can end its innings early by declaring (before all-out /
      // overs). This is a marker only — it doesn't change runs/balls/wickets or
      // the winner (still total-vs-total); it just lets the scorecard show
      // "150/3 dec". The innings-flip itself is driven on the FE.
      else if (e.event_type === 'declaration') { inn.declared = true; }
      inn.score = inn.runs;
    }
    // BUILD 1.3: record a side bowled out at ITS all-out count (line-up − 1,
    // capped at 10), so NRR can charge it the full quota. Standings read this
    // instead of assuming 10 wickets — a 6-a-side side is all out at 5.
    for (const s of ['A', 'B'] as const) {
      // Audit #71: say it either way, with the count, so NRR never guesses 10.
      Object.assign(sides[s], { all_out: (sides[s] as { wickets?: number }).wickets! >= allOut[s], all_out_at: allOut[s] });
    }
  } else if ((slug === 'football' || slug === 'hockey' || slug === 'basketball') && tieSpecOf(slug, rulesOf(slug, match))?.series) {
    // Stage 15 · BB6: a best-of-N series — each game read by its score; a game ends on END GAME (or a basketball target).
    const rules = rulesOf(slug, match);
    const t = rollupTieSpec(slug, rules, tieSpecOf(slug, rules)!, events, sideOf);
    A.score = t.scoreA; B.score = t.scoreB;
    A.sets = t.setsA; B.sets = t.setsB;
    A.points = t.curA; B.points = t.curB;
    tieRubbers = { rubber: t.rubber, results: t.results };
    tieSummary = { ...t.tie, series: true }; // N-FMT-5: the table reads a series' goals game by game
  } else if (slug === 'football' || slug === 'hockey') {
    for (const e of events) {
      const p: any = e.payload || {};
      if (e.event_type !== 'score') continue;
      // A normal goal credits the scoring side; an own goal credits the
      // OPPONENT of the side that put it in their own net (payload.team_side is
      // the side that conceded it — resolved here, never stored, so it can't
      // drift). Own goals are (correctly) not credited to any player's tally in
      // aggregateGoalPlayers, which counts only kind === 'goal'.
      if (p.kind === 'goal') sides[sideOf(p)].score += 1;
      else if (p.kind === 'own_goal') sides[sideOf(p) === 'A' ? 'B' : 'A'].score += 1;
    }
    A.goals = A.score; B.goals = B.score;
  } else if (slug === 'basketball') {
    for (const e of events) {
      const p: any = e.payload || {};
      if (e.event_type === 'score') sides[sideOf(p)].score += Number(p.value ?? 0);
    }
    A.points = A.score; B.points = B.score;
  } else if ((slug === 'tennis' || SET_CONFIG[slug] || slug === 'chess' || slug === 'carrom') && tieSpecOf(slug, rulesOf(slug, match))) { // Stage 12 · CH5: team chess and carrom ties too
    // Stage 9 · T3: a team tie (any tie sport; badminton / table tennis's standard orders too).
    const rules = rulesOf(slug, match);
    // Stage 11 follow-up: the teams' trump picks count a match double for the side that picked it.
    const tSpec = tieSpecOf(slug, rules)!;
    const t = rollupTieSpec(slug, rules, { ...tSpec, trumps: tSpec.trump ? await trumpsFor(matchId) : null }, events, sideOf);
    A.score = t.scoreA; B.score = t.scoreB;
    A.sets = t.setsA; B.sets = t.setsB;
    A.games = t.gamesA; B.games = t.gamesB; // in the rubber in play
    A.points = t.curA; B.points = t.curB;
    tieRubbers = { rubber: t.rubber, results: t.results };
    tieSummary = t.tie;
    if (t.setTiebreaks) tieTiebreaks = t.setTiebreaks; // N-R7-84
  } else if (slug === 'tennis') {
    // T-1/T-2 · per-POINT events through the shared rule (utils/tennisCore, the
    // same file the app scores with): points → games → sets, with a real 6-6
    // tiebreak. The server used to count every point as a GAME.
    // Decision B: "1 set" or "best of 3" — the match's preset.
    // BUILD 3.66: a timed match's 'buzzer' note ends it on the leader (tennisReplayEvents).
    const tr = tennisReplayEvents(
      events.map((e) => ({ event_type: e.event_type, payload: { ...(e.payload || {}), team_side: sideOf(e.payload || {}) } })),
      tennisOptsOf(rulesOf('tennis', match)), // BUILD 2.3 / 3.59+: the match's rules
    );
    tennisState = tr.score;
    if (tr.buzzer) tennisBuzzer = true;
    A.score = tennisState.setsWon.A; B.score = tennisState.setsWon.B;       // sets won
    A.sets = tennisState.sets.map((x) => x.A); B.sets = tennisState.sets.map((x) => x.B); // games per set
    A.games = tennisState.games.A; B.games = tennisState.games.B;           // current set
    A.points = tennisState.points.A; B.points = tennisState.points.B;       // current game / tiebreak
  } else if (slug === 'carrom' && rulesOf('carrom', match).carromMode === 'points') {
    // BUILD 3.77: point carrom — every piece scores for whoever pocketed it.
    const r = rulesOf('carrom', match);
    const pc = pointCarromReplay(
      events
        .filter((e) => e.event_type === 'score' && (e.payload as any)?.kind === 'coin')
        .map((e) => ({ side: sideOf(e.payload || {}), coin: (e.payload as any).coin }))
        .filter((x) => x.coin === 'white' || x.coin === 'black' || x.coin === 'queen'),
      { gamesToWin: winsToWin(r), queenValue: r.queenValue ?? 50 },
    );
    A.score = pc.gamesWon.A; B.score = pc.gamesWon.B;
    A.sets = pc.games.map((g) => g.A); B.sets = pc.games.map((g) => g.B);
    A.points = pc.points.A; B.points = pc.points.B;
  } else if (slug === 'carrom' && events.some((e) => e.event_type === 'score' && (e.payload as any)?.kind === 'board')) {
    // A5 · real carrom rules through the shared carromCore (the file the app
    // scores with): boards → games to 25 → best of 1 or 3 games. A carrom match
    // scored before this (+1 piece events, no board events) keeps the old rollup
    // below, so its record reads as it always did.
    const timed = !!rulesOf('carrom', match).gameMinutes; // BUILD 3.76: time called ends a timed game
    const c = carromReplay(
      events
        .filter((e) => (e.event_type === 'score' && (e.payload as any)?.kind === 'board') || (timed && e.event_type === 'note' && (e.payload as any)?.kind === 'buzzer'))
        .map((e) => {
          const p: any = e.payload || {};
          if (e.event_type === 'note') return { buzzer: true as const };
          return { winner: sideOf(p), piecesLeft: carromPieces(p.pieces_left), queen: p.queen === true };
        }),
      carromOptsOf(rulesOf('carrom', match)), // BUILD 2.3 / 3.72+: target, queen, …
    );
    A.score = c.gamesWon.A; B.score = c.gamesWon.B;                        // games won
    A.sets = c.games.map((g) => g.A); B.sets = c.games.map((g) => g.B);    // each game's final score
    A.points = c.points.A; B.points = c.points.B;                          // the game in play
    carromBoardsPlayed = c.boards;
    // Stage 13 · CR6: slams, counted for the match's stats (a board won break-to-finish / in the first turn).
    // CR-9 B: and by kind, and the queens covered — one count (utils/carromCounts), for the leaderboards.
    const counts = carromBoardCounts(events as Array<{ event_type: string; payload?: unknown }>);
    if (counts.slams.A + counts.slams.B > 0) { carromSlams = counts.slams; carromSlamKinds = counts.slamKinds; }
    carromQueens = counts.queens;
  } else if (SET_CONFIG[slug]) {
    // Decision B: best-of from the match's preset (the deciding set is still the
    // last possible one, so a best-of-3 volleyball match plays its 3rd to 15).
    // BUILD 2.3: every number from the match's rules (the standards for a match
    // stored before rules were data).
    const rules = rulesOf(slug, match);
    const cfg = setConfigOf(rules);
    if (slug === 'pickleball' && rules.scoring === 'sideout') {
      // BUILD 3.58: side-out scoring — only the server scores, so the serve is
      // replayed (the shared pickleballCore, as the app scores it).
      const s = sideOutReplay(events.filter((e) => rules.timeLimitMinutes || !(e.event_type === 'note' && (e.payload as any)?.kind === 'buzzer')), { target: cfg.target, winBy2: cfg.winBy2, maxGames: cfg.maxSets, doubles: rules.players === DOUBLES_PLAYERS, ...(cfg.allGames ? { allGames: true } : {}), ...(rules.timeLimitMinutes ? { timedLevel: rules.timedLevel ?? 'next_point' } : {}) });
      A.score = s.won.A; B.score = s.won.B;
      A.sets = s.games.map((g) => g.A); B.sets = s.games.map((g) => g.B);
      A.points = s.cur.A; B.points = s.cur.B;
      sideOutServe = { side: s.server, number: s.serverNum };
      if (s.buzzer) rallyBuzzer = true; // Stage 11 · PB9
      if (s.level) rallyLevel = true;
      if (s.winner && s.buzzer) rallyTimedWinner = s.winner;
    } else if (rules.rubbers) { // BUILD 3.54: table tennis ties too
      // BUILD 3.49: a team tie — the score is rubbers won; sets are every game.
      const t = rollupTie(cfg, rules.rubbers, events, sideOf);
      A.score = t.rubbersA; B.score = t.rubbersB;
      A.sets = t.setScoresA; B.sets = t.setScoresB;
      A.games = t.gamesA; B.games = t.gamesB; // games in the rubber in play
      A.points = t.curA; B.points = t.curB;
      tieRubbers = { rubber: t.rubber, results: t.results };
    } else {
      const r = rollupSets(cfg, events, sideOf, rules.timeLimitMinutes ? { level: rules.timedLevel === 'draw' ? 'draw' : 'next_point' } : null); // Stage 11 · PB9
      A.score = r.setsA; B.score = r.setsB;
      A.sets = r.setScoresA; B.sets = r.setScoresB;
      A.points = r.curA; B.points = r.curB; // current in-progress set/board
      if (r.buzzer) rallyBuzzer = true; // Stage 11 · PB9
      if (r.level) rallyLevel = true;
      if (r.decided && r.buzzer) rallyTimedWinner = r.decided;
    }
  } else if (slug === 'chess') {
    // SC-47: chess records a single `result` event ({winner: white|black|draw}).
    // Reflect it as A/B scores (1-0 / 0-1 / ½-½) plus a result string + winner
    // side, so the summary is correct for BOTH registered-team and free-text
    // games (previously the result event was ignored → always "Match Draw").
    // The last result event wins.
    for (const e of events) {
      if (e.event_type === 'move') {
        // Real move data (never fabricated): each `move` event is one ply and
        // carries the mover's remaining clock. side 'A'=White, 'B'=Black.
        chessMoveCount += 1;
        const per = (e as any).period;
        chessLastPly = typeof per === 'number' ? per : chessMoveCount;
        const mv: any = e.payload || {};
        const side: 'A' | 'B' = mv.side === 'B' ? 'B' : 'A';
        const clk = (e as any).clock_seconds;
        if (typeof clk === 'number') {
          if (side === 'A') chessClockWhite = clk;
          else chessClockBlack = clk;
          chessBonus[side] = 0; // N-R7-S177: the clock this move left already has any time the arbiter added
        }
        continue;
      }
      // N-R7-S177 (RW-G6-240@B8): the arbiter adds time — to the side named (add_time), or to the opponent of the
      // side that made an illegal move or a wrong draw claim (as the app's chess ruleset counts it).
      if (e.event_type === 'note' && ['add_time', 'illegal_move', 'wrong_claim'].includes((e.payload as any)?.kind)) {
        const np: any = e.payload;
        const named: 'A' | 'B' = np.side === 'B' ? 'B' : 'A';
        const to: 'A' | 'B' = np.kind === 'add_time' ? named : named === 'A' ? 'B' : 'A';
        chessBonus[to] += Number(np.seconds ?? 0) || 0;
        continue;
      }
      // N-R7-690 (SP-CHS-026): a result's Undo restarts the clock where the result stopped the side to move.
      if (e.event_type === 'note' && (e.payload as any)?.kind === 'clock_resume' && (e.payload as any)?.after === 'result') {
        const clk = (e as any).clock_seconds;
        if (typeof clk === 'number' && clk >= 0) { if (chessMoveCount % 2 === 0) chessClockWhite = clk; else chessClockBlack = clk; chessBonus[chessMoveCount % 2 === 0 ? 'A' : 'B'] = 0; } // N-R7-S177
        continue;
      }
      if (e.event_type !== 'result') continue;
      const pr = (e.payload || {}) as any;
      const w = pr.winner;
      if (w === 'white') { A.score = 1; B.score = 0; chessResult = 'White wins'; chessWinner = 'A'; }
      else if (w === 'black') { A.score = 0; B.score = 1; chessResult = 'Black wins'; chessWinner = 'B'; }
      else if (w === 'draw') { A.score = 0.5; B.score = 0.5; chessResult = 'Draw'; chessWinner = 'tie'; }
      else continue;
      // Result reason (checkmate/resignation/timeout/draw_agreement/stalemate/
      // repetition) — user-entered on the decisive result, no engine needed.
      chessReason = typeof pr.reason === 'string' ? pr.reason : null;
      // N-R7-138 (OBS-A2-1): the result carries the clock of the side to move when it was recorded:
      // that clock stops there (a resignation mid-turn), not back at its last move.
      const atResult = (e as any).clock_seconds;
      if (typeof atResult === 'number' && atResult >= 0) { if (chessMoveCount % 2 === 0) chessClockWhite = atResult; else chessClockBlack = atResult; chessBonus[chessMoveCount % 2 === 0 ? 'A' : 'B'] = 0; } // N-R7-S177
      // Capture the winner the scorer credited on THIS result event (the last
      // decisive result wins, matching the score above). A draw carries no
      // winning player. player_id may be a guest:<id> — that's fine, it rides
      // the same rail and is resolved name-only downstream.
      chessWinnerId = w === 'draw' ? null : (pr.player_id ?? null);
      chessWinnerName = w === 'draw' ? null : (sanitizePlayerName(pr.player_name) ?? null);
    }
  } else {
    // Generic fallback: count scoring events per side so SOMETHING persists for
    // sports without bespoke logic (no worse than today, where nothing did).
    for (const e of events) {
      const p: any = e.payload || {};
      if (['score', 'point', 'basket', 'goal'].includes(e.event_type)) {
        sides[sideOf(p)].score += Number(p.value ?? 1);
      }
    }
  }

  const summary: Record<string, any> = { ...existing, A, B };
  if (slug === 'cricket') summary.first_batting_side = cricketFirstBat;
  // Cricket gap 9: the super overs played ball by ball, each side's runs / balls / wickets.
  if (slug === 'cricket') {
    const sos = superOversOf(crEvents, cricketFirstBat ?? 'A');
    if (sos.length) summary.super_overs = sos;
    else delete summary.super_overs;
    // Stage 15 follow-up: the series — games won, each game's result, the game in play.
    if (crSeries && crSpec) {
      const { data: lineup2 } = await pagedRead(() => supabase.from('match_participants').select('team_side').eq('match_id', matchId));
      const out2 = allOutBySide(lineupFromPlay(lineup2, mainEvents(events)), rulesOf('cricket', match).players, rulesOf('cricket', match).lastManStands);
      summary.tie = { win: 'first', rubbersA: crSeries.wonA, rubbersB: crSeries.wonB, unitsA: crSeries.wonA, unitsB: crSeries.wonB, decided: crSeries.decided, settled: crSeries.settled, series: true }; // N-INV1-R2-1: settled
      summary.rubbers = crSeries.ends.map((x) => {
        const g = mainEvents(cricketGameEvents(events, x.game));
        const a = sideTotals(g, 'A', out2.A); const b = sideTotals(g, 'B', out2.B);
        return { key: `G${x.game}`, label: `Game ${x.game}`, winner: x.winner ?? 'draw', A: x.winner === 'A' ? 1 : 0, B: x.winner === 'B' ? 1 : 0, runsA: a.runs, wicketsA: a.wickets, runsB: b.runs, wicketsB: b.wickets,
          // Stage 15 follow-up: each game's balls and all out, for the table's net run rate over the whole series.
          ballsA: a.balls, ballsB: b.balls, allOutA: a.wickets >= out2.A, allOutB: b.wickets >= out2.B,
          // N-R3A-2: how a level game was decided — a super over typed in, or the last one played.
          ...superOverOfGame(x.superOver, cricketGameEvents(events, x.game), (x.game > 1 ? crSeries.ends[x.game - 2]?.nextFirst : null) ?? cricketFirstBat ?? 'A') };
      });
      summary.rubber = crSeries.current;
      // Who bats first in the game in play (game 2 on: the scorer's choice at the last game's end; game 1: the toss).
      const sf = crSeries.current > 1 ? crSeries.ends[crSeries.current - 2]?.nextFirst ?? null : null;
      if (sf) { summary.series_first = sf; if (!cricketFirstBat) summary.first_batting_side = sf; } else delete summary.series_first;
    } else if (slug === 'cricket') { delete summary.tie; delete summary.rubbers; delete summary.rubber; delete summary.series_first; }
  }
  if (slug === 'chess' && !tieSummary) { // Stage 12 · CH5: a team match's summary is its tie's
    // N-R7-S177: the arbiter's time added since a side's last stored clock (a side yet to move: its start time).
    const chessInitial = (() => { const mm = /(\d+)\s*\+/.exec(String((match as any).format ?? '')); return mm ? parseInt(mm[1]!, 10) * 60 : null; })();
    // Item 39 (25 Nov 2026): a clock nobody used has no time to show — no clock start, no move with a clock
    // (a result only, or a game on a physical clock): not its full time, the arbiter's added time or 0:00.
    const clockUsed = !chessPhysicalClock(rulesOf('chess', match as never)) && events.some((e: any) => (e.event_type === 'move' && typeof e.clock_seconds === 'number')
      || (e.event_type === 'note' && (e.payload as any)?.kind === 'kickoff'));
    if (!clockUsed) { chessClockWhite = null; chessClockBlack = null; chessBonus.A = 0; chessBonus.B = 0; }
    const withBonus = (clk: number | null, add: number) => (add > 0 ? (clk ?? chessInitial) === null ? clk : (clk ?? (chessInitial as number)) + add : clk);
    chessClockWhite = withBonus(chessClockWhite, chessBonus.A);
    chessClockBlack = withBonus(chessClockBlack, chessBonus.B);
    // N-R7-132 (SP-CHS-S01): lost on time — the loser's clock ran out (0:00), not its last stored time.
    if (clockUsed && chessReason === 'timeout' && chessWinner === 'A') chessClockBlack = 0;
    if (clockUsed && chessReason === 'timeout' && chessWinner === 'B') chessClockWhite = 0;
    summary.result = chessResult ?? 'No result yet';
    summary.winner_side = chessWinner;
    // Real move/clock rollup (no eval, no SAN — those need an engine / heavy
    // entry and stay deferred). time_control is the match's format string.
    summary.chess = {
      time_control: (match as any).format ?? null,
      move_count: chessMoveCount,
      last_ply: chessLastPly,
      clock_white: chessClockWhite,
      clock_black: chessClockBlack,
      result: chessResult ?? 'No result yet',
      reason: chessReason,
    };
  }
  if (slug === 'tennis') {
    // Tier 1 serve stats (aces + double faults) from real per-point events.
    // ACE → point to server + ace credited to server; D-FAULT → point to
    // returner + double_fault credited to the serving side (payload.server_side).
    // Serve % / 1st-serve-win% (Tier 2) stays deferred — needs per-serve in/out.
    const serve = { A: { aces: 0, double_faults: 0 }, B: { aces: 0, double_faults: 0 } };
    for (const e of events) {
      if (e.event_type !== 'score') continue;
      const p: any = e.payload || {};
      const server: 'A' | 'B' | null = p.server_side === 'B' ? 'B' : p.server_side === 'A' ? 'A' : null;
      if (!server) continue;
      if (p.kind === 'ace') serve[server].aces += 1;
      else if (p.kind === 'double_fault') serve[server].double_faults += 1;
    }
    summary.serve = serve;
  }
  // A5-003/004 + SC-14 · attach the additive per-player rollup for ALL sports so
  // the scorecard/MVP can read real per-player figures. Cricket routes through
  // the original aggregateCricketPlayers (byte-identical); other families get
  // goals/points/rally-points. Side totals (A/B) above are untouched, so results
  // and the A7-002 results surface don't change.
  summary.players = aggregatePlayers(slug, events as any[], rulesOf(slug, match)); // Stage 15 · BB8: 3x3's 1s
  // Stage 16 · HK2: set pieces per team — hockey's penalty corners (and their goals) and strokes; football's penalties.
  if (slug === 'hockey' || slug === 'football') {
    const sp = { A: { pc: 0, pc_goals: 0, strokes: 0, stroke_goals: 0, pens: 0, pen_goals: 0 }, B: { pc: 0, pc_goals: 0, strokes: 0, stroke_goals: 0, pens: 0, pen_goals: 0 } };
    for (const e of events) {
      const p: any = e.payload || {};
      const sd = sideOf(p);
      if (e.event_type === 'note' && p.kind === 'pen_corner') sp[sd].pc += 1;
      else if (e.event_type === 'note' && p.kind === 'pen_stroke' && p.scored === false) sp[sd].strokes += 1;
      else if (e.event_type === 'note' && p.kind === 'pen_missed') sp[sd].pens += 1;
      else if (e.event_type === 'score' && p.kind === 'goal') {
        if (p.how === 'pc') sp[sd].pc_goals += 1;
        else if (p.how === 'stroke') { sp[sd].strokes += 1; sp[sd].stroke_goals += 1; }
        else if (p.how === 'penalty' || p.penalty === true) { sp[sd].pens += 1; sp[sd].pen_goals += 1; }
      }
    }
    // A goal marked "from a penalty corner" counts the corner too when none was logged (conversion never above 100%).
    for (const sd of ['A', 'B'] as const) sp[sd].pc = Math.max(sp[sd].pc, sp[sd].pc_goals);
    if (sp.A.pc + sp.B.pc + sp.A.strokes + sp.B.strokes + sp.A.pens + sp.B.pens + sp.A.pc_goals + sp.B.pc_goals > 0) summary.set_pieces = sp;
    else delete summary.set_pieces;
  }
  // Stage 15 · BB4: each period's score — quarters, halves (not a series: its games are its line).
  if ((slug === 'basketball' || slug === 'football' || slug === 'hockey') && !tieRubbers) {
    const per: Array<{ A: number; B: number }> = [{ A: 0, B: 0 }];
    for (const e of events) {
      const p: any = e.payload || {};
      if (e.event_type === 'period_change') { per.push({ A: 0, B: 0 }); continue; }
      if (e.event_type !== 'score') continue;
      const v = slug === 'basketball' ? Number(p.value ?? 0) : p.kind === 'goal' || p.kind === 'own_goal' ? 1 : 0;
      const to = p.kind === 'own_goal' ? (sideOf(p) === 'A' ? 'B' : 'A') : sideOf(p);
      per[per.length - 1]![to] += v;
    }
    summary.periods = per;
  }
  if (carromBoardsPlayed !== null) summary.boards_played = carromBoardsPlayed;
  if (carromSlams) summary.slams = carromSlams; else delete summary.slams; // Stage 13 · CR6 · N-R7-S23: recomputed each time (an undone slam kept 'Slams 1–0')
  if (carromSlamKinds) summary.slam_kinds = carromSlamKinds; else delete summary.slam_kinds; // CR-9 B
  if (carromQueens) summary.queens = carromQueens; else delete summary.queens; // CR-9 B
  // BD-10 (badminton, AD-34): the shuttles used — each "New shuttle" note, per game and in all (recomputed, so an undone one goes)
  if (slug === 'badminton') {
    const sh = events.filter((e) => e.event_type === 'note' && (e.payload as { kind?: unknown } | null)?.kind === 'shuttle');
    if (sh.length) {
      // review MUST-1: only the match's own games are counted per game (a stray number counts in the total, never as a game)
      const r = (match.rules ?? {}) as { bestOf?: unknown; rubbers?: unknown; tie?: unknown };
      const games = Math.max(1, Math.min(9, Math.floor(Number(r.bestOf ?? 3)) || 3));
      const tie = !!r.tie || r.rubbers != null; // review SF-9: a tie's game numbers restart each rubber — the total only
      const per: number[] = Array.from({ length: games }, () => 0);
      for (const e of sh) { const g = Math.floor(Number((e.payload as { game?: unknown }).game ?? 1)); if (g >= 1 && g <= games) per[g - 1]!++; }
      while (per.length > 1 && per[per.length - 1] === 0) per.pop();
      summary.shuttles = tie ? { total: sh.length } : { total: sh.length, games: per };
    } else delete summary.shuttles;
  }
  if (tieRubbers) { summary.rubber = tieRubbers.rubber; summary.rubbers = tieRubbers.results; } // BUILD 3.49
  if (tieSummary) summary.tie = tieSummary; // Stage 9 · T3: the win rule, rubbers and games each side
  if (sideOutServe) summary.serve = sideOutServe; // BUILD 3.58: who serves, and (doubles) server 1 or 2
  // BUILD 3.66 / Stage 11 · PB9: time was called (tennis, a timed rally match);
  // a rally match that ended level at the buzzer says so. Recomputed each time
  // (an undone buzzer takes them away).
  delete summary.buzzer; delete summary.timed_level;
  if (tennisBuzzer || rallyBuzzer) summary.buzzer = true;
  if (rallyLevel) summary.timed_level = true;
  void rallyTimedWinner;
  if (tieTiebreaks) summary.set_tiebreaks = tieTiebreaks; // N-R7-84: a tennis tie's final line keeps 7–6(4)
  if (tennisState) {
    // The tiebreak in play, and each completed set's tiebreak points (or null),
    // so a hub card or result can say "7–6 (7–5)".
    summary.tiebreak = tennisState.tiebreak;
    summary.set_tiebreaks = tennisState.sets.map((x) => x.tiebreak ?? null);
    // BUILD 3.62: the final set's match tiebreak is in play. Recomputed each time:
    // an undo back into set 2 (or the match won) takes the stored flag away.
    delete summary.match_tiebreak;
    if (tennisState.matchTiebreak) summary.match_tiebreak = true;
  }
  // Chess has no scoring events, so aggregatePlayers yields an empty map. Instead
  // represent the credited WINNER as a 1-entry rollup keyed by their player_id
  // (guest-safe) with { name, side: winner_side }, so the scorecard/MVP can
  // attribute the result for casual/guest chess (registered chess already had a
  // participant fallback). A draw → empty map → no MVP.
  if (slug === 'chess' && !tieSummary) {
    summary.players = chessWinnerId
      ? { [chessWinnerId]: { side: chessWinner, name: chessWinnerName ?? undefined, points: 1 } }
      : {};
  }
  // SC-442 (M1/B2-b) · carry the TOSS across the recompute.
  //
  // matches.controller sets score_summary.toss_winner_side when the toss is
  // recorded — it is the only place the batting order survives for free-text
  // teams, whose toss_winner_team_id is null — and its comment there claims
  // "recomputeSummary preserves this key". It did not. This function rebuilds
  // the summary from events, and the toss is not an event, so the key was
  // dropped on the next recompute.
  //
  // That made M1's cricket result WRONG in a way that looked like M1's fault: a
  // successful chase reported "won by N runs" instead of "by N wickets", because
  // deriveResultText asks who was chasing, chasingSide needs the toss, and by
  // then the toss was gone. Verified on device — the derivation was right all
  // along and simply never got its input.
  // The same applies to everything else written into score_summary OUTSIDE this
  // function. A recompute runs on every event, and this app's outbox makes a
  // LATE event after a match has ended entirely routine — an offline scorer
  // draining their queue. Without this, that recompute silently wiped:
  //
  //   result, winner_side          set by completeMatch when the match ends
  //   walkover, walkover_reason    set there too, for a forfeit
  //
  // Losing winner_side is not cosmetic: team insights reads it to decide W/L/D,
  // so a completed match with a clear winner would start reporting as a DRAW.
  // That is the shape of F-49, still open from the user-flow test.
  //
  // `declared` is NOT in this list and must not be: it comes from a declaration
  // EVENT and is rebuilt correctly above, so preserving it would pin a stale
  // value against a legitimate recompute.
  // A2: a knockout match's shootout is set at completion, like the result.
  for (const k of ['toss_winner_side', 'result', 'winner_side', 'walkover', 'walkover_reason', 'shootout'] as const) {
    if (existing[k] != null && summary[k] == null) summary[k] = existing[k];
  }
  // B06: carried over BEFORE the write, not after it — written after, the
  // returned summary kept these keys but the stored one lost them on every
  // scoring event, so the next recompute had nothing to carry.
  if (opts.persist !== false) {
    await supabase
      .from('matches')
      .update({ score_summary: summary, updated_at: new Date().toISOString() })
      .eq('id', matchId);
  }

  return summary;
}

// Decimal cricket overs from a ball count: 7 balls → 1.1 (NUMERIC(4,1)).
function ballsToOvers(balls: number): number {
  return Math.floor(balls / 6) + (balls % 6) / 10;
}

// A5-004 · derive per-player innings_stats from the attributed event log and
// upsert them. Called at match completion (idempotent on the
// (match_id,user_id,innings_number) unique key, so re-completing is safe).
// One row per attributed player per match: their batting (in their innings)
// plus their bowling figures are combined — getSportProfile sums across rows
// for career stats, so the single-row-per-match shape aggregates correctly.
// No-ops for non-cricket and for casual matches with no attribution.
export async function writeCricketInningsStats(matchId: string): Promise<void> {
  const { data: match } = await supabase
    .from('matches').select('sport_id, team_a_id, team_b_id').eq('id', matchId).maybeSingle();
  if (!match) return;
  // P2C-28 review: the cached sport (the sweeps call this for every match they end)
  if (normSportSlug((await getSport(match.sport_id as string))?.slug) !== 'cricket') return;
  const events = await matchEventsAll<{ event_type: string; payload: any }>(matchId, 'event_type, payload'); // audit #38
  if (events.length === 0) return;

  const players = aggregateCricketPlayers(mainEvents(events as any[])); // gap 9: not the super overs
  const teamId = (side: 'A' | 'B'): string | null =>
    (side === 'A' ? match.team_a_id : match.team_b_id) ?? null;
  const rows = Object.entries(players)
    // Guests carry no users row — never insert a guest id into the user_id FK.
    .filter(([userId]) => !isGuestId(userId))
    .map(([userId, line]) => ({
    match_id: matchId,
    user_id: userId,
    team_id: teamId(line.side),
    innings_number: line.side === 'A' ? 1 : 2,
    runs: line.runs,
    balls_faced: line.balls,
    fours: line.fours,
    sixes: line.sixes,
    is_out: line.out,
    dismissal_type: line.dismissal ?? null,
    bowling_overs: ballsToOvers(line.bowl_balls),
    bowling_runs: line.bowl_runs,
    bowling_wickets: line.bowl_wickets,
    bowling_maidens: line.bowl_maidens,
    catches: line.catches,
    runouts: line.runouts,
    stumpings: line.stumpings,
  }));
  // P2C-28 review: this is now also written at an abandon, and an abandoned match can come back (Replay the rest)
  // and change (a wicket moved to another bowler, balls undone). The match's rows are REPLACED: a player no longer
  // in its balls has their old row zeroed (never deleted — no hard deletes), so nothing is counted twice.
  const keep = new Set(rows.map((r) => `${r.user_id}|${r.innings_number}`));
  const { data: had } = await pagedRead(() => supabase.from('innings_stats').select('id, user_id, innings_number').eq('match_id', matchId));
  const stale = ((had ?? []) as Array<{ id: string; user_id: string; innings_number: number }>).filter((h) => !keep.has(`${h.user_id}|${h.innings_number}`)).map((h) => h.id);
  if (stale.length) {
    await supabase.from('innings_stats').update({ runs: 0, balls_faced: 0, fours: 0, sixes: 0, is_out: false, dismissal_type: null, bowling_overs: 0, bowling_runs: 0, bowling_wickets: 0, bowling_maidens: 0, catches: 0, runouts: 0, stumpings: 0 }).in('id', stale);
  }
  // a match abandoned before a ball has no player lines (they come from the balls), so it writes nothing
  if (rows.length === 0) return;
  await supabase
    .from('innings_stats')
    .upsert(rows, { onConflict: 'match_id,user_id,innings_number' });
}

// POST /scoring/:matchId/undo
export async function undoEvent(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const matchId = String(req.params.matchId);
    const auth = await authorizeScorer(matchId, userId, deviceIdOf(req));
    if (!auth.ok) return res.status(auth.status).json({ error: auth.error, ...(auth.code ? { code: auth.code } : {}) });
    // SC-42: no edits to a finished match. Audit D3 v2: unless its organiser is correcting it.
    if (isTerminalMatchStatus(auth.match.status) && !(await correctionEditor(auth.match as never, userId))) {
      return res.status(409).json({ error: 'This match is finished and can no longer be edited', code: 'MATCH_FINISHED' });
    }

    // Audit #47: the match's last event, whoever scored it, in the order the
    // timeline and the score use (time, then id). "Mine only" skipped the real
    // last one after a hand-over. authorizeScorer above means the caller holds
    // the scoring lease — they're the one scoring now.
    const { data: latest } = await supabase
      .from('match_events')
      .select('*')
      .eq('match_id', matchId)
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (!latest) return res.status(404).json({ error: 'No event to undo' });
    // Hard-delete list #7: the undo stays a real delete, but it is logged first
    // — who, when, and the whole event as it was. No log row, no delete.
    const removed = await logThenDeleteEvent(latest as { id: string; match_id: string }, userId, 'undo');
    if (removed.error) return res.status(500).json({ error: removed.error });
    // Recompute the summary from the remaining events so it can't drift out of
    // sync with the event log (the old code left score_summary stale on undo).
    try {
      await recordScoreAfter(removed.auditId, await recomputeSummary(matchId, { emptyMeansZero: true }));
    } catch {
      // best-effort — the event delete already succeeded
    }
    await unstartChessIfNoPlay(matchId); // N-R7-S129
    return res.json({ deleted: true });
  } catch (e) {
    return res.status(500).json({ error: 'Internal server error' });
  }
}


/**
 * Stage 10 · TT3 · POST /matches/:id/typed-score { sets } or { rubbers } — a
 * match scored on paper, typed in by the organiser, umpire, creator or scorer.
 * The games / sets become the points the pad would have sent (marked typed;
 * utils/typedScore checks them by the match's own rules), after one note for
 * the timeline; the summary is worked out as for a live match. The app then
 * completes the match as usual. Only for a match with no points on the pad.
 */
export async function typedScore(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const id = String(req.params.id);
    // Audit #14: the same gate as live scoring — permission AND the scoring
    // lease (a second phone can't write a whole typed result while someone else
    // holds the pad) AND no deactivated sport.
    const auth = await authorizeScorer(id, userId, deviceIdOf(req));
    if (!auth.ok) {
      return res.status(auth.status).json({ error: auth.status === 403 ? 'Only the organiser, the umpire or a scorer can enter the result.' : auth.error, ...(auth.code ? { code: auth.code } : {}) });
    }
    const m = auth.match;
    if (await isSportInactive(m.sport_id)) {
      return res.status(400).json({ error: 'This sport is not available', code: 'SPORT_INACTIVE' });
    }
    if ((m as { voided_at?: string | null }).voided_at || m.status === 'completed' || m.status === 'abandoned' || m.status === 'cancelled') {
      return res.status(409).json({ error: 'This match is already finished.', code: 'MATCH_FINISHED' });
    }
    // L3 FA-S1 (lead's choice, 1 Dec 2026): a newer app's typed result asks for the decision-36 rule (check_short_squad):
    // a side short of players → 409 SHORT_SQUAD_CONFIRM until the organiser confirms (the result's completion logs it).
    // Without the flag (an older app, another caller) it goes in as before.
    if ((req.body ?? {}).check_short_squad === true) {
      const gate = await shortSquadGate(m as never, userId, req.body);
      if (gate && 'refuse' in gate) return res.status(gate.refuse.status).json(gate.refuse.body);
    }
    const slug = normSportSlug((await getSport(m.sport_id as string))?.slug);
    // Stage 12 · CH5: a team chess match typed from its match sheet — each board's result.
    const chessSpec = slug === 'chess' ? tieSpecOf(slug, rulesOf(slug, m as never) as MatchRules) : null;
    if (chessSpec) {
      const done = await mustCount(supabase.from('match_events').select('id', { count: 'exact', head: true }).eq('match_id', id).eq('event_type', 'result'), 'the board results');
      if (done) return res.status(409).json({ error: 'This match has board results on the pad — finish it there, or undo them first.', code: 'SCORED_ON_PAD' });
      const got = typedChessBoards(chessSpec, (req.body ?? {}).boards);
      if (got.problem) return res.status(400).json({ error: got.problem, code: 'BAD_TYPED_SCORE' });
      const words = got.results.map((w, i) => `${chessSpec.rubbers[i]?.label ?? `Board ${i + 1}`} ${w === 'white' ? '1-0' : w === 'black' ? '0-1' : '½-½'}`).join(' · ');
      const base = Date.now();
      const rows = [
        { match_id: id, event_type: 'note', payload: { kind: 'typed_score', text: words }, created_by: userId, created_at: new Date(base).toISOString() },
        ...got.results.map((w, i) => ({ match_id: id, event_type: 'result', payload: { winner: w, typed: true }, created_by: userId, created_at: new Date(base + 1 + i).toISOString() })),
      ];
      const { error } = await supabase.from('match_events').insert(rows);
      if (error) return res.status(500).json({ error: 'The result wasn’t saved. Try again.' });
      await promoteToLive(id, m);
      const summary = await recomputeSummary(id, { persist: true });
      const winner = got.winner === 'A' || got.winner === 'B' ? got.winner : null;
      return res.json({ ok: true, winner_side: winner, winner_team_id: winner ? (winner === 'A' ? m.team_a_id : m.team_b_id) : null, draw: got.winner === 'draw', text: words, summary });
    }
    // Stage 15 · BB4 / BB6: basketball, football, hockey — period by period, or a series game by game.
    if (typedPeriodSport(slug)) {
      const scored = await mustCount(supabase.from('match_events').select('id', { count: 'exact', head: true }).eq('match_id', id).in('event_type', ['score', 'period_change']), 'the play on the pad');
      if (scored) return res.status(409).json({ error: 'This match has play on the pad — finish it there, or undo it first.', code: 'SCORED_ON_PAD' });
      const prules = rulesOf(slug, m as never) as MatchRules;
      const pspec = tieSpecOf(slug, prules);
      const body = (req.body ?? {}) as { periods?: unknown; games?: unknown };
      const got = pspec?.series ? typedSeriesPoints(slug, pspec, body.games) : typedPeriodPoints(slug, prules, body.periods, { knockout: await isKnockoutBracketMatch({ ...(m as { tournament_id: string | null; round: number | null; group_label: string | null }), id }) }); // N-R7-299 (SIDE-C2b-1): a knockout fixture can't end level
      if (got.problem) return res.status(400).json({ error: got.problem, code: 'BAD_TYPED_SCORE' });
      const base = Date.now();
      const rows = [
        { match_id: id, event_type: 'note', payload: { kind: 'typed_score', text: got.text }, created_by: userId, created_at: new Date(base).toISOString() },
        ...got.events.map((e, i) => ({ match_id: id, event_type: e.event_type, payload: e.payload, created_by: userId, created_at: new Date(base + 1 + i).toISOString() })),
      ];
      for (let i = 0; i < rows.length; i += 500) {
        const { error } = await supabase.from('match_events').insert(rows.slice(i, i + 500));
        if (error) return res.status(500).json({ error: 'The result wasn’t saved. Try again.' });
      }
      await promoteToLive(id, m);
      const summary = await recomputeSummary(id, { persist: true });
      const winner = got.winner;
      return res.json({ ok: true, winner_side: winner, winner_team_id: winner ? (winner === 'A' ? m.team_a_id : m.team_b_id) : null, draw: 'draw' in got ? got.draw : false, text: got.text, summary });
    }
    if (!typedScoreSport(slug)) return res.status(400).json({ error: 'Typed scores are for the sports scored in games or sets.', code: 'NOT_TYPED_SPORT' });
    const count = await mustCount(supabase.from('match_events').select('id', { count: 'exact', head: true }).eq('match_id', id).eq('event_type', 'score'), 'the scored points');
    if (count) return res.status(409).json({ error: 'This match has points on the pad — finish it there, or undo them first.', code: 'SCORED_ON_PAD' });
    const rules = rulesOf(slug, m as never) as MatchRules;
    const spec0 = tieSpecOf(slug, rules);
    const spec = spec0 ? { ...spec0, trumps: spec0.trump ? await trumpsFor(id) : null } : null; // Stage 11 follow-up: the teams' trump picks
    const body = (req.body ?? {}) as { sets?: unknown; rubbers?: unknown };
    const got = spec ? typedTiePoints(slug, rules, spec, body.rubbers) : typedMatchPoints(slug, rules, body.sets);
    if (got.problem) return res.status(400).json({ error: got.problem, code: 'BAD_TYPED_SCORE' });
    const text = spec
      ? (body.rubbers as TypedSet[][]).map((sets, i) => `${spec.rubbers[i]?.label ?? `Match ${i + 1}`} ${typedScoreText(sets)}`).join(' · ')
      : typedScoreText(body.sets as TypedSet[]);
    // In order: the note, then each point a millisecond apart (the log reads by time).
    const base = Date.now();
    const rows = [
      { match_id: id, event_type: 'note', payload: { kind: 'typed_score', text }, created_by: userId, created_at: new Date(base).toISOString() },
      ...got.points.map((p, i) => ({
        match_id: id,
        // Stage 13 · CR5: a carrom board (pieces left, queen) as the pad sends it; time called as its note.
        event_type: p.kind === 'buzzer' ? 'note' : 'score',
        payload: p.kind === 'buzzer' ? { kind: 'buzzer', typed: true }
          : p.kind === 'board' ? { kind: 'board', team_side: p.side, pieces_left: p.piecesLeft ?? 0, queen: p.queen === true, typed: true }
          : { team_side: p.side, typed: true, ...(p.kind ? { kind: p.kind } : {}) },
        created_by: userId,
        created_at: new Date(base + 1 + i).toISOString(),
      })),
    ];
    for (let i = 0; i < rows.length; i += 500) {
      const { error } = await supabase.from('match_events').insert(rows.slice(i, i + 500));
      if (error) return res.status(500).json({ error: 'The result wasn’t saved. Try again.' });
    }
    await promoteToLive(id, m);
    const summary = await recomputeSummary(id, { persist: true });
    const winner = got.winner === 'A' || got.winner === 'B' ? got.winner : null;
    return res.json({ ok: true, winner_side: winner, winner_team_id: winner ? (winner === 'A' ? m.team_a_id : m.team_b_id) : null, draw: got.winner === 'draw', text, summary });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

/**
 * N-R7-S117 · is this add_time the misconduct ladder's time step for `prev` — a 'violation' note on
 * the other player whose step's effect is time, for the game's penalty (2 min classical, else 1)?
 */
export function ladderTimePenaltyOk(match: { rules?: unknown }, payload: { kind?: unknown; side?: unknown; seconds?: unknown }, prev: { event_type?: unknown; payload?: unknown } | null | undefined): boolean {
  const v = (prev?.payload && typeof prev.payload === 'object' ? prev.payload : {}) as { kind?: unknown; team_side?: unknown; colour?: unknown; penalty?: unknown };
  if (prev?.event_type !== 'note' || v.kind !== 'violation' || typeof v.penalty !== 'string') return false;
  if (ladderStepDef('chess', v.penalty).effect !== 'time') return false;
  // N-R7-185 (OBS-Q2d-2): a team chess board's note names the offender's team and keeps their colour;
  // the time goes to the other colour's clock (a single game's team_side is the colour side).
  const offender = v.colour === 'white' ? 'A' : v.colour === 'black' ? 'B' : v.team_side;
  if ((payload.side !== 'A' && payload.side !== 'B') || offender !== (payload.side === 'A' ? 'B' : 'A')) return false;
  return payload.seconds === chessPenaltySeconds(chessSpeedOf(rulesOf('chess', match as never)));
}

/** N-R7-S117 · the event the ladder's add_time follows: the hand-over's previous op, or the match's last stored event(s). */
async function addTimeIsLadderPenalty(matchId: string, match: { rules?: unknown }, payload: { kind?: unknown; side?: unknown; seconds?: unknown }, opts: { batch?: boolean; prev?: { event_type: unknown; payload?: unknown } | null; clientKey?: string | null }): Promise<boolean> {
  if (opts.prev) return ladderTimePenaltyOk(match, payload, opts.prev);
  const { data } = await supabase
    .from('match_events')
    .select('event_type, payload, client_key')
    .eq('match_id', matchId)
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })
    .limit(2);
  const rows = (data ?? []) as Array<{ event_type: unknown; payload?: unknown; client_key?: string | null }>;
  // A re-send of this very add_time (its key is the last event): the step before it counts.
  const before = opts.clientKey && rows[0]?.client_key === opts.clientKey ? rows[1] : rows[0];
  return ladderTimePenaltyOk(match, payload, before);
}

/** N-R7-S20 · the chess events only an arbiter or the organiser may send (the pad's mayDefault rows). */
export function chessArbiterOnly(eventType: unknown, payload: unknown): boolean {
  const p = (payload && typeof payload === 'object' ? payload : {}) as { kind?: unknown; reason?: unknown };
  if (eventType === 'note') return p.kind === 'illegal_move' || p.kind === 'wrong_claim';
  if (eventType === 'result') return p.reason === 'illegal_move' || p.reason === 'device' || p.reason === 'conduct';
  return false;
}

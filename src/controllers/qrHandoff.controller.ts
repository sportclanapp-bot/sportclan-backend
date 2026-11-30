/**
 * SC-432 · signed QR handoff — register a device key, and accept a handoff.
 */
import type { Request, Response } from 'express';
import { supabase } from '../utils/supabase';
import { DB_UNAVAILABLE, DB_UNAVAILABLE_STATUS } from '../utils/dbUnavailable';
import { deviceIdOf } from '../utils/deviceHeader';
import {
  verifyHandoff, handoffRefusal, isEventOp, isResultOp, completeFieldsOf,
  type HandoffResultOp,
} from '../utils/qrHandoff';
import { checkAndRecordDiscrepancy, checkResultBeforeRecording, recordUnsentPlayForFinalMatch } from '../utils/discrepancy';
import { invokeController } from '../utils/invokeController';
import { completeMatch } from './matches.controller';
import { inBackground } from '../utils/background';
import { lineupToStartProblem } from './squads.controller';
import { authorizeScorer, recordEventIdempotent, recomputeSummary, validateScoringEvent, promoteToLive, startsPlayEvent, fanoutMatchStart } from './scoring.controller';
import { isTerminalMatchStatus } from '../utils/validation';
import { isSportInactive } from '../utils/sports';
import { getSport, normSportSlug } from '../utils/sportCache';
import { normalizeRules, rulesOf } from '../utils/matchRules';

/**
 * POST /devices/signing-key — register (or rotate) this phone's public key.
 *
 * Called while the phone HAS signal, so that later, when it does not, its
 * signatures can still be checked. Rotation revokes the previous live key rather
 * than overwriting it, so an old QR is rejected with a reason instead of silently
 * matching nothing.
 */
export async function registerSigningKey(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const deviceId = deviceIdOf(req);
    if (!deviceId) return res.status(400).json({ error: 'A device id is required.' });
    const publicKey = typeof req.body?.public_key === 'string' ? req.body.public_key.trim() : '';
    // 32 raw bytes, base64url — 43 chars unpadded. Reject anything else rather
    // than storing a key that can never verify.
    if (!publicKey || Buffer.from(publicKey, 'base64url').length !== 32) {
      return res.status(400).json({ error: 'public_key must be a 32-byte Ed25519 key, base64url.' });
    }

    const { data: existing } = await supabase
      .from('device_signing_keys')
      .select('id, public_key')
      .eq('user_id', userId).eq('device_id', deviceId).is('revoked_at', null)
      .maybeSingle();

    if (existing && (existing as { public_key: string }).public_key === publicKey) {
      // Same key, already registered. Idempotent: re-registering on every launch
      // must not churn rows.
      return res.json({ registered: true, rotated: false });
    }
    if (existing) {
      await supabase.from('device_signing_keys')
        .update({ revoked_at: new Date().toISOString(), revoked_reason: 'rotated' })
        .eq('id', (existing as { id: string }).id);
    }
    const { error } = await supabase.from('device_signing_keys')
      .insert({ user_id: userId, device_id: deviceId, public_key: publicKey });
    if (error) return res.status(500).json({ error: 'Could not register the key.' });
    return res.json({ registered: true, rotated: !!existing });
  } catch (e) {
    console.error('registerSigningKey error:', e instanceof Error ? e.message : e);
    return res.status(500).json({ error: 'Internal server error' });
  }
}

/**
 * POST /matches/:id/handoff — apply a scorer's queued ops, carried by someone else.
 *
 * The caller is a COURIER. They need to be signed in (so an upload is attributable)
 * but they gain no scoring rights whatsoever: authority comes entirely from the
 * signed payload, and every event is authored as the SCORER.
 */
export async function uploadHandoff(req: Request, res: Response) {
  const uploaderId = req.userId;
  if (!uploaderId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const { id } = req.params;
    const verdict = await verifyHandoff(req.body?.envelope);
    if (!verdict.ok || !verdict.payload) {
      return res.status(400).json({ error: verdict.detail ?? 'This code could not be verified.', code: verdict.reason });
    }
    const p = verdict.payload;

    // Everything below the signature is decided in one place, so the precedence
    // of refusals is testable rather than a reading of this function top to bottom.
    // A code aimed at a different match is answered without touching the
    // database at all — `handoffRefusal` ranks that first either way, and there is
    // nothing to look up on a match this payload was never about.
    const wrongMatch = p.m !== id;
    const { data: match, error: readError } = wrongMatch
      ? { data: null, error: null }
      : await supabase
        .from('matches')
        .select('id, created_by, umpire_id, scorer_id, tournament_id, sport_id, status, voided_at, format, overs, rules, round, group_label')
        .eq('id', id!).maybeSingle();
    // N-R7-S7: a failed read is not a missing match — the courier keeps the code and tries again.
    if (readError) return res.status(DB_UNAVAILABLE_STATUS).json(DB_UNAVAILABLE);
    const auth = match ? await authorizeScorer(id!, p.u, p.d) : null;
    const refusal = handoffRefusal({
      routeMatchId: id!,
      payloadMatchId: p.m,
      authFailure: auth && !auth.ok ? { status: auth.status, error: auth.error, code: auth.code } : null,
      match: match as { status?: string | null; voided_at?: string | null } | null,
      sportInactive: match ? await isSportInactive((match as { sport_id: string }).sport_id) : false,
      isTerminal: isTerminalMatchStatus,
    });
    if (refusal) {
      // SC-433: a finished match refusing a scorer's unsent play is correct — a
      // completed match is immutable — but refusing QUIETLY would leave a
      // recorded result with play behind it and nobody the wiser. Record the
      // argument for the organiser; change nothing.
      if (refusal.code === 'MATCH_FINISHED' && p.o.some(isEventOp)) {
        await recordUnsentPlayForFinalMatch(id!, p.o.filter(isEventOp).length);
        return res.status(refusal.status).json({
          error: 'This match is already final, so these actions were not applied. The organiser has been told there is unsent play for it.',
          code: 'MATCH_FINISHED_WITH_UNSENT_PLAY',
        });
      }
      return res.status(refusal.status).json({ error: refusal.error, code: refusal.code });
    }
    // Round 6: suspending or deleting an account ends its sign-ins but not its phone's signing
    // key, and a code is good for a day — so a courier could still apply its play.
    const { data: signer } = await supabase.from('users').select('suspended_at, deleted_at').eq('id', p.u).maybeSingle();
    const s = signer as { suspended_at?: string | null; deleted_at?: string | null } | null;
    if (!s || s.suspended_at || s.deleted_at) {
      return res.status(403).json({ error: 'The person who scored this can no longer score on SportClan, so nothing was applied.', code: 'SCORER_INACTIVE' });
    }

    // BUILD 2.5: the code says which rules the scorer's phone played by. The
    // rules are fixed once play starts, so a different set means a phone scoring
    // the wrong match (or a stale copy of it) — its events would be judged by
    // rules its scorer never saw. Refused whole, like a bad event; an older app
    // that sends no rules is taken as before.
    if (p.ru) {
      const slug = normSportSlug((await getSport((match as { sport_id: string }).sport_id))?.slug);
      const theirs = normalizeRules(slug, p.ru);
      const ours = rulesOf(slug, match as { format?: string | null; overs?: number | null; rules?: unknown });
      if (JSON.stringify(theirs) !== JSON.stringify(ours)) {
        return res.status(409).json({
          error: 'This code was scored to different match rules than this match has. Nothing was applied.',
          code: 'RULES_MISMATCH',
        });
      }
    }

    // Replay ledger: the ops themselves are idempotent, so a replay is already a
    // safe no-op. This makes it an HONEST one — the second scanner is told.
    const { data: seen } = await supabase
      .from('qr_handoffs').select('nonce, uploaded_by, applied_count, created_at')
      .eq('nonce', p.n).maybeSingle();
    if (seen) {
      return res.json({
        status: 'already_uploaded',
        applied: 0,
        already_had: (seen as { applied_count: number }).applied_count,
        uploaded_at: (seen as { created_at: string }).created_at,
      });
    }

    // Apply in the scorer's own seq order, through the SAME idempotent path the
    // outbox uses, authored as the scorer so their phone's later re-send dedupes
    // instead of double-counting.
    const ops = [...p.o].sort((a, b) => a.s - b.s);
    let applied = 0;
    let alreadyHad = 0;
    // SC-433: a result op is applied AFTER every event op in the same payload,
    // whatever its seq says. Completing a match first would freeze it and the
    // events behind it would be refused — the result is the end of the story by
    // definition, so it goes last.
    const eventOps = ops.filter(isEventOp);
    const resultOps = ops.filter(isResultOp);

    // B06-F1: every event goes through the same checks as live scoring, all of
    // them BEFORE any is applied — a signature proves which phone made the
    // bytes, not that the bytes are a possible score (runs 99, an unknown type,
    // a side "Z" and a pending ranked opponent all used to go straight in). One
    // bad op refuses the whole code, so nothing is half-applied.
    const scorerMatch = (auth as { ok: true; match: Parameters<typeof validateScoringEvent>[1] }).match;
    for (const [i, op] of eventOps.entries()) {
      const refused = await validateScoringEvent(id!, scorerMatch, {
        event_type: op.e.event_type,
        period: op.e.period,
        clock_seconds: op.e.clock_seconds,
        payload: op.e.payload,
      }, p.u, { batch: true, prev: i > 0 ? eventOps[i - 1].e : null, clientKey: op.k ?? null }); // N-R7-S32: the period check reads the score before these ops; N-R7-S117: the op before it
      if (refused) {
        return res.status(400).json({
          error: `This code has a scoring action the server can't accept (${refused.body.error}). Nothing from it was applied.`,
          code: 'HANDOFF_OP_INVALID',
          op: op.s,
          reason: refused.body.code ?? null,
        });
      }
    }
    // E64 final F-a (D-24 hole a): a code that starts a scheduled tournament fixture needs each side's line-up at the
    // tournament's fewest players, as a first ball from the pad does. Refused whole, before anything is applied.
    if (scorerMatch.status === 'scheduled' && eventOps.some((op) => startsPlayEvent(op.e.event_type, op.e.payload))) {
      const short = await lineupToStartProblem(scorerMatch as never);
      if (short) return res.status(409).json({ error: `${short.error} Nothing from this code was applied.`, code: short.code });
    }
    if (eventOps.some((op) => startsPlayEvent(op.e.event_type, op.e.payload))) {
      await promoteToLive(id!, scorerMatch); // N-R7-S15
      // N-R7-S134 (SP-BKB-C32): a first play carried by the code starts the match — say so once.
      if (scorerMatch.status === 'scheduled') inBackground(fanoutMatchStart(id!, p.u), 'fanoutMatchStart');
    }

    for (const op of eventOps) {
      const rec = await recordEventIdempotent({
        matchId: id,
        createdBy: p.u,
        eventType: op.e.event_type,
        period: op.e.period ?? null,
        clockSeconds: op.e.clock_seconds ?? null,
        payload: op.e.payload ?? {},
        clientKey: op.k,
        // N-R7-107: when the scorer's phone recorded it (an older app sends none → the upload time).
        recordedAt: op.a,
        matchCreatedAt: (scorerMatch as { created_at?: string | null }).created_at ?? null,
      });
      if (rec.error) {
        return res.status(500).json({ error: 'Could not apply every action; nothing was skipped.', applied });
      }
      if (rec.wasNew) applied += 1; else alreadyHad += 1;
    }

    // Recompute BEFORE any result op, so the comparison below is against the
    // play including whatever this very payload just delivered.
    try { await recomputeSummary(id); } catch { /* the events are in; the summary self-heals */ }

    /**
     * SC-433 · the result op.
     *
     * Applied through `completeMatch`'s own engine rather than a second copy of
     * it, so the server's bracket advance, record deltas and champion logic run
     * exactly as they do when an organiser taps the button. The op carries a
     * winner and a score; it carries nothing that could reshape a draw.
     */
    let resultOutcome: ResultOutcome | undefined;
    for (const op of resultOps) {
      resultOutcome = await applyResultOp(id!, p.u, p.d, op);
      if (resultOutcome.status === 'uploaded') applied += 1;
      else if (resultOutcome.status !== 'refused') alreadyHad += 1;
      // A disagreement (or a refusal) stops the payload here. The rest of this
      // code's promise is that nothing is silently overwritten, and carrying on to
      // write a `qr_handoffs` row would mark the whole thing done.
      if (resultOutcome.status === 'disagrees' || resultOutcome.status === 'refused') break;
    }

    // N-R7-S156: the ledger row means "this code is done". A result that was
    // disputed or refused is NOT done: writing the row anyway answered the retry
    // (after the line-up was set, or an organiser decided) 'already_uploaded' and
    // the result was lost. The events above are idempotent by client key, so a
    // retry re-sends them harmlessly.
    const unfinished = resultOutcome?.status === 'disagrees' || resultOutcome?.status === 'refused';
    if (!unfinished) {
      await supabase.from('qr_handoffs').insert({
        nonce: p.n, match_id: id, scorer_id: p.u, device_id: p.d,
        uploaded_by: uploaderId, op_count: ops.length, applied_count: applied,
        issued_at: new Date(p.t).toISOString(),
      });
    }
    await supabase.from('device_signing_keys')
      .update({ last_used_at: new Date().toISOString() })
      .eq('user_id', p.u).eq('device_id', p.d).is('revoked_at', null);

    // N-R7-S155: an ordinary refusal (no line-up, a side not confirmed …) is not a
    // disagreement about the score. Passed on as what it is, so the hub says
    // "not accepted" with the reason instead of "needs a decision".
    if (resultOutcome?.status === 'refused') {
      return res.status(resultOutcome.httpStatus ?? 400).json({
        status: 'result_refused',
        code: resultOutcome.code ?? 'RESULT_REFUSED',
        error: resultOutcome.message,
        applied,
        already_had: alreadyHad,
        total: ops.length,
      });
    }

    if (resultOutcome?.status === 'disagrees') {
      return res.status(409).json({
        status: 'result_disputed',
        code: 'RESULT_DISPUTED',
        error: resultOutcome.message,
        applied,
        already_had: alreadyHad,
        total: ops.length,
        recorded_side: resultOutcome.recordedSide,
        derived_side: resultOutcome.derivedSide,
      });
    }

    return res.json({
      status: 'uploaded',
      applied,
      already_had: alreadyHad,
      total: ops.length,
      ...(resultOutcome?.status === 'already' ? { result: 'already_recorded' } : {}),
      ...(resultOutcome?.status === 'uploaded' ? { result: 'recorded' } : {}),
    });
  } catch (e) {
    console.error('uploadHandoff error:', e instanceof Error ? e.message : e);
    return res.status(500).json({ error: 'Internal server error' });
  }
}


interface ResultOutcome {
  status: 'uploaded' | 'already' | 'disagrees' | 'refused';
  message?: string;
  httpStatus?: number;
  code?: string;
  recordedSide?: string | null;
  derivedSide?: string | null;
}

/**
 * SC-433 · apply one signed result op.
 *
 * Two things make this safe, and both are deliberate.
 *
 * It goes through `completeMatch` itself — see utils/invokeController for why a
 * second copy of that engine was not acceptable — authored as the SCORER, whose
 * authority was already checked against this match. So the bracket advance, the
 * record deltas and the champion logic all run exactly as they do when an
 * organiser taps the button, and the server stays the only thing that touches a
 * draw.
 *
 * And afterwards it asks whether the result agrees with the play. A hub can
 * carry "A won 21-19" while the scorer's own phone is still holding the
 * ball-by-ball; the two can arrive in either order and can disagree. When they
 * do, nothing is overwritten in either direction — the argument is recorded and
 * an organiser decides.
 */
async function applyResultOp(
  matchId: string,
  scorerId: string,
  deviceId: string,
  op: HandoffResultOp,
): Promise<ResultOutcome> {
  const { data: before } = await supabase
    .from('matches').select('status, winner_team_id').eq('id', matchId).maybeSingle();
  const wasTerminal = isTerminalMatchStatus((before as { status?: string } | null)?.status);
  const priorWinner = (before as { winner_team_id?: string | null } | null)?.winner_team_id ?? null;

  // Already final with a DIFFERENT winner: this is the disagreement the brief
  // calls out, and `idempotent: true` would answer 200 and swallow it. Caught
  // here, before the completion runs, so nothing is touched at all.
  if (wasTerminal && priorWinner !== op.r.w) {
    await checkAndRecordDiscrepancy(matchId, 'result_op');
    return {
      status: 'disagrees',
      message: 'This match already has a different result on the server. Nothing was changed — an organiser needs to decide.',
      recordedSide: null,
      derivedSide: null,
    };
  }

  if (!wasTerminal) {
    /**
     * Before writing anything: would this result contradict the ball-by-ball
     * already on the server?
     *
     * Completing first and flagging afterwards would leave the match recording an
     * outcome its own events contradict, with the argument raised after the fact.
     * "Never silently overwritten" has to mean the write does not happen.
     */
    const pre = await checkResultBeforeRecording(matchId, op.r.w, op.r.c?.so ?? null); // N-R7-S141
    if (pre.disagrees) {
      return {
        status: 'disagrees',
        message: 'This result does not match the ball-by-ball already on the server. Nothing was recorded — an organiser needs to decide.',
        recordedSide: pre.recordedSide,
        derivedSide: pre.derivedSide,
      };
    }

    const done = await invokeController<{ error?: string; code?: string }>(completeMatch, {
      userId: scorerId,
      params: { id: matchId },
      headers: { 'x-device-id': deviceId },
      body: {
        winner_team_id: op.r.w,
        // F093: a winner named by side (typed-in names) isn't a draw; and how it ended rides along.
        is_draw: op.r.w === null && !op.r.c?.side,
        ...completeFieldsOf(op.r.c),
        idempotent: true,
        ...(op.r.summary ? { score_summary: op.r.summary } : {}),
      },
    });
    if (done.status >= 400) {
      // N-R7-S155: the completion's own refusal, not a dispute (that was decided above).
      return {
        status: 'refused',
        message: done.body?.error ?? 'The server would not accept this result.',
        httpStatus: done.status >= 500 ? 500 : done.status,
        code: done.body?.code,
      };
    }
  }

  // Now ask the other question: does the play agree with what was just recorded?
  const verdict = await checkAndRecordDiscrepancy(matchId, 'result_op');
  if (verdict.disagrees) {
    return {
      status: 'disagrees',
      message: 'This result does not match the ball-by-ball on the server. Nothing was overwritten — an organiser needs to decide.',
      recordedSide: verdict.recordedSide,
      derivedSide: verdict.derivedSide,
    };
  }
  return { status: wasTerminal ? 'already' : 'uploaded' };
}

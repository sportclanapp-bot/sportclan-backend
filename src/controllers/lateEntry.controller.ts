/**
 * R1 phone run F-R1-16 (RL-008) · a late team after the draw, before any match is played: the organiser adds it and the
 * draw is made again with it, in one step. The old fixtures go the way "Make the draw again" takes them (soft-deleted,
 * everyone entered told); the new draw includes the team. Before, Add team closed once the draw was made and "Make the
 * draw again" drew at once, so there was no moment to add a late team.
 * The team is checked first (as Add team checks it, the draw aside): a team that can't enter changes nothing.
 * BD-2 (badminton, AD-27, 2 Dec 2026): a singles / doubles event's late player or pair comes as { user_ids }: checked as
 * the organiser's add (one entry per event, the event limit, category, full, blocks — the draw aside); fitted in (a
 * hidden entry made first, taken back if the fit is refused) or, mode 'redraw', entered and the draw made again.
 */
import { Request, Response } from 'express';
import { invokeController } from '../utils/invokeController';
import { isUuid } from '../utils/uuid';
import { isTournamentOrganiser } from '../utils/tournamentAuth';
import { supabase } from '../utils/supabase';
import { redraw } from './redraw.controller';
import { directAddTeam, entryCheck, entryInviteInstead, fitLateTeam, generateFixtures } from './tournaments.controller';
import { CODE_BUSY } from '../utils/uniqueCode';
import { addPlayersEntry, closePairInvites, isConfirmFit, loadTournament as loadPairTournament, makeEntryTeam, playersRefusal } from './pairEntries.controller';
import { askToConfirmFit } from '../utils/eligibilityLock';
import { isBlockedBetween } from '../utils/blocks';

// POST /tournaments/:id/late-entry { team_id }
export async function lateEntry(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const id = String(req.params.id);
    const teamId = (req.body ?? {}).team_id;
    if (!isUuid(id)) return res.status(404).json({ error: 'Tournament not found' });
    const { data: t } = await supabase.from('tournaments').select('id, fixtures_generated, entry_kind').eq('id', id).maybeSingle();
    if (!t) return res.status(404).json({ error: 'Tournament not found' });
    const kind = (t as { entry_kind?: string | null }).entry_kind;
    if (kind !== 'singles' && kind !== 'doubles' && (typeof teamId !== 'string' || !isUuid(teamId))) return res.status(400).json({ error: 'Pick a team to add.', code: 'BAD_TEAM' });
    const who = kind === 'doubles' ? 'pair' : kind === 'singles' ? 'player' : 'team'; // review SF-4
    if (!(await isTournamentOrganiser(id, userId))) return res.status(403).json({ error: `Only the organiser can add a late ${who}.` });
    if (!(t as { fixtures_generated?: boolean | null }).fixtures_generated) return res.status(409).json({ error: `There’s no draw yet — add the ${who} on Entries.`, code: 'NOT_DRAWN' });
    if (kind === 'singles' || kind === 'doubles') return latePlayers(req, res, id, userId, kind);
    // the team first: one that can't enter changes nothing
    const check = await invokeController<{ teams?: Array<{ ok: boolean; reason?: string | null; code?: string | null }> }>(entryCheck, { userId, params: { id }, body: { team_ids: [teamId], as: 'organiser', late: true } });
    const verdict = check.body?.teams?.[0];
    if (check.status !== 200 || !verdict) return res.status(check.status === 200 ? 500 : check.status).json(check.body ?? { error: 'Couldn’t check the team.' });
    if (!verdict.ok) return res.status(409).json({ error: verdict.reason ?? 'This team can’t be added.', code: verdict.code ?? 'CANT_ENTER' });
    // Phase 5 security SEC-W-8: a team the organiser doesn't run comes in late only when its captain accepts
    const askCaptain = await entryInviteInstead(req, id, String(teamId), userId, { late: true, mode: (req.body ?? {}).mode === 'redraw' ? 'redraw' : 'fit' });
    if (askCaptain) return res.status(askCaptain.status).json(askCaptain.body);
    // AD-18 changed (Dipak, 2 Dec 2026): fitted in without remaking the draw, unless the organiser chose to make it again
    if ((req.body ?? {}).mode !== 'redraw') {
      const fit = await fitLateTeam(id, teamId, userId);
      return res.status(fit.status).json(fit.body);
    }
    // clear the draw (refused once a match has started — then nothing changed)
    const cleared = await invokeController(redraw, { userId, params: { id } });
    if (cleared.status !== 200) return res.status(cleared.status).json(cleared.body);
    const added = await invokeController<{ entry?: unknown; error?: string }>(directAddTeam, { userId, params: { id }, body: { team_id: teamId }, internal: (req as { internal?: Record<string, unknown> }).internal }); // SEC-W-8: an accepted invite replays
    if (added.status !== 200) {
      // the draw is made again without it, as it was before
      const back = await invokeController(generateFixtures, { userId, params: { id } });
      return res.status(added.status).json({ ...(added.body as object), redrawn: back.status === 200 });
    }
    const drawn = await invokeController<{ error?: string }>(generateFixtures, { userId, params: { id } });
    if (drawn.status !== 200) return res.json({ entry: added.body?.entry ?? null, drawn: false, error: drawn.body?.error ?? 'The new draw wasn’t made. Tap Generate fixtures.' });
    return res.json({ entry: added.body?.entry ?? null, drawn: true });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

/** BD-2 · a singles / doubles event's late player or pair ({ user_ids }), after the draw and before any match. */
async function latePlayers(req: Request, res: Response, id: string, userId: string, kind: 'singles' | 'doubles') {
  const ids = Array.isArray((req.body ?? {}).user_ids) ? ((req.body.user_ids as unknown[]).filter((x): x is string => typeof x === 'string' && isUuid(x))) : [];
  if (ids.length === 0) return res.status(400).json({ error: kind === 'doubles' ? 'Pick the late pair.' : 'Pick the late player.', code: 'BAD_PLAYERS' });
  for (const pid of ids) {
    if (pid !== userId && (await isBlockedBetween(userId, pid))) return res.status(403).json({ error: 'You can’t add this player.', code: 'BLOCKED' });
  }
  const pt = await loadPairTournament(id);
  if (!pt) return res.status(404).json({ error: 'Tournament not found' });
  // the players first: ones who can't enter change nothing
  const bad = await playersRefusal(pt, ids, { asOrganiser: true, organiser: userId, actor: userId, late: true, viewer: userId });
  if (bad && isConfirmFit(bad)) {
    // SEC-W-3b (audit B1): a private birth date isn't the organiser's to read — those players confirm they fit first
    const notAsked = await askToConfirmFit(pt, bad.body.confirm_user_ids ?? [], userId, undefined, bad.body.confirm_pair ?? null); // SEC-W-3c: this pair
    if (notAsked) return res.status(notAsked.status).json(notAsked.body); // F-1e
    return res.status(409).json({ ...bad.body, error: `${bad.body.error} Add them late again once they have.` });
  }
  if (bad) return res.status(bad.status).json(bad.body);
  if ((req.body ?? {}).mode === 'redraw') {
    const cleared = await invokeController(redraw, { userId, params: { id } });
    if (cleared.status !== 200) return res.status(cleared.status).json(cleared.body);
    const added = await invokeController<{ entry?: unknown; error?: string }>(addPlayersEntry, { userId, params: { id }, body: { user_ids: ids } });
    if (added.status !== 200) {
      const back = await invokeController(generateFixtures, { userId, params: { id } });
      return res.status(added.status).json({ ...(added.body as object), redrawn: back.status === 200 });
    }
    const drawn = await invokeController<{ error?: string }>(generateFixtures, { userId, params: { id } });
    if (drawn.status !== 200) return res.json({ entry: added.body?.entry ?? null, drawn: false, error: drawn.body?.error ?? 'The new draw wasn’t made. Tap Generate fixtures.' });
    return res.json({ entry: added.body?.entry ?? null, drawn: true });
  }
  const made = await makeEntryTeam(pt, ids, userId);
  if (!made.team) return made.busy ? res.status(503).json(CODE_BUSY) : res.status(500).json({ error: made.error ?? 'Couldn’t make the entry.' });
  let fit: { status: number; body: Record<string, unknown> } | null = null;
  try { fit = await fitLateTeam(id, made.team.id, userId); } finally {
    // refused (no bye, no room, the draw started meanwhile) — or it failed outright: the hidden entry made for it is taken back
    if (!fit || fit.status !== 200) await supabase.from('teams').update({ deleted_at: new Date().toISOString() }).eq('id', made.team.id);
  }
  if (fit.status === 200) await closePairInvites(id, ids); // review SF-3: they're in — their other partner invites close
  return res.status(fit.status).json(fit.body);
}

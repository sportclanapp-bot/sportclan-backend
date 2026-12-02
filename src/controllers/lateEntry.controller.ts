/**
 * R1 phone run F-R1-16 (RL-008) · a late team after the draw, before any match is played: the organiser adds it and the
 * draw is made again with it, in one step. The old fixtures go the way "Make the draw again" takes them (soft-deleted,
 * everyone entered told); the new draw includes the team. Before, Add team closed once the draw was made and "Make the
 * draw again" drew at once, so there was no moment to add a late team.
 * The team is checked first (as Add team checks it, the draw aside): a team that can't enter changes nothing.
 */
import { Request, Response } from 'express';
import { invokeController } from '../utils/invokeController';
import { isUuid } from '../utils/uuid';
import { isTournamentOrganiser } from '../utils/tournamentAuth';
import { supabase } from '../utils/supabase';
import { redraw } from './redraw.controller';
import { directAddTeam, entryCheck, fitLateTeam, generateFixtures } from './tournaments.controller';

// POST /tournaments/:id/late-entry { team_id }
export async function lateEntry(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const id = String(req.params.id);
    const teamId = (req.body ?? {}).team_id;
    if (!isUuid(id)) return res.status(404).json({ error: 'Tournament not found' });
    if (typeof teamId !== 'string' || !isUuid(teamId)) return res.status(400).json({ error: 'Pick a team to add.', code: 'BAD_TEAM' });
    const { data: t } = await supabase.from('tournaments').select('id, fixtures_generated').eq('id', id).maybeSingle();
    if (!t) return res.status(404).json({ error: 'Tournament not found' });
    if (!(await isTournamentOrganiser(id, userId))) return res.status(403).json({ error: 'Only the organiser can add a late team.' });
    if (!(t as { fixtures_generated?: boolean | null }).fixtures_generated) return res.status(409).json({ error: 'There’s no draw yet — add the team on Entries.', code: 'NOT_DRAWN' });
    // the team first: one that can't enter changes nothing
    const check = await invokeController<{ teams?: Array<{ ok: boolean; reason?: string | null; code?: string | null }> }>(entryCheck, { userId, params: { id }, body: { team_ids: [teamId], as: 'organiser', late: true } });
    const verdict = check.body?.teams?.[0];
    if (check.status !== 200 || !verdict) return res.status(check.status === 200 ? 500 : check.status).json(check.body ?? { error: 'Couldn’t check the team.' });
    if (!verdict.ok) return res.status(409).json({ error: verdict.reason ?? 'This team can’t be added.', code: verdict.code ?? 'CANT_ENTER' });
    // AD-18 changed (Dipak, 2 Dec 2026): fitted in without remaking the draw, unless the organiser chose to make it again
    if ((req.body ?? {}).mode !== 'redraw') {
      const fit = await fitLateTeam(id, teamId, userId);
      return res.status(fit.status).json(fit.body);
    }
    // clear the draw (refused once a match has started — then nothing changed)
    const cleared = await invokeController(redraw, { userId, params: { id } });
    if (cleared.status !== 200) return res.status(cleared.status).json(cleared.body);
    const added = await invokeController<{ entry?: unknown; error?: string }>(directAddTeam, { userId, params: { id }, body: { team_id: teamId } });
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

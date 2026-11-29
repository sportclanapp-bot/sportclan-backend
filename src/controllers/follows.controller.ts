/**
 * E64-023 · follow a tournament or a team (the 🔔 Follow a match has, one level up).
 *   POST   /tournaments/:id/follow   → { is_following: true,  follower_count }
 *   DELETE /tournaments/:id/follow   → { is_following: false, follower_count }
 *   POST   /teams/:id/follow         → same (not a disbanded team; a private one for its members only)
 *   DELETE /teams/:id/follow         → same (always allowed — even a disbanded team can be unfollowed)
 * Whether the viewer follows comes with GET /tournaments/:id and GET /teams/:id.
 * Before migration 178 the server answers 503 FOLLOW_UNAVAILABLE ("not available yet").
 */
import { Request, Response } from 'express';
import { supabase } from '../utils/supabase';
import { isUuid } from '../utils/uuid';
import { setFollow, type FollowKind } from '../utils/follows';
import { teamGone } from '../utils/teamVisibility';

export const FOLLOW_UNAVAILABLE = { error: 'Following isn’t available yet. Try again later.', code: 'FOLLOW_UNAVAILABLE' } as const;

async function answer(res: Response, kind: FollowKind, id: string, userId: string, on: boolean) {
  const r = await setFollow(kind, id, userId, on);
  if (r.ok) return res.json(r.state);
  if (r.missing) return res.status(503).json(FOLLOW_UNAVAILABLE);
  return res.status(500).json({ error: on ? 'Couldn’t follow. Try again.' : 'Couldn’t stop following. Try again.' });
}

async function tournamentFollow(req: Request, res: Response, on: boolean) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const id = String(req.params.id);
    if (!isUuid(id)) return res.status(404).json({ error: 'Tournament not found' });
    const { data: t } = await supabase.from('tournaments').select('id').eq('id', id).maybeSingle();
    if (!t) return res.status(404).json({ error: 'Tournament not found' });
    return await answer(res, 'tournament', id, userId, on);
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

async function teamFollow(req: Request, res: Response, on: boolean) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const id = String(req.params.id);
    if (!isUuid(id)) return res.status(404).json({ error: 'Team not found' });
    const { data: team } = await supabase.from('teams').select('id, is_public, deleted_at, deleted_reason').eq('id', id).maybeSingle();
    if (!team) return res.status(404).json({ error: 'Team not found' });
    const row = team as { is_public?: boolean | null; deleted_at?: string | null; deleted_reason?: string | null };
    if (on) {
      // A disbanded team has nothing more to follow; a private one is only seen by its members.
      if (row.deleted_at) return res.status(410).json(teamGone(row));
      if (row.is_public === false) {
        const { data: me } = await supabase.from('team_members').select('id').eq('team_id', id).eq('user_id', userId).maybeSingle();
        if (!me) return res.status(403).json({ error: 'This team is private' });
      }
    }
    return await answer(res, 'team', id, userId, on);
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

export const followTournament = (req: Request, res: Response) => tournamentFollow(req, res, true);
export const unfollowTournament = (req: Request, res: Response) => tournamentFollow(req, res, false);
export const followTeam = (req: Request, res: Response) => teamFollow(req, res, true);
export const unfollowTeam = (req: Request, res: Response) => teamFollow(req, res, false);

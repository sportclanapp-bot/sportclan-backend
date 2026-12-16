/**
 * Badminton 7.13 (Oct 2026) · re-draw: until a match has started, the organiser
 * can clear the draw and make it again (a late entry, a withdrawal, a wrong
 * seed). The fixtures are deleted — none has a score — and the tournament is
 * ready for "Generate fixtures" again; everyone entered is told. A knockout's
 * bye, or a Swiss bye, doesn't count as started. Sport-neutral.
 */
import { deleteMatching } from '../utils/softDelete';
import { allRows, selectAllIn } from '../utils/selectAll';
import { Request, Response } from 'express';
import { supabase } from '../utils/supabase';
import { writeSettings } from '../utils/settingsKeys';
import { isUuid } from '../utils/uuid';
import { isTournamentOrganiser } from '../utils/tournamentAuth';
import { notifyUsers } from '../utils/notify';
import { logChange } from '../utils/tournamentChanges';
import { refreshParentOf } from '../utils/tournamentEvents';

type M = { id: string; status: string; team_a_id: string | null; team_b_id: string | null; team_a_name: string | null; team_b_name: string | null; score_summary: unknown; voided_at: string | null };

/**
 * A bye: one side only, decided without being played. F121 (launch test plan): or a row with NO team
 * on either side — a double-elimination back-draw 'BYE v BYE' is set to cancelled when the draw is
 * made; nobody can have played it, but it counted as started and the draw could never be made again.
 */
export function isBye(m: M): boolean {
  if (!m.team_a_id && !m.team_b_id) return m.status === 'cancelled' || (m.team_a_name === 'BYE' && m.team_b_name === 'BYE');
  return (!!m.team_a_id !== !!m.team_b_id) && (m.team_a_name === 'BYE' || m.team_b_name === 'BYE' || m.status === 'completed');
}

/** Pure: has any match been played or begun? (A bye hasn't.) */
export function drawStarted(matches: M[]): boolean {
  return matches.some((m) => !isBye(m) && (m.status !== 'scheduled' || (m.score_summary != null && JSON.stringify(m.score_summary) !== '{}') || !!m.voided_at));
}

// POST /tournaments/:id/redraw
export async function redraw(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const id = String(req.params.id);
    if (!isUuid(id)) return res.status(404).json({ error: 'Tournament not found' });
    const { data: t } = await supabase.from('tournaments').select('id, name, status, fixtures_generated, is_parent, parent_id, settings').eq('id', id).maybeSingle();
    if (!t) return res.status(404).json({ error: 'Tournament not found' });
    const row = t as { id: string; name: string | null; status: string; fixtures_generated: boolean | null; is_parent?: boolean | null; parent_id?: string | null; settings?: Record<string, unknown> | null };
    if (!(await isTournamentOrganiser(id, userId))) return res.status(403).json({ error: 'Only the organiser can make the draw again.' });
    if (row.is_parent) return res.status(400).json({ error: 'Each event has its own draw — make it again on the event.', code: 'REDRAW_AN_EVENT' });
    if (row.status === 'completed' || row.status === 'cancelled') return res.status(409).json({ error: 'This tournament is over.', code: 'TOURNAMENT_OVER' });
    if (!row.fixtures_generated) return res.status(409).json({ error: 'There’s no draw yet.', code: 'NOT_DRAWN' });
    const ms = await allRows(() => supabase.from('matches')
      .select('id, status, team_a_id, team_b_id, team_a_name, team_b_name, score_summary, voided_at')
      .eq('tournament_id', id));
    const matches = (ms ?? []) as M[];
    if (drawStarted(matches)) {
      return res.status(409).json({ error: 'A match has started, so the draw can’t be made again. Edit a fixture instead.', code: 'DRAW_STARTED' });
    }
    if (matches.length) {
      const { error } = await deleteMatching('matches', (q) => q.in('id', matches.map((m) => m.id)), userId, 'unplayed fixture replaced by a redraw'); // audit #25
      if (error) return res.status(409).json({ error: 'The draw couldn’t be cleared. Edit the fixtures instead.', code: 'REDRAW_FAILED' });
    }
    // Ready for "Generate fixtures": the flag down; a random draw's seeds go (it writes new ones).
    // E64 final L3 FC-S2: made on the settings as stored when written (another write's keys kept).
    const unpaired = (cur: Record<string, unknown>) => {
      const next = { ...cur };
      const swiss = next.swiss as { rounds?: number; paired?: number; draft?: unknown } | undefined;
      if (swiss && swiss.paired) next.swiss = { ...swiss, paired: 0 };
      // CH-020 (a): a checked Swiss's round 1 waiting unpublished goes with the draw (the new draw drafts it again).
      if (swiss && swiss.draft) { const { draft: _d, ...rest } = next.swiss as Record<string, unknown>; void _d; next.swiss = rest; }
      return next;
    };
    const w = await writeSettings(id, (cur) => unpaired(cur as Record<string, unknown>) as never, { columns: { fixtures_generated: false, status: 'upcoming', updated_at: new Date().toISOString() } });
    const settings = (w.ok ? w.settings : unpaired({ ...(row.settings ?? {}) })) as Record<string, unknown>;
    if (settings.seeding === 'random' || settings.seeding === 'rating') await supabase.from('tournament_entries').update({ seed: null }).eq('tournament_id', id);
    if (row.parent_id) await refreshParentOf(id);
    // audit A7 (P2C-8 B): every fixture replaced is a fixture change — in the history for everyone
    if (matches.length) await logChange({ tournament_id: id, kind: 'draw_remade', actor_id: userId, before: { count: matches.length } }); // the new draw follows (Generate fixtures)
    // Everyone entered hears it once — when there was a draw to see (CH-020 (a): an unpublished round 1 showed nobody anything).
    const unpublished = !matches.length && !!(row.settings?.swiss as { draft?: unknown } | undefined)?.draft;
    if (!unpublished) try {
      const ents = await allRows(() => supabase.from('tournament_entries').select('team_id').eq('tournament_id', id).eq('status', 'approved'));
      const teamIds = [...new Set(((ents ?? []) as Array<{ team_id: string | null }>).map((e) => e.team_id).filter(Boolean))] as string[];
      if (teamIds.length) {
        const mem = await selectAllIn(teamIds, (c, f, to) => supabase.from('team_members').select('user_id').in('team_id', c).order('id').range(f, to));
        const ids = [...new Set(((mem ?? []) as Array<{ user_id: string }>).map((m) => m.user_id))].filter((u) => u !== userId);
        if (ids.length) {
          await notifyUsers(ids, {
            type: 'tournament_updated', title: 'New draw coming',
            body: `${row.name ?? 'Your tournament'}: the organiser is making the draw again — your matches will change.`,
            data: { tournamentId: id },
          }, { actorId: userId });
        }
      }
    } catch { /* best-effort */ }
    return res.json({ removed: matches.length });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

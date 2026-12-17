/**
 * A real knockout bracket match: a knockout tournament, or the knockout stage of
 * groups → knockout (round > 0, no group label). League / round-robin fixtures
 * carry round 1 too but may tie. Keyed on the tournament FORMAT (SC-257/258).
 * Moved here from matches.controller (cricket gap 9) so scoring can ask it too.
 */
import { supabase } from './supabase';
import { mustRead } from './mustRead'; // board audit round 2 (class sweep): a failed read is never "not a knockout"
import { TIED_MATCH_FORMATS } from './tournamentSettings'; // P2C-27

export async function isKnockoutBracketMatch(match: {
  tournament_id: string | null; round: number | null; group_label: string | null;
  id?: string | null; bracket?: string | null;
}): Promise<boolean> {
  if (!match.tournament_id || match.round == null || match.round <= 0 || match.group_label) return false;
  const t = await mustRead(supabase
    .from('tournaments').select('format').eq('id', match.tournament_id).maybeSingle(), 'the tournament\u2019s format');
  const fmt = (t as any)?.format;
  if (fmt === 'knockout' || fmt === 'groups_knockout') return true;
  // Audit #55: the knockout after a Swiss (bracket 'ko', CR9) is a knockout
  // too — a level or abandoned match there needs a winner, and a shoot-out,
  // super over or chess tie-break may settle it.
  // Re-audit R3-7 (3 Dec 2026): so are a league's IPL play-offs (P2C-13: Q1, the Eliminator, Q2 and the Final, drawn
  // as bracket 'ko') — a tied Q1 is settled by a super over, not left level.
  if (fmt === 'swiss' || fmt === 'league' || fmt === 'round_robin') {
    let bracket = match.bracket;
    if (bracket === undefined && match.id) {
      const row = await mustRead(supabase.from('matches').select('bracket').eq('id', match.id).maybeSingle(), 'the match\u2019s stage');
      bracket = (row as { bracket?: string | null } | null)?.bracket ?? null;
    }
    return bracket === 'ko';
  }
  return false;
}

/**
 * P2C-27 (Dipak, 3 Dec 2026: A) · may a super over decide this (cricket) match when it ends level? A knockout match
 * always ('knockout'); a league / round robin / group match when its tournament says a tied match goes to a super
 * over (settings.tiedMatch 'super_over': 'league'); else null — the tie stands (each side gets the tie points).
 * The caller checks the sport.
 */
export async function superOverDecides(match: {
  tournament_id: string | null; round: number | null; group_label: string | null;
  id?: string | null; bracket?: string | null;
}, knockout?: boolean): Promise<'knockout' | 'league' | null> {
  if (knockout ?? await isKnockoutBracketMatch(match)) return 'knockout'; // the caller's answer when it has one
  if (!match.tournament_id) return null;
  const t = await mustRead(supabase.from('tournaments').select('format, settings').eq('id', match.tournament_id).maybeSingle(), 'the tied-match rule');
  const row = t as { format?: string | null; settings?: { tiedMatch?: unknown } | null } | null;
  return row && TIED_MATCH_FORMATS.has(String(row.format ?? '')) && row.settings?.tiedMatch === 'super_over' ? 'league' : null;
}

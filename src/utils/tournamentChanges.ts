/**
 * P2C-8 (Dipak, 1 Dec 2026: B) · a tournament's change history: every change to results and fixtures is listed for
 * everyone; the rest (settings, questions) for the organisers. One row per change in tournament_changes (migration
 * 180). Best effort: a missing table never stops the change itself.
 */
import { supabase } from './supabase';
import { sideTexts } from './matchNames';

export type ChangeKind =
  | 'result_correction' | 'result_question' | 'match_voided' | 'match_restored' | 'fixture_changed' | 'running_late'
  | 'points_adjust' | 'points_adjust_removed' | 'team_replaced' | 'team_withdrawn' | 'settings_changed'
  | 'fixtures_moved' | 'tournament_postponed' | 'handover';

/** Result and fixture changes — everyone sees them (P2C-8 B). */
export const PUBLIC_KINDS: ReadonlySet<ChangeKind> = new Set<ChangeKind>([
  'result_correction', 'match_voided', 'match_restored', 'fixture_changed', 'running_late', 'points_adjust',
  'points_adjust_removed', 'team_replaced', 'team_withdrawn', 'fixtures_moved', 'tournament_postponed',
]);

export async function logChange(row: {
  tournament_id: string; kind: ChangeKind; actor_id?: string | null; match_id?: string | null; reason?: string | null;
  before?: unknown; after?: unknown; public?: boolean;
}): Promise<void> {
  try {
    await supabase.from('tournament_changes').insert({
      tournament_id: row.tournament_id, match_id: row.match_id ?? null, kind: row.kind, actor_id: row.actor_id ?? null,
      reason: row.reason ?? null, before: row.before ?? null, after: row.after ?? null,
      public: row.public ?? PUBLIC_KINDS.has(row.kind), closed_at: new Date().toISOString(),
    });
  } catch { /* the history is best effort */ }
}

type Row = { kind: string; reason: string | null; before: any; after: any; closed_at: string | null; outcome: string | null; match_id: string | null };
type Names = { match: (id: string | null) => { team_a_name?: string | null; team_b_name?: string | null } | null; team: (id: string | null | undefined) => string };

const IST = (iso: unknown) => {
  const t = Date.parse(String(iso ?? ''));
  if (!Number.isFinite(t)) return 'no time';
  return new Date(t).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
};
const pts = (n: number) => `${n > 0 ? '+' : '−'}${Math.abs(n)} point${Math.abs(n) === 1 ? '' : 's'}`;

/** One line per change, in words (the server's, so every app version says the same). */
export function changeText(r: Row, n: Names): string {
  const m = n.match(r.match_id);
  const vs = m ? (() => { const s = sideTexts({ a: m.team_a_name?.trim() || null, b: m.team_b_name?.trim() || null }); return `${s.A} v ${s.B}`; })() : 'A match';
  const why = r.reason ? ` (“${r.reason}”)` : '';
  switch (r.kind) {
    case 'result_correction':
      if (!r.closed_at) return `${vs}: result being corrected${why}`;
      if (r.outcome === 'cancelled') return `${vs}: a correction was cancelled — the result stands${why}`;
      return `${vs}: result corrected — now ${r.after?.result ?? 'changed'}${why}`;
    case 'result_question':
      return `${vs}: result questioned by ${n.team(r.before?.team_id)}${why}${r.closed_at ? ` — decided: ${({ stands: 'the result stands', correct: 'corrected', replay: 'replay' } as Record<string, string>)[r.outcome ?? ''] ?? 'closed'}` : ' — open'}`;
    case 'match_voided': return `${vs}: voided${why}`;
    case 'match_restored': return `${vs}: restored (counts again)`;
    case 'fixture_changed': {
      const b = r.before ?? {}; const a = r.after ?? {};
      const parts: string[] = [];
      if ('scheduled_at' in a && a.scheduled_at !== b.scheduled_at) parts.push(`${IST(b.scheduled_at)} → ${IST(a.scheduled_at)}`);
      if ('ground_label' in a && a.ground_label !== b.ground_label) parts.push(`${b.ground_label ?? 'no ground'} → ${a.ground_label ?? 'no ground'}`);
      if ('team_a_name' in a && (a.team_a_name !== b.team_a_name || a.team_b_name !== b.team_b_name)) parts.push(`teams ${b.team_a_name ?? 'TBD'} v ${b.team_b_name ?? 'TBD'} → ${a.team_a_name ?? 'TBD'} v ${a.team_b_name ?? 'TBD'}`);
      if ('winner_team_id' in a && a.winner_team_id !== b.winner_team_id) parts.push(a.winner_team_id ? `result set: ${n.team(a.winner_team_id)} won` : 'result cleared');
      return `${vs}: ${parts.join(' · ') || 'changed'}${why}`;
    }
    case 'running_late': return `${r.after?.count ?? 'The'} match${r.after?.count === 1 ? '' : 'es'} moved ${r.after?.minutes ?? '?'} min later (running late)${why}`;
    case 'points_adjust': return `${n.team(r.after?.team_id)}: ${pts(Number(r.after?.points ?? 0))}${why}`;
    case 'points_adjust_removed': return `${n.team(r.before?.team_id)}: the ${pts(Number(r.before?.points ?? 0))} adjustment was taken off${r.before?.reason ? ` (“${r.before.reason}”)` : ''}`;
    case 'team_replaced': return `${n.team(r.after?.in)} took ${n.team(r.before?.out)}’s place (${r.after?.fixtures ?? '?'} match${r.after?.fixtures === 1 ? '' : 'es'} to play)`;
    case 'team_withdrawn': return `${n.team(r.after?.team_id)} withdrew${why}`;
    case 'settings_changed': return `Settings changed: ${(Array.isArray(r.after?.keys) ? r.after.keys : []).join(', ') || 'rules'}`;
    case 'fixtures_moved': return `${r.after?.count ?? 'Some'} match${r.after?.count === 1 ? '' : 'es'} moved${r.after?.from ? ` from ${r.after.from}` : ''}${r.after?.to ? ` to ${r.after.to}` : ''}${why}`;
    case 'tournament_postponed': return `Tournament postponed by ${r.after?.days ?? '?'} day${r.after?.days === 1 ? '' : 's'}${why}`;
    case 'handover':
      if (!r.closed_at) return 'Handover offered — waiting for an answer';
      if (r.outcome === 'accepted') return `Tournament handed over to ${r.after?.to_name ?? 'a new organiser'}`;
      if (r.outcome === 'declined') return `${r.after?.to_name ?? 'The person asked'} declined to take the tournament over`;
      return 'A handover was taken back';
    default: return 'Changed';
  }
}

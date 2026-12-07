/**
 * P2C-8 (Dipak, 1 Dec 2026: B) · a tournament's change history: every change to results and fixtures is listed for
 * everyone; the rest (settings, questions) for the organisers. One row per change in tournament_changes (migration
 * 180). Best effort: a missing table never stops the change itself.
 */
import { supabase } from './supabase';
import { sideTexts } from './matchNames';
import { plural } from './plural';
import { tiebreakLabel, tiebreakToken } from './tournamentSettings';

export type ChangeKind =
  | 'result_correction' | 'result_question' | 'match_voided' | 'match_restored' | 'fixture_changed' | 'running_late'
  | 'points_adjust' | 'points_adjust_removed' | 'team_replaced' | 'team_withdrawn' | 'settings_changed'
  | 'fixtures_moved' | 'tournament_postponed' | 'handover'
  // R1 phone run F-R1-18 (P2C-8: every change to entries, settings, officials and awards — organisers only)
  | 'entry_added' | 'entry_answered' | 'entry_fee' | 'official_changed' | 'awards_changed'
  // audit A7 (P2C-8 B): the draw made again replaces every fixture — a fixture change everyone sees
  | 'draw_remade'
  // AD-18 changed (Dipak, 2 Dec 2026): a late team fitted in without remaking the draw
  | 'late_team_fitted'
  // FB-6 A (Dipak, 4 Dec 2026): a ban lifted or reduced by the organiser, and that undone — everyone sees them
  | 'ban_lifted' | 'ban_reduced' | 'ban_change_removed';

/** Result and fixture changes — everyone sees them (P2C-8 B). */
export const PUBLIC_KINDS: ReadonlySet<ChangeKind> = new Set<ChangeKind>([
  'result_correction', 'match_voided', 'match_restored', 'fixture_changed', 'running_late', 'points_adjust',
  'points_adjust_removed', 'team_replaced', 'team_withdrawn', 'fixtures_moved', 'tournament_postponed', 'draw_remade', 'late_team_fitted',
  'ban_lifted', 'ban_reduced', 'ban_change_removed',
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
type Names = {
  match: (id: string | null) => { team_a_name?: string | null; team_b_name?: string | null } | null; team: (id: string | null | undefined) => string;
  /** BD-12 review: the tournament's sport, so a tie-break order reads in its words ("Game difference", "Goal difference"). */
  sport?: string | null;
};

const IST = (iso: unknown) => {
  const t = Date.parse(String(iso ?? ''));
  if (!Number.isFinite(t)) return 'no time';
  return new Date(t).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
};
const banLen = (n: unknown) => { const k = Number(n); return Number.isFinite(k) ? `${k} match${k === 1 ? '' : 'es'}` : 'some matches'; }; // FB-6
const pts = (n: number) => `${n > 0 ? '+' : '−'}${Math.abs(n)} point${Math.abs(n) === 1 ? '' : 's'}`;

const SETTING_LABELS: Record<string, string> = { name: 'name', venue: 'venue', start_date: 'start', end_date: 'end', max_teams: 'max teams', entry_fee: 'entry fee', ground_count: 'grounds', ground_names: 'ground names', daily_start_time: 'day start', daily_end_time: 'day end', match_duration_minutes: 'match length', buffer_minutes: 'buffer', registration_deadline: 'entries close', tiebreaker_rules: 'tie-breaks', match_rules: 'match rules', points: 'points', playDays: 'plays on', withdrawnResults: 'withdrawals', upi: 'UPI', sponsor_name: 'sponsor',
  // F-R1-26: the keys inside `settings` too — the history showed "graceMinutes none → 15"
  graceMinutes: 'grace time (min)', restMinutes: 'rest between matches (min)', minPlayers: 'fewest players', thirdPlace: 'third-place match', playoffs: 'play-offs',
  tieFallback: 'tie decider', tiedMatch: 'tied league match', walkoverScore: 'walkover score', separateClubs: 'keep clubs apart', discipline: 'bans', waitlist: 'waitlist', squad: 'squads', entry: 'entries',
  doubleElim: 'double elimination', category: 'category', swiss: 'Swiss rounds', box: 'box league', ladder: 'ladder',
  // audit A7: the stream link (P2C-19) — the tournament's, or one match's
  watch: 'Watch live link', watch_match: 'Watch live link' };
/** A key with no label still reads as words ("someNewKey" → "some new key"), never as code. */
const settingLabel = (k: string) => SETTING_LABELS[k] ?? k.replace(/_/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
/** A setting's value in a few characters for the history line. */
export function shortValue(v: unknown): string {
  if (v == null || v === '') return 'none';
  if (typeof v === 'string') {
    // audit A7 review: a link keeps its host and its end (two club videos share a long start)
    const link = /^https?:\/\//i.test(v) ? v.replace(/^https?:\/\/(www\.)?/i, '') : null;
    if (link) {
      if (link.length <= 40) return link;
      const parts = link.split('/').filter(Boolean); const host = parts[0]!.slice(0, 22); const last = parts.length > 1 ? parts[parts.length - 1]! : '';
      return `${host}…/${last.length > 18 ? `…${last.slice(-17)}` : last}`;
    }
    return v.length > 40 ? `${v.slice(0, 39)}…` : v;
  }
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  const j = JSON.stringify(v);
  return j.length > 60 ? `${j.slice(0, 59)}…` : j;
}

/** P2C-27: a tied league match in words — "a tie" (nothing stored) or "a super over". */
const tiedWords = (v: unknown) => (v === 'super_over' ? 'a super over' : 'a tie');
/** BD-12 review: a tie-break order in words ("Head-to-head (when two are level), Game difference, …"), never as codes. */
function tiebreakWords(v: unknown, sport: string | null | undefined): string {
  if (!Array.isArray(v) || v.length === 0) return 'the standard';
  return v.map((x) => { const t = tiebreakToken(x); return t ? tiebreakLabel(sport, t) : String(x); }).join(', ');
}
/** A4/D2 review: the UPI details in words, never as code ("ab@ybl · QR", "QR only", "none"). */
function upiWords(v: unknown): string {
  const u = (v && typeof v === 'object' ? v : null) as { vpa?: string | null; payee?: string | null; qr?: string | null } | null;
  if (!u || (!u.vpa && !u.qr)) return 'none';
  return [u.vpa ?? null, u.qr ? (u.vpa ? 'QR' : 'QR only') : null].filter(Boolean).join(' · ');
}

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
      return `${vs}: ${parts.join(' · ') || 'changed'}${why}${a.cause ? ` — after ${a.cause}` : ''}`; // audit A7: a knockout re-fill says why
    }
    case 'running_late': return `${r.after?.count ?? 'The'} match${r.after?.count === 1 ? '' : 'es'} moved ${r.after?.minutes ?? '?'} min later (running late)${why}`;
    case 'points_adjust': return `${n.team(r.after?.team_id)}: ${pts(Number(r.after?.points ?? 0))}${why}`;
    case 'points_adjust_removed': return `${n.team(r.before?.team_id)}: the ${pts(Number(r.before?.points ?? 0))} adjustment was taken off${r.before?.reason ? ` (“${r.before.reason}”)` : ''}`;
    case 'team_replaced': return `${n.team(r.after?.in)} took ${n.team(r.before?.out)}’s place (${r.after?.fixtures ?? '?'} match${r.after?.fixtures === 1 ? '' : 'es'} to play)`;
    case 'team_withdrawn': return `${n.team(r.after?.team_id)} withdrew${why}`;
    case 'ban_lifted': return `${r.after?.name ?? 'A player'} (${n.team(r.after?.team_id)}): ban lifted — was ${banLen(r.after?.length)} (${r.after?.ban_reason ?? 'cards'})${why}`;
    case 'ban_reduced': return `${r.after?.name ?? 'A player'} (${n.team(r.after?.team_id)}): ban reduced from ${banLen(r.after?.length)} to ${banLen(r.after?.matches)} (${r.after?.ban_reason ?? 'cards'})${why}`;
    case 'ban_change_removed': return `${r.before?.name ?? 'A player'} (${n.team(r.before?.team_id)}): the ban ${r.before?.kind === 'reduce' ? 'reduction' : 'lift'} was undone — the ban of ${banLen(r.before?.length)} stands again`;
    case 'settings_changed': {
      // F-R1-18: before → after for each (older rows carry the keys only)
      const ch = Array.isArray(r.after?.changes) ? (r.after.changes as Array<{ key: string; before: unknown; after: unknown }>) : null;
      if (ch?.length) return `${r.match_id && m ? `${vs}: ` : ''}Settings changed: ${ch.map((c) => (c.key === 'upi' ? `${settingLabel(c.key)} ${upiWords(c.before)} → ${upiWords(c.after)}` : c.key === 'tiedMatch' ? `${settingLabel(c.key)} ${tiedWords(c.before)} → ${tiedWords(c.after)}` : c.key === 'tiebreaker_rules' ? `${settingLabel(c.key)} ${tiebreakWords(c.before, n.sport)} → ${tiebreakWords(c.after, n.sport)}` : `${settingLabel(c.key)} ${shortValue(c.before)} → ${shortValue(c.after)}`)).join(' · ')}`;
      return `Settings changed: ${(Array.isArray(r.after?.keys) ? (r.after.keys as string[]).map(settingLabel) : []).join(', ') || 'rules'}`;
    }
    case 'entry_added': return `${n.team(r.after?.team_id)} ${r.after?.how === 'applied' ? 'applied' : r.after?.how === 'waitlist' ? 'joined the waitlist' : r.after?.how === 'open' ? 'entered' : 'added'}`;
    case 'entry_answered': return `${n.team(r.after?.team_id)}: entry ${r.before?.status ?? '—'} → ${r.after?.status ?? '—'}`;
    case 'entry_fee': return `${n.team(r.after?.team_id)}: fee ${r.after?.paid ? 'marked paid' : 'marked not paid'}${r.after?.note ? ` (${r.after.note})` : ''}`;
    case 'official_changed': {
      const role = r.after?.role ?? r.before?.role ?? 'official';
      const was = r.before?.name ?? null; const now = r.after?.name ?? null;
      return `${m ? `${vs}: ` : ''}${role} ${was ?? 'none'} → ${now ?? 'none'}`;
    }
    case 'awards_changed': {
      const b = Array.isArray(r.before?.awards) ? r.before.awards as string[] : []; const a = Array.isArray(r.after?.awards) ? r.after.awards as string[] : [];
      return `Awards changed: ${b.length ? b.join(', ') : 'none'} → ${a.length ? a.join(', ') : 'none'}`;
    }
    case 'fixtures_moved': return `${r.after?.count ?? 'Some'} match${r.after?.count === 1 ? '' : 'es'} moved${r.after?.from ? ` from ${r.after.from}` : ''}${r.after?.to ? ` to ${r.after.to}` : ''}${why}`;
    case 'draw_remade': return `The draw was cleared to be made again: ${typeof r.before?.count === 'number' ? `its ${plural(r.before.count, 'fixture')} ${r.before.count === 1 ? 'was' : 'were'}` : 'its fixtures were'} removed`;
    case 'late_team_fitted': return r.after?.how === 'bye' ? `${n.team(r.after?.team_id)} joined late, in a bye’s place (a new first-round match)` : `${n.team(r.after?.team_id)} joined late${r.after?.group ? ` in group ${r.after.group}` : ''}: ${plural(Number(r.after?.fixtures ?? 0), 'new match', 'new matches')} added, the other fixtures as they were`;
    case 'tournament_postponed': return `Tournament postponed by ${r.after?.days ?? '?'} day${r.after?.days === 1 ? '' : 's'}${why}`;
    case 'handover':
      if (!r.closed_at) return 'Handover offered — waiting for an answer';
      if (r.outcome === 'accepted') return `Tournament handed over to ${r.after?.to_name ?? 'a new organiser'}`;
      if (r.outcome === 'declined') return `${r.after?.to_name ?? 'The person asked'} declined to take the tournament over`;
      return 'A handover was taken back';
    default: return 'Changed';
  }
}

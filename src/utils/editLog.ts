/**
 * The scoring edit log, in plain words (27 Sep 2026).
 *
 * match_event_audit records every edit, delete and undo of a scoring event
 * (#7, migrations 107 / 109). This turns a row into a line an organiser can
 * read — "Priya undid: Lions point, 3–1 → 2–1", "Rahul edited ball 4.3: 1 run
 * → 4 runs" — for every sport's event types, and a plain generic line for any
 * type it doesn't know. Never raw JSON.
 */
import { extraPenaltyOf, isBallOfOver } from './cricketRules';
import { sportCommentary } from './commentary';

export interface LogContext {
  sport: string;
  teamA: string;
  teamB: string;
}

type P = Record<string, any>;

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const words = (s: string) => s.replace(/_/g, ' ').trim();
// N-R7-201 (SPP1-CRM-035): the buzzer note is the pad's ⏱ TIME CALLED ('undid: buzzer' read raw).
const WORDED_NOTES = new Set(['violation', 'rotation', 'libero', 'super_point']);
const NOTE_WORDS: Record<string, string> = { warmup: 'warm-up', medical_timeout: 'medical time-out', buzzer: 'time called' };

function teamOf(p: P, ctx: LogContext): string {
  return p.team_side === 'B' ? ctx.teamB : ctx.teamA;
}
function playerOf(p: P): string | null {
  const n = p.player_name ?? p.batsman_name ?? p.batsmanName ?? p.batter;
  return typeof n === 'string' && n.trim() ? n.trim() : null;
}

const EXTRA: Record<string, string> = { Wd: 'wide', Nb: 'no-ball', B: 'bye', Lb: 'leg bye' };
const WICKET: Record<string, string> = {
  bowled: 'bowled', caught: 'caught', lbw: 'lbw', run_out: 'run out', stumped: 'stumped',
  hit_wicket: 'hit wicket', hit_roof: 'hit the roof', one_tip_one_hand: 'one tip, one hand', six_and_out: 'six and out', retired_hurt: 'retired hurt', retired_out: 'retired out', retired_not_out: 'retired not out',
  // NEW-2 (E64): the pad's "Other dismissals…".
  obstructing_the_field: 'obstructing the field', handled_the_ball: 'handled the ball', hit_the_ball_twice: 'hit the ball twice', timed_out: 'timed out', other: 'out (other)',
};
const CARD: Record<string, string> = { yellow: 'yellow card', red: 'red card', green: 'green card' };

/** One scoring event as a short phrase: "Lions point", "4 runs", "wide + 1". */
export function describeEvent(type: string | null | undefined, p: P | null | undefined, ctx: LogContext): string {
  const t = String(type ?? '');
  const x: P = p && typeof p === 'object' ? p : {};
  const team = teamOf(x, ctx);
  const who = playerOf(x);
  const v = Number(x.value ?? x.points ?? 0);

  switch (t) {
    // Cricket
    case 'ball': {
      if (x.wicket) return `wicket${who ? ` (${who})` : ''}`;
      const r = Number(x.runs ?? 0);
      return r === 0 ? 'dot ball' : plural(r, 'run');
    }
    case 'extra': {
      const kind = EXTRA[String(x.type)] ?? 'extra';
      const r = Number(x.runs ?? 0);
      if (kind === 'bye' || kind === 'leg bye') return plural(Math.max(r, 1), kind, `${kind}s`);
      const over = r - extraPenaltyOf(x); // BUILD 3.6: on top of its own penalty
      return over > 0 ? `${kind} + ${over}` : kind;
    }
    case 'wicket': {
      // F141 / E64 final 39 (L3 FB-S1): the batter out — the non-striker can be (run out, obstructing the field).
      const out = typeof x.out_batsman_name === 'string' && x.out_batsman_name.trim() ? x.out_batsman_name.trim() : who;
      const how = WICKET[String(x.wicket_type ?? x.type ?? '')] ?? (x.wicket_type ? words(String(x.wicket_type)) : null);
      return `wicket${out ? ` — ${out}` : ''}${how ? ` (${how})` : ''}`;
    }
    case 'declaration': return `${team} declared`;
    // Goals, points, baskets — every "score" shape
    case 'score': case 'point': case 'goal': {
      if (x.kind === 'own_goal') return `own goal by ${team}`;
      if (x.kind === 'goal' || t === 'goal' || ctx.sport === 'football' || ctx.sport === 'hockey') return `${team} goal${who ? ` (${who})` : ''}`;
      // N-SPP1-PKB-3 (launch test plan): side-out pickleball's receivers win a rally but no point.
      if (x.kind === 'rally' && x.side_out === true) return `${team} won the rally — side out, no point`;
      if (x.kind === 'ace') return `${team} ace`;
      if (x.kind === 'double_fault') return `double fault — ${team} point`;
      // N-R7-201 (SPP1-CRM-035): a carrom slam board names its slam ('Bina White slam +12').
      if ((x.kind === 'board' || ctx.sport === 'carrom') && (x.slam === 'white' || x.slam === 'black')) return `${team} ${x.slam === 'white' ? 'White' : 'Black'} slam +${v || 1}`;
      if (x.kind === 'board' || ctx.sport === 'carrom') return `${team} +${v || 1}`;
      if (ctx.sport === 'basketball') return v === 1 ? `${team} free throw` : `${team} ${v || 2}-pointer`;
      return v > 1 ? `${team} +${v}` : `${team} point`;
    }
    case 'basket': return v === 1 ? `${team} free throw` : `${team} ${v || 2}-pointer`;
    case 'assist': return `assist${who ? ` — ${who}` : ''} (${team})`;
    case 'foul': return `${team} ${x.kind === 'time' && ctx.sport === 'carrom' ? 'time foul' : 'foul'}${who ? ` (${who})` : ''}`; // CR-4 C
    case 'yellow_card': return `yellow card — ${who ? `${who}, ` : ''}${team}`;
    case 'red_card': return `red card — ${who ? `${who}, ` : ''}${team}`;
    case 'card': return `${CARD[String(x.kind)] ?? 'card'} — ${who ? `${who}, ` : ''}${team}`;
    case 'sub': return `substitution (${team})`;
    case 'timeout': return ctx.sport === 'tabletennis' || ctx.sport === 'pickleball' ? `${team} time-out` : `${team} timeout`; // PB-5 A: USA Pickleball's word too // TD-1 review: ITTF's word (table tennis only)
    case 'period_change': return x.kind === 'halftime' ? 'half-time' : x.kind === 'extra_time' ? 'extra time' : x.kind === 'et_half' ? 'extra-time half-time' : 'end of period';
    // Chess
    case 'move': return `${x.side === 'B' ? 'Black' : 'White'} move`;
    case 'result': {
      if (x.winner === 'draw') return 'result — draw';
      if (x.winner === 'white' || x.winner === 'black') return `result — ${x.winner === 'black' ? 'Black' : 'White'} wins`;
      return 'result';
    }
    // Carrom
    case 'queen': return `${team} queen`;
    // Rally sports
    case 'serve_swap': return 'serve change';
    // N-R7-92 (SPP1-TTN-017): a note kind the way the pad says it ('warmup' read 'deleted: warmup').
    case 'note': {
      if (!x.kind) return 'note';
      // N-R7-S129 (SIDE-X7b-KICKOFF): chess's '▶ Start clock' note (N-R7-268) is a clock start, not football's kickoff.
      if (x.kind === 'kickoff' && ctx.sport === 'chess') return 'clock start';
      if (NOTE_WORDS[String(x.kind)]) return NOTE_WORDS[String(x.kind)];
      // N-R7-S120 (SPP2-VOL-089): a misconduct note (and volleyball's line-up / libero / Super Point notes) read
      // 'undid: violation' — now in the timeline's own words, without its emoji.
      if (WORDED_NOTES.has(String(x.kind))) {
        const line = sportCommentary('note', x, { sport: ctx.sport, teamA: ctx.teamA, teamB: ctx.teamB, period: 1 });
        if (line) { const t2 = line.replace(/^[^\p{L}\p{N}]+/u, ''); return String(x.kind) === 'violation' ? t2.charAt(0).toLowerCase() + t2.slice(1) : t2; }
      }
      return words(String(x.kind));
    }
    default:
      return t ? `a ${words(t)} entry` : 'an entry';
  }
}

/** The score, as short as it can be read: "3–1", "games 1–0 · 3–1", "Lions 45/2". */
export function scoreText(summary: P | null | undefined, ctx: LogContext): string | null {
  if (!summary || typeof summary !== 'object') return null;
  const A: P = summary.A ?? {};
  const B: P = summary.B ?? {};
  if (A.runs != null || B.runs != null) {
    const side = (s: P, name: string) => `${name} ${Number(s.runs ?? 0)}/${Number(s.wickets ?? 0)}`;
    return Number(B.balls ?? 0) > 0 || Number(B.runs ?? 0) > 0
      ? `${side(A, ctx.teamA)} · ${side(B, ctx.teamB)}`
      : side(A, ctx.teamA);
  }
  // N-R7-72: tennis (a set list and games beside the points) reads in calls — 40–15, not 3–1; a tiebreak keeps numbers.
  if (Array.isArray(A.sets) && A.games != null && A.points != null) {
    const a = Number(A.points ?? 0); const b = Number(B.points ?? 0);
    const CALL = ['0', '15', '30', '40'];
    const call = summary.tiebreak || summary.match_tiebreak ? `${a}–${b}`
      : a >= 3 && b >= 3 ? (a === b ? '40–40' : a > b ? 'Ad–40' : '40–Ad')
        : `${CALL[Math.min(a, 3)]}–${CALL[Math.min(b, 3)]}`;
    const g = Number(A.games ?? 0) + Number(B.games ?? 0) > 0 ? `games ${Number(A.games ?? 0)}–${Number(B.games ?? 0)} · ` : '';
    return `${g}${call}`;
  }
  if (A.points != null || B.points != null) {
    const pts = `${Number(A.points ?? 0)}–${Number(B.points ?? 0)}`;
    // Games (or sets) only when they are counted apart from the points in play.
    const separate = A.score !== A.points || B.score !== B.points;
    const games = separate && Number(A.score ?? 0) + Number(B.score ?? 0) > 0
      ? `games ${Number(A.score ?? 0)}–${Number(B.score ?? 0)} · ` : '';
    return `${games}${pts}`;
  }
  if (A.score != null || B.score != null) return `${Number(A.score ?? 0)}–${Number(B.score ?? 0)}`;
  return null;
}

/** What an edited event is called when it has no ball number: "a point",
 *  "a goal", "a card" — never the internal type name. */
export function eventNoun(type: string | null | undefined, ctx: LogContext): string {
  const t = String(type ?? '');
  if (t === 'score' || t === 'point' || t === 'goal' || t === 'basket') {
    if (ctx.sport === 'football' || ctx.sport === 'hockey') return 'a goal';
    if (ctx.sport === 'basketball') return 'a basket';
    if (ctx.sport === 'carrom') return 'a board';
    return 'a point';
  }
  const named: Record<string, string> = {
    ball: 'a ball', extra: 'an extra', wicket: 'a wicket', card: 'a card', yellow_card: 'a card', red_card: 'a card',
    foul: 'a foul', assist: 'an assist', move: 'a move', result: 'the result', queen: 'the queen',
    sub: 'a substitution', timeout: 'a timeout', period_change: 'a period change', serve_swap: 'a serve change',
  };
  return named[t] ?? (t ? `a ${words(t)} entry` : 'an entry');
}

/** An edit logged before migration 109 carries the payload only — guess its
 *  type from what it holds, so "2 runs → 3 runs" still reads. */
function inferType(p: P): string | null {
  if (p.wicket_type != null) return 'wicket';
  if (p.runs != null) return p.type && EXTRA[String(p.type)] ? 'extra' : 'ball';
  if (p.kind != null || p.value != null) return 'score';
  return null;
}

export interface AuditRow {
  id: string;
  action: string;
  changed_by: string;
  created_at: string;
  event_id?: string | null;
  old_payload?: P | null;
  new_payload?: P | null;
  score_before?: P | null;
  score_after?: P | null;
}

/**
 * One log row as a line. `who` is the person's name; `label` is where the
 * event sits when it still exists ("ball 4.3").
 */
export function editLine(row: AuditRow, who: string, ctx: LogContext, label?: string | null): string {
  const old = row.old_payload ?? {};
  // E64 final F-36: a line written as it reads (an organiser's confirmation), not an event's change.
  if (typeof old.__note === 'string' && typeof row.new_payload?.text === 'string') return row.new_payload.text;
  // Undo / delete (migration 107 on): old_payload is the whole event row.
  // Edit: old_payload is the payload, with __event_type added (109 on).
  const isRow = typeof old.event_type === 'string' && old.payload && typeof old.payload === 'object';
  const type = isRow ? old.event_type : (old.__event_type ?? inferType(old));
  const oldP = isRow ? old.payload : old;
  const before = scoreText(row.score_before, ctx);
  const after = scoreText(row.score_after, ctx);
  const scorePart = before && after && before !== after ? `, ${before} → ${after}` : '';

  if (row.action === 'undo' || row.action === 'delete') {
    const verb = row.action === 'undo' ? 'undid' : 'deleted';
    // N-SPP1-PKB-3: an older side-out rally (no side_out mark) that moved no score was no point either.
    const sideOut = type === 'score' && oldP?.kind === 'rally' && oldP.side_out == null && before && after && before === after;
    return `${who} ${verb}: ${describeEvent(type, sideOut ? { ...oldP, side_out: true } : oldP, ctx)}${scorePart}`;
  }
  if (row.action === 'edit') {
    const from = describeEvent(type, oldP, ctx);
    const to = describeEvent(type, row.new_payload ?? {}, ctx);
    const where = label ?? eventNoun(type, ctx);
    const change = from !== to ? `${from} → ${to}` : 'details changed';
    return `${who} edited ${where}: ${change}${scorePart}`;
  }
  return `${who} changed ${type ? `a ${words(String(type))}` : 'an entry'}${scorePart}`;
}

/**
 * Cricket: "ball 4.3" for each event still on the match, counted the way the
 * scorecard counts (per innings, wides and no-balls don't advance the over).
 */
export function cricketBallLabels(events: Array<{ id: string; event_type: string; payload?: P | null }>): Map<string, string> {
  const legal: Record<'A' | 'B', number> = { A: 0, B: 0 };
  const out = new Map<string, string>();
  for (const ev of events) {
    if (ev.event_type !== 'ball' && ev.event_type !== 'extra' && ev.event_type !== 'wicket') continue;
    const p: P = ev.payload ?? {};
    const side: 'A' | 'B' = p.team_side === 'B' ? 'B' : 'A';
    const isLegal = isBallOfOver(ev.event_type, p);
    if (isLegal) legal[side] += 1;
    const n = isLegal ? legal[side] : legal[side] + 1;
    out.set(ev.id, `ball ${Math.floor((n - 1) / 6)}.${((n - 1) % 6) + 1}`);
  }
  return out;
}

/**
 * E64 final F-36: the log line for a hub result the organiser confirmed with a side short of players —
 * "Result entered with Lions short of players (4 of 6), confirmed by Priya".
 */
export function shortSquadLogLine(short: ReadonlyArray<{ name: string; count: number; need: number }>, who: string): string {
  const of = (s: { count: number; need: number }) => `${s.count} of ${s.need}`;
  const sides = short.length === 1
    ? `${short[0]!.name} short of players (${of(short[0]!)})`
    : `${short.map((s) => `${s.name} (${of(s)})`).join(' and ')} short of players`;
  return `Result entered with ${sides}, confirmed by ${who}`;
}

import { BASKETBALL_STATS, conductWords, ladderStepDef, pointHowFor } from './matchRules';
import { FOUL_KINDS } from './basketballRules';
/**
 * Timeline lines for football, hockey and basketball events (2026-09-26, after
 * MATCH_CREATE_TEST_5). The timeline printed these raw — `card {"kind":"red",
 * "team_side":"B"}`, `period_change {"kind":"halftime"}` — and every goal read
 * "Point to Team B" (an own goal too, against the side that CONCEDED it). Cards
 * now name the player when the scorer said who got it.
 */
import { periodLabelOf } from './basketballRules';
import { gameEndSuperOver, isDismissal, penaltyRunsOf } from './cricketRules';
import { plural } from './plural';
import { possessive } from './possessive';
import { sportTerms } from './sportTerms';

export interface CommentaryContext {
  sport: string;
  teamA: string;
  teamB: string;
  /** Periods seen so far, including this one (quarters / halves). */
  period: number;
  /** BUILD 3.22: minutes a period, for the timeline minute (23', 45+2'). */
  periodMinutes?: number | null;
  /** BUILD 3.17: the match's regulation periods, when known (football 1–4). */
  regulation?: number | null;
  /** F186: minutes an extra-time half (football), for the timeline minute in extra time. */
  extraMinutes?: number | null;
  /** Stage 15 follow-up: a 3x3 game (its 1 is a shot inside the arc; free throws have their own kind). */
  threeByThree?: boolean;
  /** Chess: moves so far, including this one. */
  move?: number;
  /** Chess: the mover's clock after the move, in seconds. */
  clockSeconds?: number | null;
  /** N-SPP1-CHS-3: a team chess match on clocks — the board this event is on ('Board 2'). */
  board?: string | null;
  /** N-SPP1-CHS-2: which team plays White on that board (boards alternate) — the pad sends colours. */
  boardWhiteTeam?: 'A' | 'B' | null;
}

const CHESS_REASON: Record<string, string> = {
  checkmate: 'checkmate', resignation: 'resignation', timeout: 'timeout',
  draw_agreement: 'by agreement', stalemate: 'stalemate', repetition: 'repetition',
  insufficient_material: 'insufficient material', fifty_move: '50-move rule',
  // N-SPP1-CHS-1: the pad's own words (drawRules.chessReasonWords) — the timeline read the raw ids.
  illegal_move: 'two illegal moves', device: 'a phone or device', conduct: 'arbiter decision',
};
const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

const CARD = { yellow: '🟨 Yellow card', red: '🟥 Red card', green: '🟩 Green card' } as const;

/**
 * BUILD 3.22 · the timeline minute from a football / hockey event's match time:
 * 1' from the first second; past a period's length, "45+2'".
 */
export function matchMinute(seconds: number, periodMinutes: number, period: number, regulation?: number | null, extraMinutes?: number | null): string {
  // F186 (launch test plan): past the regulation periods, extra-time halves of their own length
  // (2 × 30 + 2 × 10: ET2 starts at 70'), as the app's clock (periods.ts periodSpan).
  const p = Math.max(1, period);
  const et = regulation != null && !!extraMinutes && p > regulation;
  const base = et ? regulation! * periodMinutes + (p - regulation! - 1) * extraMinutes! : (p - 1) * periodMinutes;
  const length = et ? extraMinutes! : periodMinutes;
  const minute = Math.floor(seconds / 60) + 1;
  return minute > base + length ? `${base + length}+${minute - base - length}'` : `${minute}'`;
}

export function sportCommentary(eventType: string, p: Record<string, any>, ctx: CommentaryContext): string | null {
  const line = sportLine(eventType, p, ctx);
  // BUILD 3.22: a football / hockey event scored on the match clock says its minute.
  const goalSport = ctx.sport === 'football' || ctx.sport === 'hockey';
  // A shoot-out kick isn't played on the match clock: no minute.
  const shootoutKick = eventType === 'note' && (p.kind === 'shootout_kick' || p.kind === 'shootout_start' || p.kind === 'shootout_cancel');
  if (line && goalSport && !shootoutKick && typeof ctx.clockSeconds === 'number' && ctx.periodMinutes) {
    // ctx.period counts periods ENDED (right for "End of Q3"); a goal is in the next one.
    const periodNow = eventType === 'period_change' ? ctx.period : ctx.period + 1;
    return `${matchMinute(ctx.clockSeconds, ctx.periodMinutes, periodNow, ctx.regulation, ctx.extraMinutes)} ${line}`;
  }
  return line;
}

function sportLine(eventType: string, p: Record<string, any>, ctx: CommentaryContext): string | null {
  const side: 'A' | 'B' = p.team_side === 'B' ? 'B' : 'A';
  const team = side === 'A' ? ctx.teamA : ctx.teamB;
  const other = side === 'A' ? ctx.teamB : ctx.teamA;
  const player = typeof p.player_name === 'string' && p.player_name.trim() ? p.player_name.trim() : null;
  const goalSport = ctx.sport === 'football' || ctx.sport === 'hockey';

  if (goalSport && eventType === 'score') {
    if (p.kind === 'own_goal') return `🙈 Own goal by ${team} — goal to ${other}`;
    const ball = ctx.sport === 'hockey' ? '🥅' : '⚽';
    // Stage 8 · F4: a goal from the spot says so.
    // Stage 16 · HK2: and how it was scored, when the scorer said.
    const how = p.how === 'pc' ? ' (penalty corner)' : p.how === 'stroke' ? ' (penalty stroke)' : p.how === 'free_kick' ? ' (free kick)' : p.how === 'field' ? ' (field goal)' : p.penalty || p.how === 'penalty' ? ' (penalty)' : '';
    return `${ball} GOAL! ${team}${player ? ` — ${player}` : ''}${how}`;
  }
  if (goalSport && eventType === 'card') {
    const kind = CARD[p.kind as keyof typeof CARD] ?? 'Card';
    // Stage 8 · F4: the red that follows a second yellow.
    if (p.kind === 'red' && p.second_yellow) return `🟨🟥 Second yellow, sent off — ${player ? `${player} (${team})` : team}`;
    // Stage 16 · HK4: a card's own length, and the captain's card for too many players.
    const mins = Number.isFinite(Number(p.minutes)) && Number(p.minutes) > 0 ? ` · ${Number(p.minutes)} min` : '';
    if (p.captain === true) return `${kind} to the captain — ${player ? `${player} (${team})` : team} · too many players on the field${mins}`;
    return `${kind} — ${player ? `${player} (${team})` : team}${mins}`;
  }
  // Stage 8 · F4: assists and substitutions on the timeline.
  if ((goalSport || ctx.sport === 'basketball') && eventType === 'assist') return `🅰️ Assist — ${player ? `${player} (${team})` : team}`;
  // Stage 14 · VB2: basketball and volleyball subs too, and an injury (exceptional) substitution.
  if ((goalSport || ctx.sport === 'basketball' || ctx.sport === 'volleyball') && eventType === 'sub') {
    const off = typeof p.off_name === 'string' && p.off_name.trim() ? p.off_name.trim() : null;
    const icon = p.concussion === true ? '🧠 Concussion sub' : p.injury === true ? '🩹 Injury sub' : '🔁'; // FB-8 B: the concussion label
    // N-R7-S139 (SIDE-C6b-2): one pattern for every sub row: '<icon> <label> — <team>: …'.
    const labelled = p.injury === true || p.concussion === true; // L3 review: a concussion sub reads so even without the injury flag
    if (off && player) return `${labelled ? icon : '🔁 Substitution'} — ${team}: ${player} on for ${off}`;
    return `${labelled ? icon : '🔁 Substitution'} — ${team}${off ? `: ${off} off` : player ? `: ${player} on` : ''}`;
  }
  // Stage 14 · VB1 / VB7 / VB12 · volleyball's court: a set's line-up, the libero, a Super Point, a positional fault, a Super Serve.
  if (ctx.sport === 'volleyball' && eventType === 'note' && p.kind === 'rotation') {
    const names = (Array.isArray(p.slots) ? p.slots : []).map((x: any, i: number) => `${['I', 'II', 'III', 'IV', 'V', 'VI'][i] ?? i + 1} ${String(x?.name ?? '?')}`);
    const libs = (Array.isArray(p.liberos) ? p.liberos : []).map((x: any) => String(x?.name ?? '?'));
    return `📋 ${team} line-up${typeof p.set === 'number' ? ` for set ${p.set}` : ''}${names.length ? `: ${names.join(', ')}` : ''}${libs.length ? ` · libero${libs.length === 1 ? '' : 's'} ${libs.join(', ')}` : ''}`;
  }
  if (ctx.sport === 'volleyball' && eventType === 'note' && p.kind === 'libero') {
    if (p.out === true || p.back === true) return `🔄 Libero off — ${team}`;
    // Audit #137: no names read "Libero  in for  —".
    const lib = typeof p.libero?.name === 'string' && p.libero.name.trim() ? p.libero.name.trim() : null;
    const rep = typeof p.replaced?.name === 'string' && p.replaced.name.trim() ? p.replaced.name.trim() : null;
    return `🔄 Libero${lib ? ` ${lib}` : ''} in${rep ? ` for ${rep}` : ''} — ${team}`;
  }
  if (ctx.sport === 'volleyball' && eventType === 'note' && p.kind === 'super_point') return `⚡ Super Point called — ${team}`;
  // N-R7-231: the beach's fault is a service order fault (FIVB Beach 7.4 / 7.7: no positional faults there).
  if (ctx.sport === 'volleyball' && eventType === 'score' && p.kind === 'fault') return `🔢 ${p.fault === 'service_order' ? 'Service order' : 'Positional'} fault by ${other} — point to ${team}`;
  if (ctx.sport === 'volleyball' && eventType === 'score' && p.super_serve === true) return `🎯 Super Serve — an ace by ${player ? `${player} (${team})` : team}, +2`;
  // Stage 14 · VB8: how a rally point was won, when the scorer said.
  if (eventType === 'score' && p.kind === 'point' && (typeof p.how === 'string' || p.super_point === true)) {
    const how = pointHowFor(ctx.sport).find((h) => h.key === p.how);
    const why = how ? (how.error ? ` — ${other} error` : ` — ${how.label.toLowerCase()}${player ? ` by ${player}` : ''}`) : player ? ` — ${player}` : '';
    return `${p.super_point === true ? '⚡ Super Point won — ' : ''}Point to ${team}${p.super_point === true ? ' (+2)' : ''}${why}`;
  }
  // Stage 14 · VB8: basketball's rebounds, steals and blocks.
  if (ctx.sport === 'basketball' && eventType === 'note' && p.kind === 'stat') {
    const st = BASKETBALL_STATS.find((x) => x.key === p.stat);
    if (st) return `🏀 ${st.board.replace(/s$/, '')} — ${player ? `${player} (${team})` : team}`;
    if (p.stat === 'rebound') return `🏀 Rebound — ${player ? `${player} (${team})` : team}`; // Stage 14's plain rebound
  }
  // Stage 8 · F10: the clock stopped and restarted, and the added time shown.
  if (goalSport && eventType === 'note' && p.kind === 'clock_pause') return '⏸ Clock stopped';
  if (goalSport && eventType === 'note' && p.kind === 'clock_resume') return '▶ Clock restarted';
  if (goalSport && eventType === 'note' && p.kind === 'added_time' && typeof p.minutes === 'number') return `⏱ +${p.minutes} min added time`;
  // Stage 8 · F9: the shoot-out starts (the clock stops), or the scorer backs out to the match.
  if (goalSport && eventType === 'note' && p.kind === 'shootout_start') return ctx.sport === 'hockey' ? '🥅 Shoot-out' : '🥅 Penalty shoot-out';
  if (goalSport && eventType === 'note' && p.kind === 'shootout_cancel') return `↩ Back to the match — no ${ctx.sport === 'hockey' ? 'shoot-out' : 'penalties'} yet`;
  // Stage 8 · F9: the shoot-out, kick by kick.
  if (goalSport && eventType === 'note' && p.kind === 'shootout_kick') {
    return `${p.scored ? '✅ Scored' : '❌ Missed'} — ${ctx.sport === 'hockey' ? 'shoot-out' : 'penalty'} by ${player ? `${player} (${team})` : team}`;
  }
  if (eventType === 'period_change') {
    // BUILD 3.19: football's extra time.
    if (p.kind === 'extra_time') return 'Extra time';
    if (p.kind === 'et_half') return 'Extra time · half-time';
    // BUILD 3.17: half-time only between two halves; else the period that ended.
    const count = ctx.regulation ?? (ctx.sport === 'football' ? 2 : 4);
    if (p.kind === 'halftime' || (ctx.sport === 'football' && count === 2)) return 'Half-time';
    // BUILD 3.30: basketball names its periods from the shared rule (Q, H, P, then OT).
    if (ctx.sport === 'basketball') return `End of ${periodLabelOf(ctx.period, count)}`;
    if (ctx.sport === 'football' || count !== 4) return `End of period ${ctx.period}`;
    const last = count;
    return ctx.period <= last ? `End of Q${ctx.period}` : `End of OT${ctx.period - last}`;
  }
  if (goalSport && eventType === 'note' && p.kind === 'pen_corner') return `🏑 Penalty corner — ${team}${p.at_hooter === true ? ' (at the hooter: it’s played before the quarter ends)' : ''}`;
  // Stage 16 · HK2 / HK6: a penalty corner over with no goal; a missed penalty stroke / penalty.
  if (goalSport && eventType === 'note' && p.kind === 'pc_over') return '🏑 Penalty corner over — no goal';
  if (goalSport && eventType === 'note' && p.kind === 'pen_stroke' && p.scored === false) return `🎯 Penalty stroke missed — ${player ? `${player} (${team})` : team}`;
  if (goalSport && eventType === 'note' && p.kind === 'pen_missed') return `🎯 Penalty missed — ${player ? `${player} (${team})` : team}`;
  if (goalSport && eventType === 'note' && p.kind === 'kickoff') return `⏱ ${sportTerms(ctx.sport).start}`; // BUILD 3.22 · audit #123: hockey's push-back
  // BUILD 3.78: a carrom foul — a piece due from that side.
  // CR-4 C: the umpire's Time foul (a stroke over 10 seconds) says so.
  if (ctx.sport === 'carrom' && eventType === 'foul' && p.kind === 'time') return `⏱ Time foul — ${team} (over 10 seconds; a piece due)`;
  if (ctx.sport === 'carrom' && eventType === 'foul') return `🚫 Foul — ${team} (a piece due)`;
  // BUILD 3.77: point carrom — the piece, who pocketed it, and what it was worth.
  if (ctx.sport === 'carrom' && eventType === 'score' && p.kind === 'coin') {
    const piece = p.coin === 'queen' ? '👑 Queen' : p.coin === 'white' ? '⚪ White' : '⚫ Black';
    return `${piece} pocketed — ${team}${p.value != null ? ` (+${p.value})` : ''}`;
  }
  // BUILD 3.58: a side-out rally names who won it — it scores only for the server.
  if (eventType === 'score' && p.kind === 'rally') return `Rally to ${team}`;
  // BUILD 3.53: table tennis's expedite rule comes in.
  if (eventType === 'note' && p.kind === 'expedite') return '⏱ Expedite rule — serve alternates; the receiver wins on the 13th return';
  // Stage 9 · T10: the warm-up and a medical time-out (the receiver swap is a scorer's correction — not said).
  // Stage 9 · T9: a code violation and its penalty (the points it gives are their own events).
  if (eventType === 'note' && p.kind === 'violation') {
    const vb = ctx.sport === 'volleyball';
    const OFFENCE: Record<string, string> = {
      time: vb ? 'delay' : 'time', conduct: 'unsportsmanlike conduct', abuse: vb ? 'ball or equipment abuse' : 'racket or ball abuse', coaching: 'coaching', language: 'language', other: 'conduct',
      // F158 (launch test plan): chess (FIDE Law 11) and carrom (ICF) offences said what the player did — they all read 'conduct'.
      seat: 'left the seat', turn: 'played out of turn', board: 'disturbed the board', distraction: 'distracted the opponent',
      refusal: ctx.sport === 'chess' ? 'refused the arbiter' : 'refused the umpire', disturbing: 'disturbed the opponent', talking: 'talked or analysed in play',
    };
    const cw = conductWords(ctx.sport);
    // Stage 11 · PB6: each step in the sport's own words (CONDUCT_STEPS).
    // N-R7-185 (OBS-Q2d-2): a team chess board's note says the board (its key B<n>).
    const board = ctx.sport === 'chess' && typeof p.board === 'string' && /^B\d+$/.test(p.board) ? ` · board ${p.board.slice(1)}` : '';
    return `⚠️ ${cw.title.charAt(0).toUpperCase()}${cw.title.slice(1)} — ${player && player !== team ? `${player} (${team})` : team /* N-R7-79: a singles side named after its player said it twice */}${board} · ${OFFENCE[String(p.offence)] ?? 'conduct'} · ${ladderStepDef(ctx.sport, String(p.penalty ?? 'warning')).label}`;
  }
  // Stage 11 · PB6: what a technical foul or a game forfeit did to the score.
  if (eventType === 'note' && p.kind === 'point_off') return `➖ A point off ${team}`;
  if (eventType === 'note' && p.kind === 'game_forfeit') return `🏳️ Game forfeited by ${team}`;
  // N-R7-S108: a player retired inside a team tie — the rubber in play goes to the other side.
  if (eventType === 'note' && p.kind === 'retire') return `🏳️ ${team}'s player retired${p.reason ? ` (${String(p.reason)})` : ''} — this match goes to the other side`;
  // Stage 10 · TT3: a paper-scored match typed in.
  if (eventType === 'note' && p.kind === 'typed_score') return `📝 Result entered from the score sheet${typeof p.text === 'string' && p.text.trim() ? `: ${p.text.trim()}` : ''}`;
  if (eventType === 'note' && p.kind === 'warmup') return '⏱ Warm-up';
  if (eventType === 'note' && p.kind === 'medical_timeout') return `🩺 Medical time-out — ${team}`;
  // BUILD 3.42: a volleyball timeout names the side (it read "Timeout called by team").
  if (eventType === 'timeout') return ctx.sport === 'basketball' || ctx.sport === 'tabletennis' || ctx.sport === 'pickleball' ? `⏸ Time-out — ${team}` : `⏸ Timeout — ${team}`; // PB-5 A: USA Pickleball's word // Stage 15 · BB1: FIBA's word (TD-1: ITTF's too)
  // BUILD 3.35: a basketball foul names who (it read "Foul by Team A"). Stage 15 · BB2: and its kind.
  if (ctx.sport === 'basketball' && eventType === 'foul') {
    const k = FOUL_KINDS.find((x) => x.key === p.kind);
    if (k && k.key !== 'personal') return `⚠️ ${k.label} foul — ${k.coach ? `${team} ${k.key === 'coach' ? 'head coach' : 'bench'}` : player ? `${player} (${team})` : team}`;
    return `✋ Foul — ${player ? `${player} (${team})` : team}`;
  }
  // Stage 15 · BB9 / BB6 / BB8 · basketball's arrow, a series game's end, a missed shot.
  if (ctx.sport === 'basketball' && eventType === 'note' && p.kind === 'arrow') return `▶ Possession arrow — ${team}`;
  if (ctx.sport === 'basketball' && eventType === 'note' && p.kind === 'arrow_flip') return '⇄ Possession arrow flipped';
  if (eventType === 'note' && p.kind === 'game_end') {
    // Audit #112: a series game says which game, and who won it.
    const g = Number.isInteger(p.game) && p.game > 0 ? ` ${p.game}` : ' of the game';
    const won = p.winner === 'A' ? ctx.teamA : p.winner === 'B' ? ctx.teamB : null;
    const next = p.next_first === 'A' ? ctx.teamA : p.next_first === 'B' ? ctx.teamB : null;
    const nextWord = ctx.sport === 'cricket' ? 'bat' : 'start';
    // N-R3A-2: a level game won on a typed super over says so.
    const so = gameEndSuperOver(p);
    const how = so && won ? ` on the super over (${Math.max(so.A, so.B)}–${Math.min(so.A, so.B)})` : '';
    return `🏁 End${g === ' of the game' ? g : ` of game${g}`}${won ? ` — ${won} won it${how}` : ''}${next && Number.isInteger(p.game) ? ` · ${next} ${nextWord} first in game ${p.game + 1}` : ''}`;
  }
  // Stage 15 follow-up: a series game's shoot-out, apart from its goals.
  if (eventType === 'note' && p.kind === 'shootout' && Number.isInteger(p.A) && Number.isInteger(p.B)) {
    const w = p.A > p.B ? ctx.teamA : ctx.teamB;
    return `🥅 ${ctx.sport === 'hockey' ? 'Shoot-out' : 'Penalties'} — ${w} won ${Math.max(p.A, p.B)}–${Math.min(p.A, p.B)}`;
  }
  if (ctx.sport === 'basketball' && eventType === 'note' && p.kind === 'stat' && p.stat === 'miss') return `⭕ Missed ${p.shot === 'ft' ? 'free throw' : p.shot === '3' ? (ctx.threeByThree ? 'shot beyond the arc' : '3-pointer') : (ctx.threeByThree ? 'shot inside the arc' : '2-pointer')} — ${player ? `${player} (${team})` : team}`;
  // Stage 15 · BB2 (cross-sport): a card for a coach or team official.
  if ((ctx.sport === 'football' || ctx.sport === 'hockey') && eventType === 'note' && p.kind === 'official_card') {
    const c = p.colour === 'red' ? '🟥 Red card' : p.colour === 'green' ? '🟩 Green card' : '🟨 Yellow card';
    return `${c} — ${team} team official${p.colour === 'red' ? ' (sent from the bench)' : ''}`;
  }
  // Chess: "Move  — game in progress" (no number was ever sent) and a raw
  // result object with a player id in it.
  if (ctx.sport === 'chess' && eventType === 'move') {
    const who = p.side === 'B' ? 'Black' : 'White';
    const left = typeof ctx.clockSeconds === 'number' ? ` · ${clock(ctx.clockSeconds)} left` : '';
    return `♟️ ${who} moved${ctx.board ? ` · ${ctx.board}` : ''} · move ${ctx.move ?? '?'}${left}`; // N-SPP1-CHS-3: the board, its own move number
  }
  if (ctx.sport === 'chess' && eventType === 'result') {
    const why = typeof p.reason === 'string' ? CHESS_REASON[p.reason] ?? p.reason.replace(/_/g, ' ') : null;
    // N-R7-S114 (SPP1-CHS-133): a team board's result says its board, as its moves do ('· Board 2').
    const on = ctx.board ? ` · ${ctx.board}` : '';
    if (p.winner === 'draw') return `🤝 Draw${why ? ` — ${why}` : ''}${on}`;
    const who = p.winner === 'black' ? 'Black' : 'White';
    return `🏁 ${who} wins${why ? ` — ${why}` : ''}${player ? ` (${player})` : ''}${on}`;
  }
  // Audit #113: a doubles partner swap is not a change of server between the sides.
  if (eventType === 'serve_swap') return p.kind === 'partner' ? `🔁 ${team}: the other partner serves` : '🔁 Serve changed';
  if (ctx.sport === 'carrom' && eventType === 'score' && p.kind === 'board') {
    const v = Number(p.value ?? 0);
    // Stage 13 · CR6: a slam says so (White: break to finish; Black: all the rest in the first turn).
    const slam = p.slam === 'white' ? '🎯 White slam! ' : p.slam === 'black' ? '🎯 Black slam! ' : '';
    return `${slam}⚪ Board to ${team} · +${v}${player && player !== team ? ` (${player})` : ''}`; // N-R7-206: a singles side is its player
  }
  // Stage 13 · CR4: the toss — who won it and what they chose; the extra board's toss after the board limit.
  if (ctx.sport === 'carrom' && eventType === 'note' && p.kind === 'toss') {
    const who = p.winner === 'B' ? ctx.teamB : ctx.teamA;
    if (p.extra === true) return `🪙 Toss for the extra board — ${who} breaks`;
    return `🪙 Toss — ${who} won it and chose ${p.choice === 'side' ? 'a side (the other breaks)' : 'to break'}`;
  }
  if (ctx.sport === 'tennis' && eventType === 'score' && (p.kind === 'ace' || p.kind === 'double_fault')) {
    return p.kind === 'ace' ? `🎾 Ace — point to ${team}` : `Double fault — point to ${team}`;
  }
  if (ctx.sport === 'basketball' && eventType === 'score') {
    const v = Number(p.value ?? 0);
    // Stage 15 follow-up: 3x3's free throw has its own kind; a 3x3 '1pt' is a shot inside the arc.
    const what = p.kind === 'ft' ? 'Free throw' : p.kind === '1pt' && ctx.threeByThree === true ? '1 inside the arc' : v === 1 ? 'Free throw' : `${v}-pointer`;
    return `🏀 ${what} — ${team}${player ? ` (${player})` : ''}`;
  }
  // 2.15.0 pass: clock and arbiter notes every timed sport sends — they showed as raw "note {…}" lines.
  if (eventType === 'note') {
    const secs = Number(p.seconds ?? 0) || 0;
    const dur = (n: number) => { const a = Math.abs(n); return a % 60 === 0 && a >= 60 ? `${a / 60} min` : `${a} s`; };
    // N-SPP1-CHS-2: on a team chess board the side is the COLOUR; where the second team has White, flip it.
    const sideTeam = ctx.boardWhiteTeam === 'B' ? (p.side === 'B' ? 'A' : 'B') : (p.side === 'B' ? 'B' : 'A');
    const named = sideTeam === 'B' ? ctx.teamB : ctx.teamA;
    const opp = sideTeam === 'B' ? ctx.teamA : ctx.teamB;
    if (p.kind === 'kickoff') return ctx.sport === 'basketball' ? (ctx.period > 0 ? '⏱ Clock started' : '⏱ Tip-off') : ctx.sport === 'chess' ? '⏱ Clocks started' : '⏱ Clock started';
    // Item 46 (25 Nov 2026): cricket's innings clock, with why it was stopped.
    if (p.kind === 'clock_pause' && ctx.sport === 'cricket') return `⏸ Play stopped${typeof p.reason === 'string' && p.reason.trim() ? ` · ${p.reason.trim().slice(0, 40)}` : ''}`;
    if (p.kind === 'clock_resume' && ctx.sport === 'cricket') return '▶ Play restarted';
    if (p.kind === 'clock_pause') return '⏸ Clock stopped';
    if (p.kind === 'clock_resume') return '▶ Clock restarted';
    // F177: the number is time played; basketball's clock counts down, so it reads in time left.
    if (p.kind === 'clock_adjust' && ctx.sport === 'basketball') return secs ? `⏱ Clock corrected ${secs < 0 ? '+' : '−'}${dur(secs)} left` : '⏱ Clock checked — no change';
    if (p.kind === 'clock_adjust') return secs ? `⏱ Clock corrected ${secs > 0 ? '+' : '−'}${dur(secs)}` : '⏱ Clock checked — no change'; // audit #114
    if (p.kind === 'buzzer') return '⏰ Time’s up';
    if (p.kind === 'shuttle') return `🏸 New shuttle${Number(p.game) > 0 ? ` · game ${Number(p.game)}` : ''}`; // BD-10
    if (p.kind === 'serve_order') return `${sportTerms(ctx.sport).icon} Serving order set — player ${p.server === 2 ? 2 : 1} serves to player ${p.receiver === 2 ? 2 : 1}`; // audit #128: the sport's own icon
    if (p.kind === 'add_time') return secs ? `⏱ ${named}: +${dur(secs)} from the ${sportTerms(ctx.sport).official.toLowerCase()}` : `⏱ ${named}: no time added`; // audit #114
    if (p.kind === 'illegal_move') return `♟️ Illegal move — ${named}${p.board ? ` (board ${String(p.board).replace(/^B/, '')})` : ''}${secs ? ` · ${dur(secs)} to ${opp}` : ''}`;
    if (p.kind === 'wrong_claim') return `♟️ Wrong draw claim — ${named}${secs ? ` · ${dur(secs)} to ${opp}` : ''}`;
  }
  return null;
}


// ─── Audit batch 4 · #111 / #112 / #136 · ONE place that words every timeline line ───
//
// The timeline printed `note {"kind":"receiver_swap",…}` for any event nobody
// had written a sentence for, and cricket skipped the sport lines altogether
// (a series' game_end note came out raw). Every line now comes from here:
// cricket's deliveries, every sport's events, the event types older apps sent,
// and — for anything still unknown — plain words made from its kind. Never a
// key, never JSON.

export interface TimelineLine { text: string; isWicket: boolean; isBoundary: boolean }

/**
 * Audit #111: events the timeline doesn't show — a doubles pair's receivers
 * swapping is the scorer correcting the pad (Stage 9 · T10: not said). It
 * printed `note {"kind":"receiver_swap",…}`.
 */
export function silentOnTimeline(eventType: string, payload: unknown): boolean {
  const k = (payload as { kind?: unknown } | null | undefined)?.kind;
  return eventType === 'note' && k === 'receiver_swap';
}

/** "receiver_swap" → "Receiver swap". */
export function plainWords(key: string): string {
  const w = String(key).replace(/[_-]+/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').trim().toLowerCase();
  return w ? w.charAt(0).toUpperCase() + w.slice(1) : '';
}

/** V200: "Bowler to Batter, <what happened>" when the event names them. */
export function ballWho(p: any, what: string): string {
  const batter = p?.batsman_name || p?.batsmanName || p?.batter || null;
  const bowler = p?.bowler_name || p?.bowlerName || null;
  if (bowler && batter) return `${bowler} to ${batter}, ${what}`;
  if (batter) return `To ${batter}, ${what}`;
  if (bowler) return `${bowler}, ${what}`;
  return what;
}

/** "c Sharma b Khan", "lbw b Khan", "run out (Rao)" — a dismissal the cricket way. */
export function wicketWords(kind: unknown, fielder?: unknown, bowler?: unknown): string {
  const f = typeof fielder === 'string' && fielder.trim() ? fielder.trim() : null;
  const b = typeof bowler === 'string' && bowler.trim() ? bowler.trim() : null;
  switch (String(kind ?? '').toLowerCase().replace(/[^a-z]/g, '')) {
    case 'bowled': return b ? `b ${b}` : 'bowled';
    case 'caught': return f && b ? `c ${f} b ${b}` : b ? `c & b ${b}` : 'caught';
    case 'lbw': return b ? `lbw b ${b}` : 'lbw';
    case 'runout': return f ? `run out (${f})` : 'run out';
    case 'stumped': return f && b ? `st ${f} b ${b}` : 'stumped';
    case 'hitwicket': return b ? `hit wicket b ${b}` : 'hit wicket';
    case 'retiredout': return 'retired out';
    // NEW-2 (E64): the rarer ways out, now on the pad's "Other dismissals…".
    case 'obstructingthefield': return 'obstructing the field';
    case 'handledtheball': return 'handled the ball';
    case 'hittheballtwice': return 'hit the ball twice';
    case 'timedout': return 'timed out';
    default: return '';
  }
}

/** A cricket delivery, wicket, extra or innings end; null for anything else. */
function cricketLine(eventType: string, p: Record<string, any>, ctx: CommentaryContext): TimelineLine | null {
  const out = (text: string, isWicket = false, isBoundary = false): TimelineLine => ({ text, isWicket, isBoundary });
  if (eventType === 'wicket' || (eventType === 'ball' && p.wicket)) {
    // F141: the batter OUT — a run-out can be of the batter at the other end.
    const batter = (eventType === 'wicket' && typeof p.out_batsman_name === 'string' && p.out_batsman_name) || p.batsman_name || p.batsmanName || p.player_name || p.batter || 'Batter';
    if (eventType === 'wicket' && !isDismissal(p.wicket_type ?? p.type)) {
      return out(String(p.wicket_type ?? '').toLowerCase().replace(/[^a-z]/g, '') === 'retirednotout'
        ? `Retired not out — ${batter}` // BUILD 3.4: the retire-at-N rule
        : `🩹 Retired hurt — ${batter}`);
    }
    const how = wicketWords(p.wicket_type ?? p.type, p.fielder_name, p.bowler_name);
    const off = p.off === 'wide' ? ' · off a wide' : p.off === 'no_ball' ? ' · off a no-ball' : p.off === 'bye' ? ' · while running byes' : p.off === 'leg_bye' ? ' · while running leg-byes' : ''; // F141 + E64 gaps G-05
    return out(`OUT! ${batter}${how ? ` — ${how}` : ''}${off}${p.runs != null && Number(p.runs) > 0 ? ` — ${plural(Number(p.runs), 'run', 'runs')}` : ''}`, true);
  }
  if (eventType === 'ball') {
    const runs = Number(p.runs ?? 0);
    let text: string;
    let boundary = false;
    // Audit #136: four runs RUN (the pad's long-press on 4 marks it) is not a boundary.
    if (runs === 4 && p.boundary === false) text = '4 runs, all run';
    else if (runs === 4) { text = 'FOUR!'; boundary = true; }
    else if (runs === 6) { text = 'SIX!'; boundary = true; }
    else if (runs === 0) text = 'Dot ball';
    else text = plural(runs, 'run', 'runs');
    // BUILD 3.14: box cricket — the ball hit the roof and the side loses runs.
    if (penaltyRunsOf(p)) { text = `Hit the roof · ${plural(penaltyRunsOf(p), 'run', 'runs')}`; boundary = false; }
    return out(ballWho(p, text), false, boundary);
  }
  if (eventType === 'extra') {
    // Audit #136: byes and leg byes the cricket way, and a wide or no-ball's runs.
    const runs = Math.max(0, Number(p.runs ?? 0) || 0);
    const pen = Number.isFinite(Number(p.penalty)) ? Number(p.penalty) : 1;
    let text: string;
    if (p.type === 'Wd') text = runs > 1 ? `${runs} wides` : 'Wide';
    else if (p.type === 'Nb') text = runs > pen ? `No ball · ${plural(runs - pen, 'run', 'runs')} off the bat` : 'No ball';
    else if (p.type === 'B') text = runs > 0 ? plural(runs, 'bye', 'byes') : 'Bye';
    else if (p.type === 'Lb') text = runs > 0 ? plural(runs, 'leg bye', 'leg byes') : 'Leg bye';
    else text = runs > 0 ? plural(runs, 'extra', 'extras') : 'Extra';
    return out(ballWho(p, text));
  }
  if (eventType === 'declaration') return out(`${possessive(p.team_side === 'B' ? ctx.teamB : ctx.teamA)} innings ended`); // V194
  return null;
}

/** Event types older apps sent before every sport had its own lines. */
function olderLine(eventType: string, p: Record<string, any>, ctx: CommentaryContext): TimelineLine | null {
  const out = (text: string, isWicket = false, isBoundary = false): TimelineLine => ({ text, isWicket, isBoundary });
  const team = typeof p.team_name === 'string' && p.team_name.trim() ? p.team_name.trim() : p.team_side === 'B' ? ctx.teamB : ctx.teamA;
  const who = typeof p.player === 'string' && p.player.trim() ? p.player.trim() : null;
  switch (eventType) {
    case 'goal': {
      const a = p.score_a ?? '';
      const b = p.score_b ?? '';
      return out(`⚽ GOAL! ${team} scores!${a !== '' ? ` ${a}–${b}` : ''}`, false, true); // audit #134: an en dash
    }
    case 'yellow_card': return out(`🟨 Yellow card${who ? ` for ${who}` : ''}`);
    case 'red_card': return out(`🟥 Red card${who ? ` for ${who}` : ''}`, true);
    case 'score':
    case 'point': {
      const pts = Number(p.points ?? p.runs ?? p.value ?? 1) || 1;
      return out(`${pts === 1 ? 'Point' : `${pts} points`} to ${team}`);
    }
    case 'basket': return out(`🏀 ${Number(p.points ?? 2) || 2}-pointer! ${team}`);
    case 'foul': return out(`Foul by ${team}${p.bonus ? ' — bonus free throws' : ''}`);
    case 'move': return out(`♟️ Move${Number.isInteger(p.moveNumber) ? ` ${p.moveNumber}` : ''}`);
    case 'timeout': return out(`⏸ Timeout — ${team}`);
    case 'assist': return out(`🅰️ Assist${who ? ` by ${who}` : ''}`);
    case 'sub': return out(`🔁 Substitution${who ? ` — ${who}` : ''}`);
    case 'queen': return out('👑 Queen pocketed');
    default: return null;
  }
}

const EVENT_WORDS: Record<string, string> = {
  note: '📝 Note', result: '🏁 Result', card: 'Card', period_change: 'End of the period', serve_swap: '🔁 Server changed',
  ball: 'Ball', extra: 'Extra', wicket: 'Wicket', declaration: 'Innings ended',
};

/** Anything nobody wrote a sentence for yet: its kind in plain words, and the side. */
function plainLine(eventType: string, p: Record<string, any>, ctx: CommentaryContext): string {
  const kind = typeof p.kind === 'string' && /^[A-Za-z][A-Za-z0-9_-]*$/.test(p.kind) ? p.kind : null;
  const what = kind === 'stat' && typeof p.stat === 'string' && /^[A-Za-z][A-Za-z0-9_-]*$/.test(p.stat) ? plainWords(p.stat)
    : kind ? plainWords(kind) : EVENT_WORDS[eventType] ?? (plainWords(eventType) || 'Update');
  const player = typeof p.player_name === 'string' && p.player_name.trim() ? p.player_name.trim() : null;
  const team = p.team_side === 'A' ? ctx.teamA : p.team_side === 'B' ? ctx.teamB : null;
  return `${what}${player || team ? ` — ${player && team && player !== team ? `${player} (${team})` : player ?? team}` : ''}`; // N-R7-206
}

/** The timeline line for one event, in every sport. */
/** N-R7-120: '🚫 Match abandoned — Rain' / '🚫 Match abandoned · Tigers go through (walkover)'.
 *  N-R7-121: one player 'goes through' (the note's walkover_one: the side is a single player). */
export function abandonLine(p: Record<string, any>, ctx: { teamA: string; teamB: string }): string {
  const through = p.walkover_side === 'A' ? ctx.teamA : p.walkover_side === 'B' ? ctx.teamB : null;
  const reason = typeof p.reason === 'string' ? p.reason.trim() : '';
  return `🚫 Match abandoned${through ? ` · ${through} ${p.walkover_one === true ? 'goes' : 'go'} through (walkover)` : ''}${reason ? ` — ${reason}` : ''}`;
}

/** N-R7-120: the abandon's reason as typed — one line, trimmed; '' when none. Longer than 200 → null (refused). */
export const ABANDON_REASON_MAX = 200;
export function abandonReasonOf(raw: unknown): string | null {
  if (raw == null) return '';
  if (typeof raw !== 'string') return null;
  const t = raw.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return t.length > ABANDON_REASON_MAX ? null : t;
}

export function timelineLine(eventType: string, payload: unknown, ctx: CommentaryContext): TimelineLine {
  const p: Record<string, any> = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload as Record<string, any> : {};
  // N-R7-120: an abandon from the pad (or Match Detail) ends the timeline in words, with its reason.
  if (eventType === 'note' && p.kind === 'abandoned') return { text: abandonLine(p, ctx), isWicket: false, isBoundary: false };
  if (ctx.sport === 'cricket') {
    const c = cricketLine(eventType, p, ctx);
    if (c) return c;
  }
  const line = sportCommentary(eventType, p, ctx);
  if (line) {
    return { text: line, isWicket: eventType === 'card' && p.kind === 'red', isBoundary: eventType === 'score' && p.kind === 'goal' };
  }
  if (eventType === 'note' && p.kind === 'receiver_swap') return { text: `↔ ${p.team_side === 'B' ? ctx.teamB : ctx.teamA}: receivers swapped`, isWicket: false, isBoundary: false }; // shown nowhere (silentOnTimeline), worded anyway
  return olderLine(eventType, p, ctx) ?? { text: plainLine(eventType, p, ctx), isWicket: false, isBoundary: false };
}

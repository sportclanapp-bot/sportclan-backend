/**
 * CH-020 (b) (Dipak, 16 Dec 2026) · correcting a Swiss round's result after a later round is paired. The later rounds
 * were paired on the old score (FIDE: pairings already made stand; a corrected result changes the scores and the
 * tie-breaks, not the published pairings), so before the correction is saved the organiser is told plainly:
 *   - which later rounds are already paired (published, waiting on the Pairings desk, or the knockout drawn from the
 *     table) and that they stay as they are;
 *   - what changes: the two players' points and places, and the tie-breaks of everyone who has played them;
 *   - which games are affected: every later game (or bye) of the two players.
 * The server refuses to start such a correction until the organiser has seen this (`later_rounds_ok`); the app shows it
 * in the "Correct this result?" sheet and on the question's "Correct it". Every Swiss: chess, carrom, and a team Swiss
 * of team ties (badminton, tennis, table tennis, pickleball) — not a round robin (its pairings are pre-set, 15.2).
 */
import { randomUUID } from 'crypto';
import { supabase } from './supabase';
import { writeSettings } from './settingsKeys';
import { ReadFailed } from './mustRead';
import { allRows } from './selectAll';
import { settingsOf, tiebreakLabel, tiebreakToken } from './tournamentSettings';
import { sportSlugOf } from './sportSlug';
import { normSportSlug } from './sportCache';

export type ImpactMatch = {
  id: string; round: number | null; match_no?: number | null; bracket?: string | null; status?: string | null;
  team_a_id: string | null; team_b_id: string | null; team_a_name?: string | null; team_b_name?: string | null;
  score_summary?: { bye?: boolean } | null;
};
export type ImpactGame = { round: number | null; board: number | null; a: string; b: string | null; status: 'not started' | 'in play' | 'finished' | 'abandoned' | 'cancelled' | 'waiting to publish' | 'knockout'; stage: 'swiss' | 'draft' | 'knockout' };
export type CorrectionImpact = {
  round: number;
  later_rounds: number[];
  draft_round: number | null;
  knockout: boolean;
  games: ImpactGame[];
  lines: string[];
};

const roundsWords = (rs: number[]): string => {
  if (rs.length === 1) return `Round ${rs[0]} is`;
  return `Rounds ${rs.slice(0, -1).join(', ')} and ${rs[rs.length - 1]} are`;
};
const possessive = (n: string) => (n.endsWith('s') ? `${n}’` : `${n}’s`);
// C1 (board audit): an abandoned / cancelled later game is said so (it read "(not started)").
const statusWords = (s: string | null | undefined): ImpactGame['status'] => (s === 'completed' ? 'finished' : s === 'live' || s === 'in_progress' || s === 'paused' ? 'in play'
  : s === 'abandoned' ? 'abandoned' : s === 'cancelled' ? 'cancelled' : 'not started');
const RACKET_TIES = ['badminton', 'tennis', 'tabletennis', 'pickleball'];
/**
 * C1 (board audit, 17 Dec 2026): the warning in the event's own words. A singles Swiss (chess, carrom) plays games on
 * boards ("Round 2 · Board 3 · A v B", "neither player"); carrom doubles: pairs; a team Swiss plays team matches — a
 * racket sport's team tie ("Tie 3", "neither team has a later tie paired"), team chess / carrom a match of boards
 * ("Match 3"; its boards are inside the match).
 */
export function impactWords(sport: string | null, entryKind: string | null | undefined): { unit: string; game: string; games: string; side: string; sides: string } {
  if (entryKind === 'team') {
    // the stored slug is 'table-tennis' (found by the B1 kit, 17 Dec 2026): compared normalised
    return RACKET_TIES.includes(normSportSlug(sport)) ? { unit: 'Tie', game: 'tie', games: 'ties', side: 'team', sides: 'teams' } : { unit: 'Match', game: 'match', games: 'matches', side: 'team', sides: 'teams' };
  }
  if (entryKind === 'doubles') return { unit: 'Board', game: 'game', games: 'games', side: 'pair', sides: 'pairs' };
  return { unit: 'Board', game: 'game', games: 'games', side: 'player', sides: 'players' };
}

/**
 * Pure: the impact of correcting `m` in a Swiss whose other matches are `ms` (not voided) and whose waiting draft is
 * `draft`. null when nothing later is paired (or not a Swiss round game). `nameOf` names a drafted player.
 */
export function correctionImpact(
  m: ImpactMatch,
  t: { format?: string | null; settings?: unknown; tiebreaker_rules?: unknown; entry_kind?: string | null },
  sport: string | null,
  ms: ReadonlyArray<ImpactMatch>,
  nameOf: (id: string) => string,
): CorrectionImpact | null {
  if (t.format !== 'swiss' || m.bracket === 'ko' || m.round == null) return null;
  const r = Number(m.round);
  const sw = settingsOf(t as { settings?: unknown }).swiss;
  const later = ms.filter((x) => x.id !== m.id && !x.bracket && Number(x.round ?? 0) > r);
  const laterRounds = [...new Set(later.map((x) => Number(x.round)))].sort((a, b) => a - b);
  const draft = sw?.draft && Number(sw.draft.round) > r ? sw.draft : null;
  const ko = ms.filter((x) => x.bracket === 'ko');
  if (!laterRounds.length && !draft && !ko.length) return null;
  const players = [m.team_a_id, m.team_b_id].filter((x): x is string => !!x);
  const mine = (x: ImpactMatch) => players.includes(x.team_a_id ?? '') || players.includes(x.team_b_id ?? '');
  const games: ImpactGame[] = [];
  for (const x of later.filter(mine).sort((p, q) => Number(p.round) - Number(q.round) || Number(p.match_no ?? 0) - Number(q.match_no ?? 0))) {
    const bye = x.score_summary?.bye === true || !x.team_b_id;
    games.push({ round: Number(x.round), board: bye ? null : Number(x.match_no ?? 0) + 1, a: x.team_a_name ?? 'Player', b: bye ? null : (x.team_b_name ?? 'Player'), status: statusWords(x.status), stage: 'swiss' });
  }
  if (draft) {
    draft.pairs.forEach((p, i) => { if (players.includes(p.white) || players.includes(p.black)) games.push({ round: draft.round, board: i + 1, a: nameOf(p.white), b: nameOf(p.black), status: 'waiting to publish', stage: 'draft' }); });
    if (draft.bye && players.includes(draft.bye)) games.push({ round: draft.round, board: null, a: nameOf(draft.bye), b: null, status: 'waiting to publish', stage: 'draft' });
  }
  for (const x of ko.filter(mine)) games.push({ round: null, board: null, a: x.team_a_name ?? 'TBD', b: x.team_b_name ?? 'TBD', status: 'knockout', stage: 'knockout' });

  const w = impactWords(sport, t.entry_kind);
  const lines: string[] = [];
  if (laterRounds.length) lines.push(`${roundsWords(laterRounds)} already paired, using this ${w.game}’s old result. Those pairings stay as they are — they are not paired again.`);
  if (draft) lines.push(`Round ${draft.round} is waiting on the Pairings desk, paired with the old result. It is not paired again: check it there before you publish it.`);
  if (ko.length) lines.push('The knockout was drawn from the table with the old result. It stays as it is.');
  const names = [m.team_a_name ?? 'Player', m.team_b_name ?? 'Player'];
  const tbs = (Array.isArray(t.tiebreaker_rules) ? t.tiebreaker_rules : []).map((x) => tiebreakToken(x)).filter((x): x is NonNullable<typeof x> => !!x)
    .map((tok) => tiebreakLabel(sport, tok));
  lines.push(`What changes: ${possessive(names[0]!)} and ${possessive(names[1]!)} points and places in the table${tbs.length ? `, and the tie-breaks (${tbs.join(', ')}) of everyone who has played them` : ''}.`);
  const gameWords = (g: ImpactGame) => g.stage === 'knockout' ? `Knockout · ${g.a} v ${g.b}`
    : g.b == null ? `Round ${g.round} · ${g.a} · bye${g.stage === 'draft' ? ' (waiting to publish)' : ''}`
      : `Round ${g.round} · ${w.unit} ${g.board} · ${g.a} v ${g.b} (${g.status})`;
  const Games = `${w.games[0]!.toUpperCase()}${w.games.slice(1)}`;
  lines.push(games.length ? `${Games} affected: ${games.map(gameWords).join('; ')}.` : `${Games} affected: neither ${w.side} has a later ${w.game} paired.`);
  return { round: r, later_rounds: laterRounds, draft_round: draft ? Number(draft.round) : null, knockout: ko.length > 0, games, lines };
}

/**
 * Board audit round 2 · R1: the gate's reads fail CLOSED. A read that fails is never taken for "nothing later is paired"
 * (the save, the opening and the sheet would go ahead unwarned): it throws this, and the callers answer 503 / say so.
 */
export class ImpactReadError extends ReadFailed {
  override readonly code = 'IMPACT_READ_FAILED';
  constructor(what: string, cause?: { message?: string } | null) { super(`the later rounds (${what})`, cause); this.name = 'ImpactReadError'; }
}
export const IMPACT_READ_FAILED = { error: 'Couldn’t check the later rounds just now, so nothing was saved. Try again.', code: 'IMPACT_READ_FAILED' } as const;

/** The pairing state a correction's warning was read with: rounds paired, the waiting round (its boards and bye), the knockout. */
export function swissPairingState(sw: { paired?: number; draft?: { round: number; pairs: ReadonlyArray<{ white: string; black: string }>; bye?: string | null } | null; koDrawn?: boolean } | null | undefined): string {
  return JSON.stringify([sw?.paired ?? 0, sw?.draft ? [sw.draft.round, sw.draft.pairs.map((p) => [p.white, p.black]), sw.draft.bye ?? null] : null, !!sw?.koDrawn]);
}

/** The impact for a match id (null: not a Swiss round game, or nothing later is paired). Throws ImpactReadError on a failed read. */
export async function correctionImpactOf(match: ImpactMatch & { tournament_id?: string | null }): Promise<CorrectionImpact | null> {
  return (await correctionImpactRead(match)).impact;
}

/**
 * The impact, and (a Swiss) the pairing state it was read with — the save fences the pairings on it (board audit round 2,
 * the A2 race: a round paired between this read and the save's writes is asked about, never saved over unseen).
 */
export async function correctionImpactRead(match: ImpactMatch & { tournament_id?: string | null }): Promise<{ impact: CorrectionImpact | null; tournamentId: string | null; state: string | null }> {
  const none = { impact: null, tournamentId: null, state: null };
  if (!match.tournament_id || match.bracket === 'ko' || match.round == null) return none;
  const cx = await swissContextRead(String(match.tournament_id));
  if (!cx) return none;
  const impact = correctionImpact(match, cx.t as never, cx.sport, cx.ms, cx.nameOf);
  return { impact, tournamentId: String(match.tournament_id), state: cx.state };
}

/** A Swiss's table as the warnings read it (null: not a Swiss). Throws ImpactReadError on a failed read. */
async function swissContextRead(tournamentId: string): Promise<{ t: Record<string, unknown>; sport: string | null; ms: ImpactMatch[]; nameOf: (id: string) => string; state: string } | null> {
  const { data: t, error: tErr } = await supabase.from('tournaments').select('id, format, settings, tiebreaker_rules, sport_id, entry_kind').eq('id', tournamentId).maybeSingle();
  if (tErr) throw new ImpactReadError('the tournament', tErr);
  if (!t || (t as { format?: string }).format !== 'swiss') return null;
  let ms: ImpactMatch[];
  try {
    ms = (await allRows(() => supabase.from('matches')
      .select('id, round, match_no, bracket, status, team_a_id, team_b_id, team_a_name, team_b_name, score_summary')
      .eq('tournament_id', tournamentId).is('voided_at', null))) as ImpactMatch[];
  } catch (e) { throw new ImpactReadError('the games', e as { message?: string }); }
  const names = new Map<string, string>();
  for (const x of ms) { if (x.team_a_id && x.team_a_name) names.set(x.team_a_id, x.team_a_name); if (x.team_b_id && x.team_b_name) names.set(x.team_b_id, x.team_b_name); }
  const sw = settingsOf(t as { settings?: unknown }).swiss;
  const draft = sw?.draft;
  const missing = draft ? [...draft.pairs.flatMap((p) => [p.white, p.black]), ...(draft.bye ? [draft.bye] : [])].filter((id) => !names.has(id)) : [];
  if (missing.length) {
    const { data: teams, error: nErr } = await supabase.from('teams').select('id, name').in('id', missing);
    if (nErr) throw new ImpactReadError('the players’ names', nErr);
    for (const x of (teams ?? []) as Array<{ id: string; name: string }>) names.set(x.id, x.name);
  }
  return { t: t as Record<string, unknown>, sport: await sportSlugOf((t as { sport_id?: string }).sport_id), ms, nameOf: (id) => names.get(id) ?? 'Player', state: swissPairingState(sw) };
}

/**
 * Dipak, 17 Dec 2026 (decision 1) · a points adjustment made mid-event in a Swiss: every round from 2 on was paired on
 * the table without it (round 1 is paired by rating / seed), a round may be waiting on the desk, the knockout drawn.
 * Pure: null when nothing the table paired is there yet.
 */
export function adjustmentImpact(
  teamId: string, teamName: string,
  t: { format?: string | null; settings?: unknown; entry_kind?: string | null },
  sport: string | null,
  ms: ReadonlyArray<ImpactMatch>,
  nameOf: (id: string) => string,
): CorrectionImpact | null {
  if (t.format !== 'swiss') return null;
  const sw = settingsOf(t as { settings?: unknown }).swiss;
  const later = ms.filter((x) => !x.bracket && Number(x.round ?? 0) >= 2);
  const laterRounds = [...new Set(later.map((x) => Number(x.round)))].sort((a, b) => a - b);
  const draft = sw?.draft && Number(sw.draft.round) >= 2 ? sw.draft : null;
  const ko = ms.filter((x) => x.bracket === 'ko');
  if (!laterRounds.length && !draft && !ko.length) return null;
  const mine = (x: ImpactMatch) => x.team_a_id === teamId || x.team_b_id === teamId;
  const games: ImpactGame[] = [];
  for (const x of later.filter(mine).sort((p, q) => Number(p.round) - Number(q.round) || Number(p.match_no ?? 0) - Number(q.match_no ?? 0))) {
    const bye = x.score_summary?.bye === true || !x.team_b_id;
    games.push({ round: Number(x.round), board: bye ? null : Number(x.match_no ?? 0) + 1, a: x.team_a_name ?? 'Player', b: bye ? null : (x.team_b_name ?? 'Player'), status: statusWords(x.status), stage: 'swiss' });
  }
  if (draft) {
    draft.pairs.forEach((p, i) => { if (p.white === teamId || p.black === teamId) games.push({ round: draft.round, board: i + 1, a: nameOf(p.white), b: nameOf(p.black), status: 'waiting to publish', stage: 'draft' }); });
    if (draft.bye === teamId) games.push({ round: draft.round, board: null, a: nameOf(draft.bye), b: null, status: 'waiting to publish', stage: 'draft' });
  }
  for (const x of ko.filter(mine)) games.push({ round: null, board: null, a: x.team_a_name ?? 'TBD', b: x.team_b_name ?? 'TBD', status: 'knockout', stage: 'knockout' });
  const w = impactWords(sport, t.entry_kind);
  const lines: string[] = [];
  if (laterRounds.length) lines.push(`${roundsWords(laterRounds)} already paired, using the table without this change. Those pairings stay as they are — they are not paired again.`);
  if (draft) lines.push(`Round ${draft.round} is waiting on the Pairings desk, paired without this change. It is not paired again: check it there before you publish it.`);
  if (ko.length) lines.push('The knockout was drawn from the table without this change. It stays as it is.');
  lines.push(`What changes: ${possessive(teamName)} points and place in the table.`);
  const gameWords = (g: ImpactGame) => g.stage === 'knockout' ? `Knockout · ${g.a} v ${g.b}`
    : g.b == null ? `Round ${g.round} · ${g.a} · bye${g.stage === 'draft' ? ' (waiting to publish)' : ''}`
      : `Round ${g.round} · ${w.unit} ${g.board} · ${g.a} v ${g.b} (${g.status})`;
  const Games = `${w.games[0]!.toUpperCase()}${w.games.slice(1)}`;
  lines.push(games.length ? `${Games} affected: ${games.map(gameWords).join('; ')}.` : `${Games} affected: none of ${possessive(teamName)} ${w.games} so far.`);
  return { round: 1, later_rounds: laterRounds, draft_round: draft ? Number(draft.round) : null, knockout: ko.length > 0, games, lines };
}

/** adjustmentImpact for a tournament id (null: not a Swiss / nothing paired on the table). Throws ImpactReadError. */
export async function adjustmentImpactRead(tournamentId: string, teamId: string): Promise<{ impact: CorrectionImpact | null; tournamentId: string | null; state: string | null }> {
  const cx = await swissContextRead(tournamentId);
  if (!cx) return { impact: null, tournamentId: null, state: null };
  return { impact: adjustmentImpact(teamId, cx.nameOf(teamId), cx.t as never, cx.sport, cx.ms, cx.nameOf), tournamentId, state: cx.state };
}

export type GateRefusal = { status: number; body: Record<string, unknown> };
/**
 * Dipak, 17 Dec 2026 (decision 1) · Void, Replay, Restore and a mid-event points adjustment ask exactly as a correction
 * does: with later Swiss rounds paired, refused (409 LATER_ROUNDS_PAIRED, the impact, `at`) until the organiser has seen
 * it (`later_rounds_ok`); a failed read refuses (503, never "nothing later"). Passed: the pairings are fenced on what was
 * read, so a round paired between this read and the write is asked about, never written over unseen.
 */
export async function laterRoundsGate(
  readIt: () => Promise<{ impact: CorrectionImpact | null; tournamentId: string | null; state: string | null }>,
  body: { later_rounds_ok?: unknown } | null | undefined,
  at: string,
): Promise<GateRefusal | null> {
  let read;
  try { read = await readIt(); } catch (e) { if (e instanceof ReadFailed) return { status: 503, body: { ...IMPACT_READ_FAILED } }; throw e; }
  // the warning seen is the one that stands now: a client that sends back the key it was shown (`later_rounds_key`) is
  // asked again when a round was paired while it was reading
  const shown = (body as { later_rounds_key?: unknown } | null | undefined)?.later_rounds_key;
  if (read.impact && (body?.later_rounds_ok !== true || (typeof shown === 'string' && shown !== impactKey(read.impact)))) {
    return { status: 409, body: { error: read.impact.lines.join(' '), code: 'LATER_ROUNDS_PAIRED', impact: read.impact, key: impactKey(read.impact), at } };
  }
  if (!read.tournamentId || !read.state) return null;
  if (await fenceSwissPairings(read.tournamentId, read.state)) return null;
  // paired (or re-paired) since the read: asked again with what stands now
  let again;
  try { again = await readIt(); } catch (e) { if (e instanceof ReadFailed) return { status: 503, body: { ...IMPACT_READ_FAILED } }; throw e; }
  return again.impact
    ? { status: 409, body: { error: again.impact.lines.join(' '), code: 'LATER_ROUNDS_PAIRED', impact: again.impact, key: impactKey(again.impact), at } }
    : { status: 409, body: { error: 'The pairings changed just now, so nothing was saved. Try again.', code: 'PAIRINGS_CHANGED', at } };
}
/** The match row a gate reads (its own read: a failure is a 503, never "not a Swiss game"). */
export const GATE_MATCH_COLS = 'id, tournament_id, round, match_no, bracket, status, team_a_id, team_b_id, team_a_name, team_b_name, score_summary';
export async function gateMatchRead(id: string): Promise<ImpactMatch & { tournament_id?: string | null }> {
  const { data, error } = await supabase.from('matches').select(GATE_MATCH_COLS).eq('id', id).maybeSingle();
  if (error) throw new ImpactReadError('the game', error);
  return (data ?? { id, round: null, team_a_id: null, team_b_id: null }) as ImpactMatch & { tournament_id?: string | null };
}

/**
 * Board audit round 2 (the A2 race) · the save's fence: written only while the Swiss's pairings are as the gate read them
 * (`state`), with a new token every pairing write checks against the one it read (sameSwissFence). false: something was
 * paired (or re-paired, or the knockout drawn) since the gate read — the save asks again instead.
 */
export async function fenceSwissPairings(tournamentId: string, state: string): Promise<boolean> {
  const w = await writeSettings(tournamentId, (cur) => (swissPairingState(cur.swiss) === state && cur.swiss
    ? { ...cur, swiss: { ...cur.swiss, fence: randomUUID().slice(0, 8) } } : null), { columns: { updated_at: new Date().toISOString() } });
  return w.ok;
}

/** A pairing write's narrow: only on the fence it read with the table (no correction's save began since). */
export function sameSwissFence<Q extends { eq(c: string, v: unknown): Q; is(c: string, v: null): Q }>(q: Q, sw: { fence?: string } | null | undefined): Q {
  return sw?.fence ? q.eq('settings->swiss->>fence', sw.fence) : q.is('settings->swiss->fence', null);
}

/**
 * A2 (board audit, 17 Dec 2026) · what the organiser was shown, as a key: the later rounds paired, a waiting round, the
 * knockout, and each affected game (round, board, who) — not the games' states (a later game finishing is not a new
 * pairing). Stored with the open correction (`before.later_key`) and compared at the save.
 */
export function impactKey(x: CorrectionImpact): string {
  return JSON.stringify([x.later_rounds, x.draft_round, x.knockout, x.games.map((g) => [g.round, g.board, g.a, g.b, g.stage])]);
}
/** Was this impact the one shown when the correction was opened? (No warning stored = nothing was shown.) */
export function impactSeen(now: CorrectionImpact, before: { later?: string[] | null; later_key?: string | null } | null | undefined): boolean {
  if (!before?.later?.length) return false;
  if (before.later_key) return before.later_key === impactKey(now);
  return before.later.join('\n') === now.lines.join('\n'); // a correction opened before the key was kept
}

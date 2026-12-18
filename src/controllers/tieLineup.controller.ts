/**
 * Badminton 7.16 (Oct 2026) · a team tie's order: each side's captain names who
 * plays each rubber (S1 D1 S2 D2 S3) before the tie. As in BWF team events the
 * orders are exchanged together — a side's order stays hidden from the other
 * side until both are in (the organiser and umpire see both). It locks when the
 * tie starts. A player plays at most one singles and one doubles; the two
 * doubles pairs differ. Stored on match_participants (role "tie:S1,D2"), so
 * the scoring pad and the stats read the players as for any match.
 *
 * Stage 9 · T3: any tie sport and the organiser's own list (tieCore) — each
 * match's key, name and singles/doubles from the tie; "a player plays one
 * singles and one doubles at most" unless the tie lets players repeat; a
 * match for pairs "90+" checks the pair's combined age.
 *
 * Stage 10 · TT1: positions — a tie whose matches name A, B, C (and X, Y, Z):
 * a captain names each position once ({ positions: { "1": id, … } }) and the
 * matches follow; the same position is the same player everywhere, so the
 * "one singles at most" rule is only for the free-choice matches. The fixture's
 * first-named team takes A, B, C; the other X, Y, Z. The Corbillon and the
 * Swaythling are position orders (their line-ups couldn't be saved before).
 *
 * Stage 10 · TT1b: who names A, B, C is the toss (ITTF: the winner chooses) or
 * the organiser's pick, recorded before either order (matches.tie_toss); with
 * none, the first-named side names A, B, C as before. PUT /matches/:id/tie-toss.
 *
 * Stage 11 follow-up: a trump tie (rules.tie.trump, badminton's PBL) — each side
 * gives its trump match with its order ({ trump: key }); it counts double for
 * that side. Hidden from the other side until both orders are in, like the
 * orders (match_tie_trumps).
 */
import { deleteMatching, deleteWithReason } from '../utils/softDelete';
import { Request, Response } from 'express';
import { randomUUID } from 'crypto';
import { supabase } from '../utils/supabase';
import { mustRead } from '../utils/mustRead'; // board audit round 2 (class sweep): a gate's read fails closed
import { isUuid } from '../utils/uuid';
import { isTournamentOrganiser } from '../utils/tournamentAuth';
import { isTeamManager } from '../utils/teamAuth';
import { getSport } from '../utils/sportCache';
import { rubberPlayers, tieSpecOf, type MatchRules } from '../utils/matchRules';
import { expandPositions, letterSideOf, positionsOf, positionsProblem, tieTossOf, tieTossProblem, tieTossText, tieTrumpProblem, tieTrumpText, type TieSpec, type TieToss } from '../utils/tieCore';
import { setTrump, trumpsFor } from '../utils/tieTrumps';
import { ageOn } from '../utils/tournamentSettings';
import { notifyUsers } from '../utils/notify';
import { invokeController } from '../utils/invokeController';
import { selectAll } from '../utils/selectAll';
import { dobPrint, dobPrivacyFor } from '../utils/privateAttrs'; // re-audit round 9 N7
import { matchSideLabels, matchSideTexts, sideTexts, UNNAMED_SIDE } from '../utils/matchNames';
import { shortLineupRefusal } from '../utils/walkoverRules';
import { fewestPlayersFor, tieOrderNeeds } from './squads.controller';
import { pagedRead } from '../utils/selectAll';

type Side = 'A' | 'B';
type Lineup = Record<string, string[]>;
const TIE = 'tie:';

/** "tie:S1,D2" → ['S1','D2']. */
export const rubbersOfRole = (role: string | null | undefined): string[] => (role && role.startsWith(TIE) ? role.slice(TIE.length).split(',').filter(Boolean) : []);

/** Pure: what's wrong with an order, or null. `members` = the side's team. (A standard order: S1, D1, …) */
export function tieLineupProblem(order: string[], lineup: unknown, members: Set<string>): string | null {
  return tieSpecLineupProblem({ rubbers: order.map((k) => ({ key: k, label: k, players: rubberPlayers(k) })), win: 'first' }, lineup, members);
}

/** Stage 9 · T3 · the same for any tie: each match by its key, named by its label. */
/** `side` is the letters this side names ('A' = A, B, C; 'B' = X, Y, Z — see letterSideOf). */
export function tieSpecLineupProblem(spec: TieSpec, lineup: unknown, members: Set<string>, side: Side = 'A'): string | null {
  if (!lineup || typeof lineup !== 'object' || Array.isArray(lineup)) return 'Name who plays each rubber.';
  const l = lineup as Record<string, unknown>;
  const keys = spec.rubbers.map((r) => r.key);
  const extra = Object.keys(l).find((k) => !keys.includes(k));
  if (extra) return `This tie has no rubber “${extra}”.`;
  const count = new Map<string, { s: number; d: number }>();
  for (const r of spec.rubbers) {
    const ids = l[r.key];
    const need = r.players;
    if (!Array.isArray(ids) || ids.length !== need || ids.some((x) => typeof x !== 'string')) return `${r.label} needs ${need === 1 ? 'a player' : 'two players'}.`;
    if (new Set(ids).size !== ids.length) return `${r.label} needs two different players.`;
    for (const u of ids as string[]) {
      if (!members.has(u)) return `Everyone in the order has to be in the team (${r.label}).`;
      const c = count.get(u) ?? { s: 0, d: 0 };
      // Stage 10 · TT1: a match by positions repeats players by design.
      if (r.a && r.b) continue;
      if (need === 1) c.s++; else c.d++;
      count.set(u, c);
      if (!spec.repeatPlayers && c.s > 1) return 'A player plays one singles at most.';
      if (!spec.repeatPlayers && c.d > 1) return 'A player plays one doubles at most.';
    }
  }
  return positionsProblem(spec, side, l as Record<string, string[]>);
}

async function load(id: string) {
  const { data: m } = await supabase.from('matches')
    .select('id, sport_id, tournament_id, status, rules, team_a_id, team_b_id, team_a_name, team_b_name, umpire_id, created_by, tie_toss')
    .eq('id', id).maybeSingle();
  if (!m) return null;
  const row = m as { id: string; sport_id: string; tournament_id: string | null; status: string; rules: Partial<MatchRules> | null; team_a_id: string | null; team_b_id: string | null; team_a_name: string | null; team_b_name: string | null; umpire_id: string | null; created_by: string | null; tie_toss: unknown };
  const slug = (await getSport(row.sport_id))?.slug ?? null;
  const spec = tieSpecOf(slug, row.rules);
  return { m: row, spec, order: spec ? spec.rubbers.map((r) => r.key) : null, toss: tieTossOf(row.tie_toss) };
}

const hasPositions = (spec: TieSpec) => spec.rubbers.some((r) => r.a && r.b);

/** Board audit (class sweep): a failed read is never "no line-up" — it throws (mustRead), paged. Re-audit round 8 N2
 *  (p5-sec3) asked for that on the approval's re-check (`strict`); the board's strict read gives it on every path. */
async function lineupsOf(matchId: string, /** round 8 N2: a failed read throws (the approval's re-check) */ strict = false): Promise<Record<Side, Lineup | null>> {
  const data = await mustRead(pagedRead(() => supabase.from('match_participants').select('user_id, team_side, role').eq('match_id', matchId)), 'the line-ups');
  const out: Record<Side, Lineup | null> = { A: null, B: null };
  for (const p of (data ?? []) as Array<{ user_id: string; team_side: Side | null; role: string | null }>) {
    if (!p.team_side) continue;
    for (const r of rubbersOfRole(p.role)) {
      const l = (out[p.team_side] ??= {});
      (l[r] ??= []).push(p.user_id);
    }
  }
  return out;
}

const complete = (spec: TieSpec, l: Lineup | null) => !!l && spec.rubbers.every((r) => (l[r.key]?.length ?? 0) === r.players);

/** SEC-W-3i (re-audit round 7 B1): a tie's "pairs N+ combined" numbers, by match key ({ D1: 90 }); {} for none.
 *  SEC-W-3k (round 7 class sweep): a match played by positions keeps its positions with its number
 *  ({ D1: { n: 90, a: [1, 2], b: [1, 3] } }) — moving them re-pairs an order as much as moving the number does. */
export type PairAgeRules = Record<string, number | { n: number; a: number[] | null; b: number[] | null }>;
export function pairAgeRulesOf(spec: TieSpec | null | undefined): PairAgeRules {
  const out: PairAgeRules = {};
  for (const r of spec?.rubbers ?? []) {
    if (r.pairAgeMin == null) continue;
    out[r.key] = r.a || r.b ? { n: r.pairAgeMin as number, a: r.a ?? null, b: r.b ?? null } : r.pairAgeMin as number;
  }
  return out;
}

/** SEC-W-3i (re-audit round 7 B1): a tie's "pairs N+ combined" numbers are fixed once an order is given — a side's
 *  order saved, or any ask of the match (any status). The tie's version of the events' lock (R1). They used to stay
 *  editable by the creator, the umpire or the organiser until the start: a replay checked the private captain's
 *  snapshotted date against the number as it was NOW, and moving it between an asked partner's retries read his age
 *  to the year. True = refuse the change; a failed read counts as locked. */
export async function tieRulesLocked(matchId: string, slug: string | null, before: unknown, after: unknown): Promise<boolean> {
  const a = pairAgeRulesOf(tieSpecOf(slug, before as Partial<MatchRules> | null));
  const b = pairAgeRulesOf(tieSpecOf(slug, after as Partial<MatchRules> | null));
  if (canon(a) === canon(b)) return false;
  const { data: asks, error } = await supabase.from('tie_fit_asks').select('id').eq('match_id', matchId).limit(1);
  if (error) return true;
  if (((asks ?? []) as unknown[]).length) return true;
  const { data: rows, error: pErr } = await supabase.from('match_participants').select('id').eq('match_id', matchId).like('role', `${TIE}%`).limit(1);
  if (pErr) return true;
  return ((rows ?? []) as unknown[]).length > 0;
}

// GET /matches/:id/tie-lineup
export async function getTieLineup(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const id = String(req.params.id);
    if (!isUuid(id)) return res.status(404).json({ error: 'Match not found' });
    const got = await load(id);
    if (!got) return res.status(404).json({ error: 'Match not found' });
    const { m, order, spec, toss } = got;
    if (!order || !spec) return res.status(400).json({ error: 'This match isn’t a team tie with an order.', code: 'NOT_A_TIE' });
    const official = m.umpire_id === userId || (!!m.tournament_id && (await isTournamentOrganiser(m.tournament_id, userId)));
    const tossBy = await canRecordToss(m, userId);
    const can: Record<Side, boolean> = {
      A: official || (await isTeamManager(m.team_a_id, userId)),
      B: official || (await isTeamManager(m.team_b_id, userId)),
    };
    const ups = await lineupsOf(id);
    const inA = complete(spec, ups.A); const inB = complete(spec, ups.B);
    const open = m.status !== 'scheduled' || (inA && inB);
    const seeA = official || can.A || open; const seeB = official || can.B || open;
    const ids = [...new Set([...(seeA ? Object.values(ups.A ?? {}).flat() : []), ...(seeB ? Object.values(ups.B ?? {}).flat() : [])])];
    // The team lists for the sides this user sets.
    const members: Record<Side, Array<{ id: string; name: string }>> = { A: [], B: [] };
    const teamOf: Record<Side, string | null> = { A: m.team_a_id, B: m.team_b_id };
    const memIds: Record<Side, string[]> = { A: [], B: [] };
    for (const s of ['A', 'B'] as Side[]) {
      if (!can[s] || !teamOf[s] || m.status !== 'scheduled') continue;
      const { data } = await pagedRead(() => supabase.from('team_members').select('user_id').eq('team_id', teamOf[s]!));
      memIds[s] = ((data ?? []) as Array<{ user_id: string }>).map((r) => r.user_id);
    }
    const all = [...new Set([...ids, ...memIds.A, ...memIds.B])];
    const { data: us } = all.length ? await supabase.from('users').select('id, name, username').in('id', all) : { data: [] };
    const nameOf = new Map(((us ?? []) as Array<{ id: string; name: string | null; username: string | null }>).map((u) => [u.id, u.name || u.username || 'Player']));
    for (const s of ['A', 'B'] as Side[]) members[s] = memIds[s].map((u) => ({ id: u, name: nameOf.get(u) ?? 'Player' }));
    const named = (l: Lineup | null) => (l ? Object.fromEntries(order.map((r) => [r, (l[r] ?? []).map((u) => ({ id: u, name: nameOf.get(u) ?? 'Player' }))])) : null);
    // Stage 11 follow-up: the trump picks, seen as the orders are.
    const trumps = spec.trump ? await trumpsFor(id) : null;
    const shownTrumps = { ...(seeA && trumps?.A ? { A: trumps.A } : {}), ...(seeB && trumps?.B ? { B: trumps.B } : {}) };
    // E64 final F-44: the different players each side's order needs (the tournament's fewest players), or null.
    const minP = m.tournament_id && !spec.series ? await fewestPlayersFor(m.tournament_id) : null; // L3 FA-N6: not a series
    // E64 final h: the toss / trump lines name registered teams too (a team match stores no names), never "Team A".
    const sideLabel = await matchSideLabels(m as never);
    const sideText = sideTexts(sideLabel);
    // SEC-W-3d: the viewer's own waiting confirms (a pairing in a "pairs N+ combined" match) — theirs alone
    const { data: myAsks } = m.status === 'scheduled' ? await supabase.from('tie_fit_asks').select('id, side, detail').eq('match_id', id).eq('user_id', userId).eq('status', 'pending') : { data: [] };
    const asks = (myAsks ?? []) as Array<{ id: string; side: Side; detail: { rubbers?: string[]; partners?: string[] } | null }>;
    const pIds = [...new Set(asks.flatMap((a) => a.detail?.partners ?? []))];
    const { data: pUs } = pIds.length ? await supabase.from('users').select('id, name, username').in('id', pIds) : { data: [] };
    const pName = new Map(((pUs ?? []) as Array<{ id: string; name: string | null; username: string | null }>).map((u) => [u.id, u.name || u.username || 'Player']));
    return res.json({
      fit_asks: asks.map((a) => ({ id: a.id, side: a.side, rubbers: a.detail?.rubbers ?? [], partners: (a.detail?.partners ?? []).map((u) => pName.get(u) ?? 'Player') })),
      sport: (await getSport(m.sport_id))?.slug ?? null, // BD-6 review SF-6: the app links badminton's tie help by sport
      order,
      min_players: minP ? { A: tieOrderNeeds(spec, letterSideOf('A', toss), minP), B: tieOrderNeeds(spec, letterSideOf('B', toss), minP) } : null,
      // Stage 9 · T3: each match's name, singles/doubles and any combined age.
      rubbers: spec.rubbers,
      repeat_players: spec.repeatPlayers === true,
      // Stage 10 · TT1: the positions each side names (A, B, C… / X, Y, Z…), empty without.
      // TT1b: by the toss — the side that names X, Y, Z gets the X positions.
      positions: { A: positionsOf(spec, letterSideOf('A', toss)), B: positionsOf(spec, letterSideOf('B', toss)) },
      letters: { A: letterSideOf('A', toss), B: letterSideOf('B', toss) },
      toss: hasPositions(spec) ? {
        recorded: toss,
        text: tieTossText(spec, toss, sideText),
        // Before either order, and before the tie starts.
        can_record: tossBy && m.status === 'scheduled' && !ups.A && !ups.B,
      } : null,
      locked: m.status !== 'scheduled',
      // Stage 11 follow-up: a trump tie — each side's pick (as its order is seen) and the line for both.
      trump: spec.trump === true,
      trump_loss: spec.trump === true && spec.trumpLoss === true, // 2.14: a lost trump costs a point
      trump_text: spec.trump ? tieTrumpText(spec, shownTrumps, sideText) : null,
      // E64 final h: a registered team's name (it was null → the app's "Team A").
      sides: {
        A: { name: sideLabel.a, submitted: inA, can_set: can.A && m.status === 'scheduled', lineup: seeA ? named(ups.A) : null, members: members.A, trump: shownTrumps.A ?? null },
        B: { name: sideLabel.b, submitted: inB, can_set: can.B && m.status === 'scheduled', lineup: seeB ? named(ups.B) : null, members: members.B, trump: shownTrumps.B ?? null },
      },
    });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

// PUT /matches/:id/tie-lineup  { side: 'A'|'B', lineup: { S1: [id], D1: [id, id], … } }
export async function setTieLineup(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const id = String(req.params.id);
    if (!isUuid(id)) return res.status(404).json({ error: 'Match not found' });
    const side = req.body?.side as Side;
    if (side !== 'A' && side !== 'B') return res.status(400).json({ error: 'Say which side this order is for.', code: 'BAD_SIDE' });
    const got = await load(id);
    if (!got) return res.status(404).json({ error: 'Match not found' });
    const { m, order, spec, toss } = got;
    if (!order || !spec) return res.status(400).json({ error: 'This match isn’t a team tie with an order.', code: 'NOT_A_TIE' });
    const letters = letterSideOf(side, toss); // TT1b: A, B, C or X, Y, Z, by the toss
    const teamId = side === 'A' ? m.team_a_id : m.team_b_id;
    if (!teamId) return res.status(409).json({ error: 'This side isn’t known yet.', code: 'SIDES_UNKNOWN' });
    const official = m.umpire_id === userId || (!!m.tournament_id && (await isTournamentOrganiser(m.tournament_id, userId)));
    if (!official && !(await isTeamManager(teamId, userId))) return res.status(403).json({ error: 'Only this side’s captain (or the organiser) gives its order.' });
    if (m.status !== 'scheduled') return res.status(409).json({ error: 'The tie has started, so the order is fixed.', code: 'LINEUP_LOCKED' });
    const { data: mem } = await pagedRead(() => supabase.from('team_members').select('user_id').eq('team_id', teamId));
    const members = new Set(((mem ?? []) as Array<{ user_id: string }>).map((r) => r.user_id));
    // Stage 10 · TT1: positions named once fill their matches; the free choices come as before.
    const posIn = req.body?.positions;
    const lineup: Lineup = posIn && typeof posIn === 'object' && !Array.isArray(posIn)
      ? expandPositions(spec, letters, Object.fromEntries(Object.entries(posIn as Record<string, unknown>).filter(([, v]) => typeof v === 'string')) as Record<string, string>, (req.body?.lineup ?? {}) as Lineup)
      : req.body?.lineup as Lineup;
    const bad = tieSpecLineupProblem(spec, lineup, members, letters);
    if (bad) return res.status(400).json({ error: bad, code: 'BAD_LINEUP' });
    // Stage 12 · CH5: a fixed board order — the squad's numbers (1 = top board) go down the boards.
    if (spec.boardOrder && m.tournament_id) {
      const sq = await mustRead(pagedRead(() => supabase.from('tournament_squads').select('user_id, jersey_number').eq('tournament_id', m.tournament_id).eq('team_id', teamId).is('removed_at', null)), 'the squad\u2019s board order');
      const rank = new Map(((sq ?? []) as Array<{ user_id: string | null; jersey_number: number | null }>).filter((r) => r.user_id && r.jersey_number != null).map((r) => [r.user_id!, r.jersey_number!]));
      if (rank.size) {
        const seq = spec.rubbers.map((r) => (lineup as Record<string, string[]>)[r.key]?.[0]).filter((u): u is string => !!u);
        const unranked = seq.find((u) => !rank.has(u));
        if (unranked) return res.status(400).json({ error: 'Every player on a board needs a board-order number in the squad.', code: 'BOARD_ORDER' });
        for (let k = 1; k < seq.length; k++) {
          if (rank.get(seq[k]!)! < rank.get(seq[k - 1]!)!) {
            return res.status(400).json({ error: `The board order is fixed: board ${k + 1}’s player is above board ${k}’s in the squad.`, code: 'BOARD_ORDER' });
          }
        }
      }
    }
    // Stage 11 follow-up: a trump tie's order comes with the side's trump match.
    const trumpKey = req.body?.trump;
    if (spec.trump) {
      const tbad = tieTrumpProblem(spec, trumpKey);
      if (tbad) return res.status(400).json({ error: tbad, code: 'BAD_TRUMP' });
    }
    // Stage 9 · T3: a match for pairs "90+" — the pair's combined age today.
    // SEC-W-3d (re-audit B1-b, 14 Dec 2026): it read both birth dates (show_dob ignored) and answered "… add up to
    // 52" — and a captain can put any account on their team, pair themself with it and subtract their own age. Now no
    // refusal states a sum or anyone else's age or profile, and a birth date that isn't the setter's to read (private,
    // or not on the profile) isn't checked by the setter: that player confirms the pairing themselves (tie_fit_asks) —
    // the setter sees the same words whatever the ages, nothing is saved until they confirm, and their confirm replays
    // this order with them as the one acting (the pair's check is theirs; its refusal goes to them alone).
    const fit = (req as { internal?: { fitActor?: string; fitAsk?: string; fitAgeOn?: string; fitDobs?: Record<string, string | null>; fitClaim?: string; fitDetail?: Record<string, unknown> | null; putBack?: { rows: string[]; set_ages?: Record<string, unknown> | null; set_rules?: unknown; set_letters?: unknown } } }).internal ?? {};
    const actor = fit.fitActor ?? userId;
    // SEC-W-3e (re-audit round 3 G1): replayed from a confirm, the ages are taken on the day the order was set (waiting
    // for someone's birthday and trying again gives nothing new)
    const ageDay = ageDayOf(fit.fitAgeOn) ?? new Date();
    const request = tieFitRequest(side, req.body);
    const aged = spec.rubbers.filter((r) => r.pairAgeMin != null);
    const toAsk = new Map<string, { rubbers: string[]; partners: string[] }>(); // player → what they confirm
    // SEC-W-3f (re-audit round 4 B1): every birth date this request decides on, read once (the check, who counts as
    // confirmed, what a new ask is bound to) — a second read let a save landing between them split the decision
    let dobOf: (u: string) => string | null = () => null;
    // SEC-W-3h (re-audit round 6 B1; Dipak's root fix, 14 Dec 2026): every age check of an order uses the birth dates
    // as they were when the order was SET — the public ones too. The setter's set snapshots each date its check read
    // (his own, and every date public then) on the asks it makes (`set_ages`, server-only rows). A replay (someone
    // else's confirm) reads the setter's and the then-public players' dates from that snapshot, never as they are now:
    // a teammate moving their public date (or making a private one public) between a third player's retries used to
    // re-check the private captain's rubber against each new date — one more bit of his age a retry.
    // re-audit round 7 N2: kept as each player's AGE on the order's day (`set_ages`) — all a replay needs — never the
    // raw date (the snapshot rows outlived the accounts whose dates they held)
    const setAges: Record<string, number> = {};
    let lapse = false; // a replay that can't be decided on what the setter's set bound: the "needs setting again" branch
    // SEC-W-3 root fix: an approved date-of-birth change since the set made this order fail (revalidateTieOrders): a
    // replay decides nothing on it — the "needs setting again" branch, before any check runs
    if (fit.fitActor && typeof fit.fitDetail?.stale === 'string') lapse = true;
    // SEC-W-3i (re-audit round 7 B1): the "pairs N+" numbers are stored with the order (`set_rules`); a replay or a
    // put-back whose numbers aren't the ones the setter's set checked takes the neutral branch before any check runs
    // (the numbers lock once an order or ask exists — tieRulesLocked; this is the defence in depth)
    const setRules = pairAgeRulesOf(spec);
    if (fit.fitActor && canon(fit.fitDetail?.set_rules ?? null) !== canon(setRules)) lapse = true;
    if (fit.putBack && canon(fit.putBack.set_rules ?? null) !== canon(setRules)) return res.json({ ok: true, saved: false });
    // SEC-W-3k (round 7 class sweep): and the letters this side named by (the toss): a toss recorded after the set
    // re-pairs a positions order — the toss is refused once an order or ask exists; this is the defence in depth
    if (fit.fitActor && (fit.fitDetail?.set_letters ?? null) !== letters) lapse = true;
    if (fit.putBack && (fit.putBack.set_letters ?? null) !== letters) return res.json({ ok: true, saved: false });
    if (aged.length && !lapse) {
      const ids = [...new Set(aged.flatMap((r) => lineup[r.key] ?? []))];
      // replayed from a confirm: the players who confirmed this same order, and whoever set it, consented to its check
      const accepted = fit.fitActor ? await tieFitAccepted(id, side, request) : [];
      const us = await mustRead(supabase.from('users').select('id, name, username, dob, show_dob').in('id', [...new Set([...ids, ...accepted.flatMap(boundTo)])]), 'the players\u2019 ages');
      const user = new Map(((us ?? []) as Array<{ id: string; name: string | null; username: string | null; dob: string | null; show_dob?: boolean | null }>).map((u) => [u.id, u]));
      // the one confirming (and her partners): the birth dates her accept read and checked her fingerprint on — not again
      for (const [u, d] of Object.entries(fit.fitDobs ?? {})) { const x = user.get(u); if (x) user.set(u, { ...x, dob: d }); }
      dobOf = (u) => user.get(u)?.dob ?? null;
      const confirmed = tieFitConfirmed(id, accepted, dobOf);
      // re-audit round 9 N7: whose date is private toward the setter — decided in the one private-attribute module
      const privTo = await dobPrivacyFor([userId, actor], [...user.keys()]);
      // N4: a put-back decides on the crossing set's own snapshot (the dates his set read), like a replay on its set's
      const snapped = (fit.fitActor ? fit.fitDetail?.set_ages : fit.putBack ? fit.putBack.set_ages : null) as Record<string, unknown> | null | undefined;
      const atSet = (u: string): number | null => (snapped && typeof snapped[u] === 'number' && Number.isFinite(snapped[u]) ? snapped[u] as number : null);
      /** the date a check reads: the one acting's own (bound to her ask); on a replay, the setter's set's snapshot */
      const ageAt = (u: string): number | null => (((fit.fitActor && u !== actor) || fit.putBack) && atSet(u) != null ? atSet(u) : (dobOf(u) ? ageOn(dobOf(u) as string, ageDay) : null));
      for (const r of aged) {
        const ids2 = lineup[r.key] ?? [];
        const pair = ids2.map((u) => user.get(u));
        const nm = (i: number) => pair[i]?.name || pair[i]?.username || 'A player';
        const mine = ids2.indexOf(actor);
        if (mine >= 0 && !pair[mine]?.dob) return res.status(400).json({ error: `Your profile doesn’t list your date of birth, and ${r.label} is for pairs ${r.pairAgeMin}+ combined. Add it to your profile first.`, code: 'PAIR_AGE' });
        // the setter's own set: his own date and the dates public NOW (snapshotted for its replays). A replay: the one
        // acting, the dates the setter's set read (its snapshot), and players who confirmed this order (bound to theirs)
        const readable = (u: string, i: number) => (fit.putBack ? atSet(u) != null : u === actor || (fit.fitActor
          ? (atSet(u) != null || (!!pair[i]?.dob && confirmed.has(u)))
          : (!!pair[i]?.dob && !privTo(pair[i]))));
        const unread = ids2.filter((u, i) => !readable(u, i));
        if (!fit.fitActor && !fit.putBack) for (const u of ids2) { const a = !unread.includes(u) && dobOf(u) ? ageOn(dobOf(u) as string, ageDay) : null; if (a != null) setAges[u] = a; }
        if (unread.length) {
          for (const u of unread) {
            const a = toAsk.get(u) ?? { rubbers: [], partners: [] };
            a.rubbers.push(r.label); a.partners.push(...ids2.filter((x) => x !== u));
            toAsk.set(u, a);
          }
          continue;
        }
        const ages = ids2.map(ageAt);
        const sum = (ages[0] as number) + (ages[1] as number);
        // SEC-W-3h, defence in depth: a replay never answers a refusal about a match the one acting isn't in (on the
        // snapshot it can't fail — the setter's set passed it); were it reached, the neutral lapse instead
        if (sum < (r.pairAgeMin as number) && ((fit.fitActor && mine < 0) || fit.putBack)) { lapse = true; continue; }
        if (sum < (r.pairAgeMin as number)) return res.status(400).json({ error: `${r.label} is for pairs ${r.pairAgeMin}+ combined, and ${nm(0)} and ${nm(1)} are under it together.`, code: 'PAIR_AGE' }); // Q15: no ages, no sum
      }
    }
    // E64 final F-44 (Dipak's decision 44 change, 1 Dec 2026): a tournament's fewest players holds for a team tie's
    // order too — the different players a side names across its matches (never more than its order can name).
    // L3 FA-N6: a best-of-N series counts its match line-up (as the start check does), not an order.
    if (m.tournament_id && !spec.series) {
      const min = await fewestPlayersFor(m.tournament_id);
      const need = min ? tieOrderNeeds(spec, letters, min) : 0;
      const named = new Set(Object.values(lineup as Lineup).flat()).size;
      if (need && named < need) {
        const nm = await matchSideLabels(m as never);
        const why = shortLineupRefusal((side === 'A' ? nm.a : nm.b) ?? (side === 'A' ? m.team_a_name : m.team_b_name) ?? UNNAMED_SIDE[side], named, need);
        if (why) return res.status(409).json({ error: why, code: 'TOO_FEW_PLAYERS', min_players: need });
      }
    }
    // F-1c (the tie's analogue, round-4 class sweep): replayed from a confirm, its ask is claimed by compare-and-set
    // before anything is written — an order set again meanwhile (which cancels the waiting asks) wins; this replay
    // writes nothing (it used to cancel the new order's asks and save the old order over it)
    // F-1d (re-audit round 5 N1): the claim is marked (`detail.claim`) until the confirm is done, and holds only for the
    // ask as her accept read it (not re-bound by the setter meanwhile)
    if (fit.fitAsk) {
      let q = supabase.from('tie_fit_asks').update({ status: 'accepted', decided_at: new Date().toISOString(), detail: { ...(fit.fitDetail ?? {}), claim: fit.fitClaim ?? null } }).eq('id', fit.fitAsk).eq('status', 'pending');
      for (const k of ['asked_dob', 'age_on', 'stale']) { const v = fit.fitDetail?.[k]; q = typeof v === 'string' ? q.eq(`detail->>${k}`, v) : q.is(`detail->>${k}`, null); }
      const { data: claimed } = await q.select('id');
      if (!((claimed ?? []) as unknown[]).length) return res.status(409).json({ error: 'This request was already answered, or the order was set again.', code: 'ASK_CLOSED' });
    } else if (!fit.putBack) {
      // F-1d: the setter's own set wins over a confirm of an earlier order still going through — its claim is over
      // (that replay writes nothing if it hasn't yet; if it already wrote, it puts this order back: `crossed`)
      // (N3: a put-back is no set of his — it crosses nothing)
      await crossClaims(id, side, userId, request, setAges, setRules, letters);
    }
    // SEC-W-3g (re-audit round 5 G1): replayed from a confirm, nobody is asked afresh and no ask is bound again. A
    // replay is the setter's order run on someone else's confirm, not a new act of the setter — it used to ask any
    // player whose consent had lapsed by her own act (a confirmation lapsed by moving her own birth date, a decline, a
    // date made private since) afresh, bound to the date she has NOW: two team accounts of one person took turns moving
    // their own dates, and each turn read the private captain's age against a new date with no act of his. Now the
    // players still asked about this same order stay asked (their asks keep what the setter's set bound them to); one
    // whose consent lapsed isn't asked: the confirm is recorded, nothing is saved, and the setter is told the order
    // needs setting again (one neutral line — no name, age or reason). Only the setter's own set asks afresh.
    // re-audit round 6 N4: a put-back is no act of the setter's — it asks nobody, binds nothing and inserts nothing; an
    // order it can't decide on its set's snapshot isn't put back (he is told to check the order either way)
    if (fit.putBack && (toAsk.size || lapse)) return res.json({ ok: true, saved: false });
    if ((toAsk.size || lapse) && fit.fitActor) {
      const { data: wait, error: waitErr } = await supabase.from('tie_fit_asks').select('user_id, request').eq('match_id', id).eq('side', side).eq('status', 'pending');
      if (waitErr) throw new Error('setTieLineup: read failed');
      const key = canon(request);
      const still = new Set(((wait ?? []) as Array<{ user_id: string; request: unknown }>).filter((a) => canon(a.request) === key).map((a) => a.user_id));
      if (lapse || [...toAsk.keys()].some((u) => !still.has(u))) {
        try {
          const nm = await matchSideTexts(m as never);
          await notifyUsers([userId], { type: 'tie_lineup', title: 'Set the order again', body: `The order for ${nm.A} vs ${nm.B} needs setting again before it can be saved.`, data: { matchId: id } }, { actorId: fit.fitActor });
        } catch { /* best effort */ }
      }
      return res.json({ ok: true, saved: false, confirm_fit: true });
    }
    // SEC-W-3d: players to confirm the pairing first — nothing is saved; the same answer whatever their ages
    if (toAsk.size) {
      const { data: us } = await supabase.from('users').select('id, name, username').in('id', [...toAsk.keys(), userId]);
      const nameOf = new Map(((us ?? []) as Array<{ id: string; name: string | null; username: string | null }>).map((u) => [u.id, u.name || u.username || 'A player']));
      // SEC-W-3e: each ask keeps the asked player's birth date as it is now (a fingerprint) and the day of the order
      // (SEC-W-3f: the date this request read — the one its check saw)
      const day = (fit.fitAgeOn && ageDayOf(fit.fitAgeOn) ? fit.fitAgeOn : new Date().toISOString().slice(0, 10));
      await askTieFit(m as never, side, userId, request, toAsk, nameOf.get(userId) ?? 'Your captain', (u) => ({ asked_dob: dobPrint(id, u, dobOf(u)), age_on: day, set_ages: setAges, set_rules: setRules, set_letters: letters }));
      const who = [...toAsk.keys()].map((u) => nameOf.get(u) ?? 'A player');
      const labels = [...new Set([...toAsk.values()].flatMap((a) => a.rubbers))];
      return res.json({ ok: true, saved: false, confirm_fit: true, waiting_for: [...toAsk.keys()],
        notice: `Sent — ${listWords(who)} ${who.length > 1 ? 'confirm' : 'confirms'} they fit ${listWords(labels)} themselves. The order is saved once they have.` });
    }
    // F-1d: a set of the setter's since this replay's claim wins — nothing is written
    if (fit.fitAsk && !(await claimHolds(fit.fitAsk, fit.fitClaim))) return res.status(409).json({ error: 'This request was already answered, or the order was set again.', code: 'ASK_CLOSED' });
    // SEC-W-3d: a waiting confirm of another order for this side is over (the one being confirmed now is closed by its answer)
    // N4: the setter's own set only — a waiting ask at a replay's (or a put-back's) write can only be one a newer set of
    // his made while it went through (an older order's were ended by that set): it stands
    if (!fit.putBack && !fit.fitActor) {
      await supabase.from('tie_fit_asks').update({ status: 'cancelled', decided_at: new Date().toISOString() }).eq('match_id', id).eq('side', side).eq('status', 'pending');
    }
    const before = await lineupsOf(id);
    const otherWasIn = complete(spec, before[side === 'A' ? 'B' : 'A']);
    const wasIn = complete(spec, before[side]);
    // This side's players, each with their rubbers.
    const roles = new Map<string, string[]>();
    for (const r of order) for (const u of lineup[r]!) roles.set(u, [...(roles.get(u) ?? []), r]);
    if (fit.putBack) {
      // F-1d residual (re-audit round 6 N3): the put-back replaces exactly the rows the crossed confirm wrote — a newer
      // write of the side (another set of his) took some of them: nothing is put back over it
      const want = [...new Set(fit.putBack.rows)];
      const { data: held, error: hErr } = want.length ? await supabase.from('match_participants').select('id').eq('match_id', id).eq('team_side', side).in('id', want) : { data: [], error: null };
      if (hErr || !want.length || ((held ?? []) as unknown[]).length !== want.length) return res.json({ ok: true, saved: false });
      const gone = await deleteWithReason('match_participants', want, userId, 'tie line-up put back');
      if (gone.error || gone.count !== want.length) return res.json({ ok: true, saved: false });
    } else {
      await deleteMatching('match_participants', (q) => q.eq('match_id', id).eq('team_side', side), userId, 'tie line-up set again'); // audit #25
    }
    const { data: wrote, error } = await supabase.from('match_participants').insert([...roles].map(([u, rs]) => ({ match_id: id, user_id: u, team_side: side, role: `${TIE}${rs.join(',')}` }))).select('id');
    if (error) return res.status(500).json({ error: 'The order wasn’t saved. Try again.' });
    if (spec.trump && !(await setTrump(id, side, String(trumpKey), userId))) return res.status(500).json({ error: 'The trump match wasn’t saved. Try again.' });
    // Both orders in (for the first time): both sides hear it.
    if (otherWasIn && !wasIn) {
      try {
        const { data: tm } = await pagedRead(() => supabase.from('team_members').select('user_id').in('team_id', [m.team_a_id, m.team_b_id].filter(Boolean) as string[]));
        const ids = [...new Set(((tm ?? []) as Array<{ user_id: string }>).map((r) => r.user_id))].filter((u) => u !== userId);
        if (ids.length) {
          // E64 decisions D-30: a registered team's name (a team match stores none — they're attached when read).
          const nm = await matchSideTexts(m as never); // E64 final h: never "Team A"
          await notifyUsers(ids, { type: 'tie_lineup', title: 'Both orders are in', body: `${nm.A} vs ${nm.B} — see who plays each rubber.`, data: { matchId: id } }, { actorId: userId });
        }
      } catch { /* best-effort */ }
    }
    // F-1d (N3): a confirm's replay says which rows it wrote (server-only: its answer never reaches anyone as it is)
    return res.json({ ok: true, both_in: otherWasIn, ...(fit.fitActor ? { wrote: ((wrote ?? []) as Array<{ id: string }>).map((w) => w.id) } : {}) });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

/** SEC-W-3 root fix (Dipak, 14 Dec 2026): an admin approved a change of this person's date of birth.
 *  SEC-W-3j (re-audit round 7 B2; Dipak's rule AD-DOB-ROOT-b, 14 Dec 2026): every tie order not yet played that pairs
 *  them in a "pairs N+ combined" match takes the "needs setting again" branch UNCONDITIONALLY — no one's date is read
 *  and no sum is worked out. The re-check used to read every pair member's date as it was then (a private partner who
 *  never acted, a private setter) and tell the captains only when the order failed: whether the notice came was one
 *  bit of a private age per approval. Now the notice carries only "this person's date changed" (the admin approved
 *  that; it is the person's own fact). A waiting order's asks are marked (a confirm of it saves nothing), a saved
 *  order is cleared (N5), and the side's captains (captain / vice-captain) hear the one neutral line — no name, rule
 *  or age. */
export async function revalidateTieOrders(userId: string, /** round 8 N6: the approval's second pass — asks marked since then are done */ markedSince?: string): Promise<void> {
  const tm = await selectAll<{ team_id: string }>((f, t) => supabase.from('team_members').select('team_id').eq('user_id', userId).order('team_id').range(f, t));
  const teams = [...new Set(tm.map((r) => r.team_id))];
  const ms = teams.length ? await selectAll<{ id: string }>((f, t) => supabase.from('matches').select('id')
    .eq('status', 'scheduled').or(`team_a_id.in.(${teams.join(',')}),team_b_id.in.(${teams.join(',')})`).order('id').range(f, t)) : [];
  // and any order they are saved in (a team they have left since)
  const mine = await selectAll<{ match_id: string }>((f, t) => supabase.from('match_participants').select('match_id').eq('user_id', userId).like('role', `${TIE}%`).order('match_id').range(f, t));
  const ids = [...new Set([...ms.map((r) => r.id), ...mine.map((r) => r.match_id)])];
  for (const matchId of ids) {
    const got = await load(matchId);
    if (!got?.spec || got.m.status !== 'scheduled') continue;
    const { m, spec, toss } = got;
    const aged = spec.rubbers.filter((r) => r.pairAgeMin != null);
    if (!aged.length) continue;
    /** the order pairs this person in a "pairs N+" match (who is in it — no date is read) */
    const pairsThem = (lineup: Lineup): boolean => aged.some((r) => (lineup[r.key] ?? []).includes(userId));
    const ups = await lineupsOf(matchId, true);
    // re-audit round 8 N2: once BOTH orders were in, each side has seen the other's — clearing only the side pairing
    // this person let that side set again knowing the other's order. Then both are cleared (both set again, unseen) and
    // both sides' captains hear the same line.
    const savedHit = (['A', 'B'] as Side[]).filter((sd) => !!ups[sd] && pairsThem(ups[sd]!));
    const clearSides = new Set<Side>(savedHit.length && ups.A && ups.B ? ['A', 'B'] : savedHit);
    for (const side of ['A', 'B'] as Side[]) {
      const teamId = side === 'A' ? m.team_a_id : m.team_b_id;
      if (!teamId) continue;
      let hit = false;
      // the side's saved order — re-audit round 7 N5: it no longer stays saved (and playable) on a check made on the old
      // date: it is cleared (archived, with the reason), and the captains set it again — their set checks the new date.
      // Unconditional like the rest, so clearing it shows nobody anything.
      if (clearSides.has(side)) {
        hit = true;
        const gone = await deleteMatching('match_participants', (q) => q.eq('match_id', matchId).eq('team_side', side), null, 'tie order: a date of birth in it changed — set it again');
        if (gone.error) throw new Error('revalidateTieOrders: write failed');
      }
      // the side's waiting orders (their asks): marked, so a confirm of one saves nothing
      const { data: wait, error: wErr } = await supabase.from('tie_fit_asks').select('id, request, detail').eq('match_id', matchId).eq('side', side).eq('status', 'pending');
      if (wErr) throw new Error('revalidateTieOrders: read failed');
      const byReq = new Map<string, Array<{ id: string; request: Record<string, unknown> | null; detail: Record<string, unknown> | null }>>();
      for (const a of (wait ?? []) as Array<{ id: string; request: Record<string, unknown> | null; detail: Record<string, unknown> | null }>) byReq.set(canon(a.request), [...(byReq.get(canon(a.request)) ?? []), a]);
      for (const asks of byReq.values()) {
        const b = (asks[0]!.request ?? {}) as { lineup?: unknown; positions?: unknown };
        const letters = letterSideOf(side, toss);
        const lineup = (b.positions && typeof b.positions === 'object' && !Array.isArray(b.positions)
          ? expandPositions(spec, letters, Object.fromEntries(Object.entries(b.positions as Record<string, unknown>).filter(([, v]) => typeof v === 'string')) as Record<string, string>, (b.lineup ?? {}) as Lineup)
          : (b.lineup ?? {})) as Lineup;
        if (!pairsThem(lineup)) continue;
        // re-audit round 8 N6: an order this approval's first pass already marked isn't told twice
        if (markedSince && asks.every((a) => typeof a.detail?.stale === 'string' && a.detail.stale >= markedSince)) continue;
        hit = true;
        const stale = new Date().toISOString();
        for (const a of asks) await supabase.from('tie_fit_asks').update({ detail: { ...(a.detail ?? {}), stale } }).eq('id', a.id).eq('status', 'pending');
      }
      if (!hit) continue;
      try {
        const caps = await selectAll<{ user_id: string }>((f, t) => supabase.from('team_members').select('user_id').eq('team_id', teamId).in('role', ['captain', 'vice_captain']).order('user_id').range(f, t));
        const nm = await matchSideTexts(m as never);
        await notifyUsers(caps.map((c) => c.user_id), { type: 'tie_lineup', title: 'Set the order again', body: `The order for ${nm.A} vs ${nm.B} needs setting again before it can be saved.`, data: { matchId } });
      } catch { /* best effort */ }
    }
  }
}

/** F-1d: a confirm's claim on its ask still holds (no set of the setter's crossed it). */
async function claimHolds(askId: string, claim: string | undefined): Promise<boolean> {
  if (!claim) return false;
  const { data, error } = await supabase.from('tie_fit_asks').select('id').eq('id', askId).eq('status', 'accepted').eq('detail->>claim', claim).maybeSingle();
  if (error) throw new Error('claimHolds: read failed');
  return !!data;
}
/** F-1d: the setter's set ends every confirm of this side still going through (claimed, not done) — each keeps the
 *  order that crossed it, so a confirm that already wrote its older order puts this one back. */
async function crossClaims(matchId: string, side: Side, by: string, request: Record<string, unknown>, /** N4: the ages this set read (N2: never raw dates) */ setAges: Record<string, number>,
  /** SEC-W-3i: the numbers this set checked */ setRules: PairAgeRules, /** SEC-W-3k: the letters it named by */ setLetters: string): Promise<void> {
  const { data, error } = await supabase.from('tie_fit_asks').select('id, detail').eq('match_id', matchId).eq('side', side).eq('status', 'accepted');
  if (error) throw new Error('crossClaims: read failed');
  for (const a of (data ?? []) as Array<{ id: string; detail: Record<string, unknown> | null }>) {
    const claim = a.detail?.claim;
    if (typeof claim !== 'string') continue;
    await supabase.from('tie_fit_asks').update({ status: 'cancelled', decided_at: new Date().toISOString(), detail: { ...(a.detail ?? {}), crossed: { by, request, set_ages: setAges, set_rules: setRules, set_letters: setLetters } } })
      .eq('id', a.id).eq('status', 'accepted').eq('detail->>claim', claim);
  }
}
/** SEC-W-3e: an ask's day ("2026-06-14") as a date, or null. */
const ageDayOf = (d: unknown): Date | null => (typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) ? new Date(`${d}T00:00:00Z`) : null);
/** "a", "a and b", "a, b and c". */
const listWords = (xs: string[]) => (xs.length <= 1 ? (xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
/** A JSON text with its keys sorted (jsonb keeps its own key order), to tell one order from another. */
const canon = (v: unknown): string => (Array.isArray(v) ? `[${v.map(canon).join(',')}]`
  : v && typeof v === 'object' ? `{${Object.keys(v as Record<string, unknown>).sort().filter((k) => (v as Record<string, unknown>)[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canon((v as Record<string, unknown>)[k])}`).join(',')}}`
  : JSON.stringify(v ?? null));
/** SEC-W-3d: what a confirm replays — the order exactly as it was sent. */
function tieFitRequest(side: Side, body: unknown): Record<string, unknown> {
  const b = (body ?? {}) as Record<string, unknown>;
  return { side, lineup: b.lineup ?? null, positions: b.positions ?? null, trump: b.trump ?? null };
}
/** SEC-W-3d: who confirmed this same order for this side (an accepted ask) — while their partners' birth dates are
 *  as they were then (a partner moving their own birth date and trying again would otherwise read theirs each time).
 *  SEC-W-3e: and while their own is (a second account who confirmed, then moved her own birth date, would otherwise
 *  have a third player's confirm re-read the captain's against each new date). */
type AcceptedAsk = { user_id: string; request: unknown; detail: { partners?: string[]; dobs?: Record<string, string> } | null };
async function tieFitAccepted(matchId: string, side: Side, request: Record<string, unknown>): Promise<AcceptedAsk[]> {
  const { data, error } = await supabase.from('tie_fit_asks').select('user_id, request, detail').eq('match_id', matchId).eq('side', side).eq('status', 'accepted');
  if (error) throw new Error('tieFitConfirmed: read failed'); // never "confirmed" on a failed read
  const key = canon(request);
  return ((data ?? []) as AcceptedAsk[]).filter((a) => canon(a.request) === key);
}
/** whose birth dates a confirmation is bound to: its partners and the confirmer */
const boundTo = (a: Pick<AcceptedAsk, 'user_id' | 'detail'>) => [...(a.detail?.partners ?? []), a.user_id];
/** SEC-W-3f: compared on the caller's one read of the birth dates (`dobOf`) — never a read of its own. */
function tieFitConfirmed(matchId: string, accepted: AcceptedAsk[], dobOf: (u: string) => string | null): Set<string> {
  return new Set(accepted.filter((a) => boundTo(a).every((p) => a.detail?.dobs?.[p] === dobPrint(matchId, p, dobOf(p)))).map((a) => a.user_id));
}
/** SEC-W-3d: ask these players to confirm their pairing (one waiting ask each per side; another order's are over).
 *  SEC-W-3g: the setter's own set only — a replay never comes here. */
async function askTieFit(m: { id: string; team_a_id: string | null; team_b_id: string | null; team_a_name: string | null; team_b_name: string | null }, side: Side, by: string,
  request: Record<string, unknown>, toAsk: Map<string, { rubbers: string[]; partners: string[] }>, byName: string,
  /** SEC-W-3e: what each ask is bound to — the asked player's birth-date fingerprint now, and the order's day */
  boundOf: (u: string) => { asked_dob: string; age_on: string; set_ages: Record<string, number>; set_rules: PairAgeRules; set_letters: string }): Promise<void> {
  const key = canon(request);
  const { data: waiting } = await supabase.from('tie_fit_asks').select('id, user_id, request').eq('match_id', m.id).eq('side', side).eq('status', 'pending');
  const now = new Date().toISOString();
  const kept = new Set<string>();
  for (const a of (waiting ?? []) as Array<{ id: string; user_id: string; request: unknown }>) {
    if (canon(a.request) === key && toAsk.has(a.user_id)) {
      kept.add(a.user_id);
      // SEC-W-3e: the setter setting the same order again asks afresh (her birth date and the day as they are now)
      const { data: cur } = await supabase.from('tie_fit_asks').select('detail').eq('id', a.id).maybeSingle();
      await supabase.from('tie_fit_asks').update({ detail: { ...(((cur as { detail?: Record<string, unknown> | null } | null)?.detail) ?? {}), ...boundOf(a.user_id) } }).eq('id', a.id).eq('status', 'pending');
      continue;
    }
    await supabase.from('tie_fit_asks').update({ status: 'cancelled', decided_at: now }).eq('id', a.id).eq('status', 'pending');
  }
  const fresh = [...toAsk.entries()].filter(([u]) => !kept.has(u));
  for (const [u, what] of fresh) {
    await supabase.from('tie_fit_asks').insert({ match_id: m.id, side, user_id: u, asked_by: by, request, detail: { rubbers: what.rubbers, partners: [...new Set(what.partners)], ...boundOf(u) }, status: 'pending' });
  }
  if (!fresh.length) return;
  try {
    const nm = await matchSideTexts(m as never);
    for (const [u, what] of fresh) {
      await notifyUsers([u], { type: 'tie_fit', title: 'Confirm your place in the order',
        body: `${byName} put you in ${listWords(what.rubbers)} for ${nm.A} vs ${nm.B}. It’s for pairs of a combined age, so you confirm you fit — open the tie’s order.`,
        data: { matchId: m.id, screen: 'TieLineup' } }, { actorId: by });
    }
  } catch { /* best effort */ }
}

// POST /matches/:id/tie-fit/:askId/:action — accept | decline (SEC-W-3d: the player asked confirms their pairing)
export async function answerTieFit(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const id = String(req.params.id);
    const askId = String(req.params.askId);
    const action = String(req.params.action);
    if (!isUuid(id) || !isUuid(askId)) return res.status(404).json({ error: 'Request not found', code: 'NOT_FOUND' });
    if (action !== 'accept' && action !== 'decline') return res.status(400).json({ error: 'Accept or decline.', code: 'BAD_ACTION' });
    const { data } = await supabase.from('tie_fit_asks').select('id, match_id, side, user_id, asked_by, request, detail, status').eq('id', askId).maybeSingle();
    const ask = data as { id: string; match_id: string; side: Side; user_id: string; asked_by: string | null; request: Record<string, unknown> | null; detail: { rubbers?: string[]; partners?: string[]; asked_dob?: string; age_on?: string } | null; status: string } | null;
    if (!ask || ask.match_id !== id || ask.user_id !== userId) return res.status(404).json({ error: 'Request not found', code: 'NOT_FOUND' });
    if (ask.status !== 'pending') return res.status(409).json({ error: 'This request was already answered, or the order was set again.', code: 'ASK_CLOSED' });
    const now = new Date().toISOString();
    if (action === 'decline') {
      await supabase.from('tie_fit_asks').update({ status: 'declined', decided_at: now }).eq('id', ask.id).eq('status', 'pending');
      return res.json({ ok: true, status: 'declined' });
    }
    if (!ask.asked_by) return res.status(409).json({ error: 'Whoever set this order can’t set it any more.', code: 'ASK_CLOSED' });
    // SEC-W-3e (re-audit round 3 G1): her confirm is about the order as it was asked — her birth date as it was then.
    // The setter's (and the confirmed players') birth dates are read in it; with her own date free to move, each retry
    // read theirs again (a private captain's age to the year, then the day). Moved: this ask is over, the same words
    // whatever the ages; the setter can set the order again (a fresh ask, one answer).
    // SEC-W-3f (re-audit round 4 B1): her birth date — and her partners' — read ONCE for this accept: the fingerprint
    // is checked on it, the replay decides on it and her confirmation is bound to it (a save of her own date landing
    // between a check and a second read let the captain's private date be checked against a date of her choosing).
    const partners = ask.detail?.partners ?? [];
    const { data: snapRows, error: snapErr } = await supabase.from('users').select('id, dob').in('id', [...new Set([userId, ...partners])]);
    if (snapErr) throw new Error('answerTieFit: read failed');
    const snap = new Map(((snapRows ?? []) as Array<{ id: string; dob: string | null }>).map((u) => [u.id, u.dob ?? null]));
    if (!ask.detail?.asked_dob || ask.detail.asked_dob !== dobPrint(id, userId, snap.get(userId) ?? null)) {
      await supabase.from('tie_fit_asks').update({ status: 'cancelled', decided_at: now }).eq('id', ask.id).eq('status', 'pending');
      return res.status(409).json({ error: 'This order can’t be checked now — ask whoever set it to set it again.', code: 'LINEUP_CHANGED' });
    }
    const body = Object.fromEntries(Object.entries(ask.request ?? {}).filter(([, v]) => v != null));
    const claim = randomUUID(); // F-1d: this confirm's claim on its ask
    const r = await invokeController<{ ok?: boolean; confirm_fit?: boolean; error?: string }>(setTieLineup, { userId: ask.asked_by, params: { id }, body, internal: { fitActor: userId, fitAsk: ask.id, fitAgeOn: ask.detail.age_on, fitDobs: Object.fromEntries(snap), fitClaim: claim, fitDetail: ask.detail } });
    if (r.status !== 200) {
      // a write that failed after the replay claimed the ask: it waits again (F-1c), so she can try again
      if (r.status >= 500) await supabase.from('tie_fit_asks').update({ status: 'pending', decided_at: null, detail: ask.detail }).eq('id', ask.id).eq('status', 'accepted').eq('detail->>claim', claim);
      return res.status(r.status).json(r.body); // their own check: the reason to them alone, the ask stays
    }
    // their consent holds for this order while their partners' birth dates — and their own (SEC-W-3e) — are the ones
    // this check ran on (SEC-W-3f: the same read, not a later one)
    const dobs = Object.fromEntries([...partners, userId].map((p) => [p, dobPrint(id, p, snap.get(p) ?? null)]));
    const saved = !r.body?.confirm_fit;
    // F-1d (re-audit round 5 N1): done by compare-and-set on the claim. The setter set an order while this confirm went
    // through (it ended the claim): his newer order stands — one this confirm already saved over is put back (his set
    // again, as he sent it) — and he is told to look, never "Order saved"; her confirm is over, like an order set first.
    const { data: done } = await supabase.from('tie_fit_asks').update({ status: 'accepted', decided_at: now, detail: { ...(ask.detail ?? {}), dobs } }).eq('id', ask.id).eq('status', 'accepted').eq('detail->>claim', claim).select('id');
    if (!((done ?? []) as unknown[]).length) {
      const { data: gone } = await supabase.from('tie_fit_asks').select('detail').eq('id', ask.id).maybeSingle();
      const crossed = ((gone as { detail?: { crossed?: { by?: unknown; request?: unknown; set_ages?: unknown; set_rules?: unknown; set_letters?: unknown } } | null } | null)?.detail?.crossed) ?? null;
      if (saved && crossed && typeof crossed.by === 'string' && crossed.request && typeof crossed.request === 'object') {
        const again = Object.fromEntries(Object.entries(crossed.request as Record<string, unknown>).filter(([, v]) => v != null));
        // re-audit round 6 N3: put back only while nothing newer waits (a later set of his asking, or a confirm going
        // through: his newest order — it stands), and only over exactly the rows this confirm wrote (the put-back's own
        // write is a compare-and-set on them: a newer saved set has replaced them, and stands)
        const wrote = Array.isArray((r.body as { wrote?: unknown } | null)?.wrote) ? ((r.body as { wrote: unknown[] }).wrote.filter((x): x is string => typeof x === 'string')) : [];
        const { data: live } = await supabase.from('tie_fit_asks').select('id, status, detail').eq('match_id', id).eq('side', ask.side).in('status', ['pending', 'accepted']);
        const waits = ((live ?? []) as Array<{ status: string; detail: { claim?: unknown } | null }>).some((a) => a.status === 'pending' || typeof a.detail?.claim === 'string');
        if (wrote.length && !waits) await invokeController(setTieLineup, { userId: crossed.by, params: { id }, body: again, internal: { putBack: { rows: wrote, set_ages: (crossed.set_ages && typeof crossed.set_ages === 'object' ? crossed.set_ages : {}) as Record<string, unknown>, set_rules: crossed.set_rules ?? null, set_letters: crossed.set_letters ?? null } } });
        try {
          const { data: me } = await supabase.from('users').select('name, username').eq('id', userId).maybeSingle();
          const who = (me as { name?: string | null; username?: string | null } | null)?.name || (me as { username?: string | null } | null)?.username || 'A player';
          await notifyUsers([crossed.by], { type: 'tie_lineup', title: 'Check the order', body: `${who}’s confirm of the earlier order crossed your change — check the order is the one you want.`, data: { matchId: id } }, { actorId: userId });
        } catch { /* best effort */ }
      }
      return res.status(409).json({ error: 'This request was already answered, or the order was set again.', code: 'ASK_CLOSED' });
    }
    if (saved) {
      try {
        const { data: me } = await supabase.from('users').select('name, username').eq('id', userId).maybeSingle();
        const who = (me as { name?: string | null; username?: string | null } | null)?.name || (me as { username?: string | null } | null)?.username || 'A player';
        await notifyUsers([ask.asked_by], { type: 'tie_lineup', title: 'Order saved', body: `${who} confirmed — the order is saved.`, data: { matchId: id } }, { actorId: userId });
      } catch { /* best effort */ }
    }
    return res.json({ ok: true, status: 'accepted', saved, waiting_for_partner: !saved });
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

/** The umpire, the organiser, or (a friendly) whoever made the match. */
async function canRecordToss(m: { umpire_id: string | null; tournament_id: string | null; created_by: string | null }, userId: string): Promise<boolean> {
  if (m.umpire_id === userId) return true;
  if (m.tournament_id) return isTournamentOrganiser(m.tournament_id, userId);
  return m.created_by === userId;
}

// PUT /matches/:id/tie-toss  { how: 'toss', winner: 'A'|'B', abc: 'A'|'B' } | { how: 'pick', abc: 'A'|'B' }
// Stage 10 · TT1b: who names A, B, C — before either side gives its order.
export async function setTieToss(req: Request, res: Response) {
  const userId = req.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const id = String(req.params.id);
    if (!isUuid(id)) return res.status(404).json({ error: 'Match not found' });
    const got = await load(id);
    if (!got) return res.status(404).json({ error: 'Match not found' });
    const { m, spec } = got;
    if (!spec) return res.status(400).json({ error: 'This match isn’t a team tie with an order.', code: 'NOT_A_TIE' });
    if (!hasPositions(spec)) return res.status(400).json({ error: 'This tie’s matches don’t go by positions (A, B, C v X, Y, Z), so there’s nothing to toss for.', code: 'NO_POSITIONS' });
    if (!(await canRecordToss(m, userId))) return res.status(403).json({ error: 'Only the umpire or the organiser records the toss.' });
    if (m.status !== 'scheduled') return res.status(409).json({ error: 'The tie has started, so who names A, B, C is fixed.', code: 'LINEUP_LOCKED' });
    const bad = tieTossProblem(req.body);
    if (bad) return res.status(400).json({ error: bad, code: 'BAD_TOSS' });
    const ups = await lineupsOf(id);
    if (ups.A || ups.B) return res.status(409).json({ error: 'A side has already given its order. The toss comes before the orders.', code: 'LINEUP_GIVEN' });
    // SEC-W-3k (re-audit round 7 class sweep): an order waiting for a confirm is given too — a toss recorded after it
    // re-paired its positions, and the replay checked a pair the setter never checked on his snapshot (a bit of the
    // private captain's age). Any ask of the match (any status) holds the toss; a failed read counts as given.
    const { data: asked, error: askErr } = await supabase.from('tie_fit_asks').select('id').eq('match_id', id).limit(1);
    if (askErr || ((asked ?? []) as unknown[]).length) return res.status(409).json({ error: 'A side has already given its order. The toss comes before the orders.', code: 'LINEUP_GIVEN' });
    const b = req.body as { how: 'toss' | 'pick'; abc: Side; winner?: Side };
    const toss: TieToss & { by: string } = { abc: b.abc, how: b.how, ...(b.how === 'toss' ? { winner: b.winner } : {}), at: new Date().toISOString(), by: userId };
    const { error } = await supabase.from('matches').update({ tie_toss: toss }).eq('id', id).eq('status', 'scheduled');
    if (error) return res.status(500).json({ error: 'The toss wasn’t saved. Try again.' });
    return res.json({ ok: true, toss, text: tieTossText(spec, toss, await matchSideTexts(m as never)) }); // E64 final h
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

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
import { deleteMatching } from '../utils/softDelete';
import { Request, Response } from 'express';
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

async function lineupsOf(matchId: string): Promise<Record<Side, Lineup | null>> {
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
    return res.json({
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
    const aged = spec.rubbers.filter((r) => r.pairAgeMin != null);
    if (aged.length) {
      const ids = [...new Set(aged.flatMap((r) => lineup[r.key] ?? []))];
      const us = await mustRead(supabase.from('users').select('id, name, username, dob').in('id', ids), 'the players\u2019 ages');
      const user = new Map(((us ?? []) as Array<{ id: string; name: string | null; username: string | null; dob: string | null }>).map((u) => [u.id, u]));
      for (const r of aged) {
        const pair = (lineup[r.key] ?? []).map((u) => user.get(u));
        const ages = pair.map((u) => (u?.dob ? ageOn(u.dob, new Date()) : null));
        const nm = (i: number) => pair[i]?.name || pair[i]?.username || 'A player';
        const missing = ages.findIndex((a) => a == null);
        if (missing >= 0) return res.status(400).json({ error: `${nm(missing)}’s profile doesn’t list their date of birth, and ${r.label} is for pairs ${r.pairAgeMin}+ combined.`, code: 'PAIR_AGE' });
        const sum = (ages[0] as number) + (ages[1] as number);
        if (sum < (r.pairAgeMin as number)) return res.status(400).json({ error: `${r.label} is for pairs ${r.pairAgeMin}+ combined, and ${nm(0)} and ${nm(1)} add up to ${sum}.`, code: 'PAIR_AGE' });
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
    const before = await lineupsOf(id);
    const otherWasIn = complete(spec, before[side === 'A' ? 'B' : 'A']);
    const wasIn = complete(spec, before[side]);
    // This side's players, each with their rubbers.
    const roles = new Map<string, string[]>();
    for (const r of order) for (const u of lineup[r]!) roles.set(u, [...(roles.get(u) ?? []), r]);
    await deleteMatching('match_participants', (q) => q.eq('match_id', id).eq('team_side', side), userId, 'tie line-up set again'); // audit #25
    const { error } = await supabase.from('match_participants').insert([...roles].map(([u, rs]) => ({ match_id: id, user_id: u, team_side: side, role: `${TIE}${rs.join(',')}` })));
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
    return res.json({ ok: true, both_in: otherWasIn });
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
    const b = req.body as { how: 'toss' | 'pick'; abc: Side; winner?: Side };
    const toss: TieToss & { by: string } = { abc: b.abc, how: b.how, ...(b.how === 'toss' ? { winner: b.winner } : {}), at: new Date().toISOString(), by: userId };
    const { error } = await supabase.from('matches').update({ tie_toss: toss }).eq('id', id).eq('status', 'scheduled');
    if (error) return res.status(500).json({ error: 'The toss wasn’t saved. Try again.' });
    return res.json({ ok: true, toss, text: tieTossText(spec, toss, await matchSideTexts(m as never)) }); // E64 final h
  } catch {
    return res.status(500).json({ error: 'Internal server error' });
  }
}

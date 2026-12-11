/**
 * BG-9 B (Dipak, 4 Dec 2026; built 11 Dec 2026) · one round's data for the arbiter's wall: the pairing sheet (boards in
 * order, each side's starting number, BG-10 ID, CH-5 rating, title and points before the round) and the round results
 * sheet (each board's result once in, the byes, everyone's points after the round). The app draws the sheet as a PDF
 * (the BD-5 / P2C-4 paper pattern); this is the data. Pure: the controller (boardExports.controller) reads the rows.
 */
import { computeStats, type GMatch, type PointsModel } from './standings';
import { fedFields, type FederationMap } from './boardFederation';

type Row = GMatch & { id: string; match_no?: number | null; group_label?: string | null };

/** A board's result in the sheet's words, or null while it isn't in. Chess 1–0 / 0–1 / ½–½; carrom the games won; a forfeit +– / –+. */
export function sheetResult(sport: string, m: Row): string | null {
  const ss = (m.score_summary ?? {}) as { walkover?: unknown; A?: { score?: unknown }; B?: { score?: unknown } };
  const forfeit = ss.walkover === true || m.status === 'abandoned';
  if (forfeit) return m.winner_team_id === m.team_a_id ? '+–' : m.winner_team_id === m.team_b_id ? '–+' : '–/–';
  if (m.status !== 'completed') return null;
  if (sport === 'chess') return m.winner_team_id === m.team_a_id ? '1–0' : m.winner_team_id === m.team_b_id ? '0–1' : '½–½';
  const a = Number(ss.A?.score), b = Number(ss.B?.score);
  return Number.isFinite(a) && Number.isFinite(b) ? `${a}–${b}` : m.winner_team_id === m.team_a_id ? '1–0' : m.winner_team_id === m.team_b_id ? '0–1' : '½–½';
}

export type SheetInput = {
  sport: string; round: number; matches: Row[]; teamIds: string[]; names: Map<string, string>; pts: PointsModel;
  /** A Swiss's starting numbers (the draw's pairing numbers), or null. */
  startNo: Map<string, number> | null; fed: FederationMap;
};

export function roundSheet(i: SheetInput) {
  const upTo = (r: number) => computeStats(i.teamIds, i.matches.filter((m) => Number(m.round ?? 0) <= r) as never[], undefined, i.pts);
  const before = upTo(i.round - 1);
  const after = upTo(i.round);
  const side = (id: string) => ({
    team_id: id, name: i.names.get(id) ?? 'Player', start_no: i.startNo?.get(id) ?? null,
    fed_id: fedFields(i.fed[id]).fed_id, fed_rating: fedFields(i.fed[id]).fed_rating, fed_title: fedFields(i.fed[id]).fed_title,
    points_before: before.get(id)?.points ?? 0, points_after: after.get(id)?.points ?? 0,
  });
  const inRound = i.matches.filter((m) => Number(m.round ?? 0) === i.round && m.team_a_id)
    .sort((x, y) => Number(x.match_no ?? Number.MAX_SAFE_INTEGER) - Number(y.match_no ?? Number.MAX_SAFE_INTEGER) || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
  const games = inRound.filter((m) => m.team_b_id);
  const byeRows = inRound.filter((m) => !m.team_b_id);
  const boards = games.map((m, k) => ({
    board: k + 1, match_id: m.id, status: m.status ?? null, result: sheetResult(i.sport, m), group: m.group_label ?? null,
    a: side(m.team_a_id!), b: side(m.team_b_id!),
  }));
  const byes = byeRows.map((m) => {
    const s = side(m.team_a_id!);
    const kind = (m.score_summary as { bye_kind?: string } | null)?.bye_kind ?? 'pairing';
    return { team_id: s.team_id, name: s.name, start_no: s.start_no, kind, points_before: s.points_before, points_after: s.points_after };
  });
  const points_after = i.teamIds.map((id) => ({ team_id: id, name: i.names.get(id) ?? 'Player', start_no: i.startNo?.get(id) ?? null, points: after.get(id)?.points ?? 0 }))
    .sort((x, y) => y.points - x.points || (x.start_no ?? Infinity) - (y.start_no ?? Infinity) || x.name.localeCompare(y.name));
  return {
    round: i.round, colours: i.sport === 'chess', boards, byes, points_after,
    complete: games.every((m) => m.status === 'completed' || m.status === 'abandoned'),
  };
}

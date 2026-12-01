/**
 * P2C-25 (Dipak, 1 Dec 2026) · Q (qualified) and E (eliminated) on a table once they are CERTAIN, by points only
 * (net run rate and the other tie-breaks can't make anything certain before the end, so a tie on points always
 * counts against the team being marked). A team is:
 *   Q — when fewer than `places` other teams still in can reach its points (each other team's most = its points now
 *       + every match it has left won, at the most a match is worth);
 *   E — when at least `places` other teams (one more when the best next-placed can still go through) already have
 *       more points than its most.
 * Withdrawn teams take no place and get no mark. Every team's points already include the organiser's adjustments.
 */
export type QeTeam = { id: string; points: number; remaining: number; out?: boolean };

export function qeMarks(teams: QeTeam[], places: number, perMatch: number, opts: { nextPlace?: boolean } = {}): Map<string, 'Q' | 'E'> {
  const out = new Map<string, 'Q' | 'E'>();
  if (places <= 0) return out;
  const live = teams.filter((t) => !t.out);
  const most = (t: QeTeam) => t.points + Math.max(0, t.remaining) * perMatch;
  for (const t of live) {
    const others = live.filter((o) => o.id !== t.id);
    if (others.filter((o) => most(o) >= t.points).length < places) { out.set(t.id, 'Q'); continue; }
    if (others.filter((o) => o.points > most(t)).length >= places + (opts.nextPlace ? 1 : 0)) out.set(t.id, 'E');
  }
  return out;
}

/**
 * Once a table is complete the order is certain (except teams still level for a draw of lots): the places are Q,
 * the rest E — but the next place stays unmarked while the best next-placed across the groups isn't decided.
 */
export function finalMarks(order: string[], places: number, opts: { nextPlace?: boolean; nextDecided?: Set<string> | null; unsettled?: Set<string> } = {}): Map<string, 'Q' | 'E'> {
  const out = new Map<string, 'Q' | 'E'>();
  order.forEach((id, i) => {
    if (opts.unsettled?.has(id)) return;
    if (i < places) out.set(id, 'Q');
    else if (opts.nextPlace && i === places) { if (opts.nextDecided) out.set(id, opts.nextDecided.has(id) ? 'Q' : 'E'); }
    else out.set(id, 'E');
  });
  return out;
}

/**
 * How many places of a table go through: a groups → knockout's qualifiers per group (default 2); a league with
 * play-offs (P2C-13, settings.playoffs) its top 4; a plain league or anything else, none (no Q / E shown).
 */
export function tableQualifyingPlaces(t: { format?: string | null; qualifiers_per_group?: number | null; settings?: unknown }): number {
  if (t.format === 'groups_knockout') return Math.max(1, Number(t.qualifiers_per_group ?? 2));
  const po = (t.settings as { playoffs?: { kind?: string } | null } | null)?.playoffs;
  if ((t.format === 'league' || t.format === 'round_robin') && po?.kind === 'ipl') return 4;
  return 0;
}

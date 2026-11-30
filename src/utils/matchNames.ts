import { supabase } from './supabase';

type MatchSides = { team_a_id?: string | null; team_b_id?: string | null; team_a_name?: string | null; team_b_name?: string | null };

/** A stored name that is a real one: not empty, not a bracket placeholder (TBD / BYE / Winner). */
const known = (x: string | null | undefined): string | null => {
  const t = x?.trim() || null;
  return t && t !== 'TBD' && t !== 'BYE' && t !== 'Winner' ? t : null;
};

/**
 * Each side's name: the typed name, else the registered team's name (a team match stores no names: they are
 * attached when read). One teams read, only when a side needs it. Null for a side with no name at all.
 * E64 gaps (G1-001 / G1-004): shared by a decision's result text and the abandon notice.
 */
export async function matchSideNames(m: MatchSides): Promise<{ a: string | null; b: string | null }> {
  let a = known(m.team_a_name); let b = known(m.team_b_name);
  const ids = [!a ? m.team_a_id : null, !b ? m.team_b_id : null].filter((x): x is string => !!x);
  if (ids.length) {
    const { data } = await supabase.from('teams').select('id, name').in('id', ids);
    const nm = new Map(((data ?? []) as Array<{ id: string; name: string }>).map((t) => [t.id, t.name]));
    if (!a && m.team_a_id) a = nm.get(m.team_a_id) ?? null;
    if (!b && m.team_b_id) b = nm.get(m.team_b_id) ?? null;
  }
  return { a, b };
}

/**
 * Audit #87/#89 (11 Oct 2026): "Lions vs Tigers" for a push or a reminder — the
 * typed names, else the registered teams' names (a team match stores no names:
 * they are attached when read, so a reminder read "null vs null"). Null when
 * a side has no name at all.
 */
export async function matchNamesForNotice(m: MatchSides): Promise<string | null> {
  const { a, b } = await matchSideNames(m);
  return a && b ? `${a} vs ${b}` : null;
}

/**
 * E64 decisions D-30: "Lions vs Tigers" for a notice, else `fallback` (only when a side truly has no name),
 * worked out on first use and kept — so a path that ends up telling nobody reads nothing, and one that
 * tells several people reads the teams once.
 */
export function matchLabelOnce(m: MatchSides, fallback: string): () => Promise<string> {
  let p: Promise<string> | null = null;
  return () => (p ??= matchLabel(m, fallback).catch(() => fallback));
}

/**
 * E64 decisions D-30: each side's name for a line people read — the real name (typed, else the registered
 * team's), else what is stored as it is (a bracket's "TBD" stays "TBD", as these lines always showed it),
 * else null. Built on matchSideNames (one teams read, only when a side needs it).
 */
export async function matchSideLabels(m: MatchSides): Promise<{ a: string | null; b: string | null }> {
  const { a, b } = await matchSideNames(m);
  return { a: a ?? (m.team_a_name?.trim() || null), b: b ?? (m.team_b_name?.trim() || null) };
}

/** "Lions vs Tigers" (matchSideLabels), else `fallback` when a side has no name at all. */
export async function matchLabel(m: MatchSides, fallback: string): Promise<string> {
  const { a, b } = await matchSideLabels(m);
  return a && b ? `${a} vs ${b}` : fallback;
}

/**
 * E64 decisions D-30: the side names for a push sent many times a match (a wicket, a goal, a quarter).
 * Kept in memory per match for a few minutes, so a match between registered teams reads its teams once,
 * not on every ball (a match with both names typed reads nothing anyway). A renamed team shows its new
 * name once the entry expires.
 */
const SIDE_NAMES_TTL_MS = 10 * 60_000;
const SIDE_NAMES_KEPT = 5000; // matches kept in memory at once (the oldest leaves first); not a limit on any list
const sideNamesKept = new Map<string, { at: number; a: string | null; b: string | null }>();
export async function matchSideNamesCached(matchId: string, m: MatchSides): Promise<{ a: string | null; b: string | null }> {
  const now = Date.now();
  const hit = sideNamesKept.get(matchId);
  if (hit && now - hit.at < SIDE_NAMES_TTL_MS) return { a: hit.a, b: hit.b };
  const got = await matchSideLabels(m);
  sideNamesKept.delete(matchId);
  sideNamesKept.set(matchId, { at: now, ...got });
  if (sideNamesKept.size > SIDE_NAMES_KEPT) sideNamesKept.delete(sideNamesKept.keys().next().value as string);
  return got;
}
/** Tests: forget the kept names. */
export function forgetMatchSideNames(): void { sideNamesKept.clear(); }

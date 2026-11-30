import { supabase } from './supabase';
import { UNNAMED_SIDE } from './unnamedSide';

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
 * E64 decisions D-30 (L3 DC-4 / DC-10): the side names for a push sent many times a match (a wicket, a goal,
 * a quarter). The match row's own typed names are used as they are (just read with the push — a name
 * corrected mid-match shows at once); only a registered team's name is looked up, and that lookup is kept in
 * memory by TEAM id for a few minutes, so it isn't read on every ball and a swapped team shows at once. A
 * failed read, or a team not found, is never kept.
 */
const TEAM_NAME_TTL_MS = 10 * 60_000;
const TEAM_NAMES_KEPT = 5000; // teams kept in memory at once (the oldest leaves first); not a limit on any list
const teamNamesKept = new Map<string, { at: number; name: string }>();
export async function matchSideLabelsCached(m: MatchSides): Promise<{ a: string | null; b: string | null }> {
  const now = Date.now();
  const a = known(m.team_a_name); const b = known(m.team_b_name);
  const need = [!a ? m.team_a_id : null, !b ? m.team_b_id : null].filter((x): x is string => !!x);
  const kept = (id: string) => { const k = teamNamesKept.get(id); return k && now - k.at < TEAM_NAME_TTL_MS ? k.name : null; };
  const missing = [...new Set(need.filter((id) => !kept(id)))];
  if (missing.length) {
    const { data, error } = await supabase.from('teams').select('id, name').in('id', missing);
    if (!error) {
      for (const t of (data ?? []) as Array<{ id: string; name: string | null }>) {
        const nm = t.name?.trim();
        if (!nm) continue;
        teamNamesKept.delete(t.id);
        teamNamesKept.set(t.id, { at: now, name: nm });
        if (teamNamesKept.size > TEAM_NAMES_KEPT) teamNamesKept.delete(teamNamesKept.keys().next().value as string);
      }
    }
  }
  const side = (typed: string | null, id: string | null | undefined, stored: string | null | undefined) =>
    typed ?? (id ? kept(id) : null) ?? (stored?.trim() || null);
  return { a: side(a, m.team_a_id, m.team_a_name), b: side(b, m.team_b_id, m.team_b_name) };
}
/** Tests: forget the kept team names. */
export function forgetTeamNames(): void { teamNamesKept.clear(); }

/**
 * E64 final h (audit #2, decision 45 leftovers): what a side is called in text when it has no name at all — not
 * typed, no registered team found, nothing stored. Never "Team A" / "Team B" (those read as names a side never had);
 * the match form's own words for an unnamed side. An open pickup's blank side is STORED as "Team A" (F-14) and is
 * shown as stored.
 */
export { UNNAMED_SIDE } from './unnamedSide'; // E64 final (L3): its own module, so pure helpers can use it

/** Each side's name for text: the labels (matchSideLabels / matchSideLabelsCached), else UNNAMED_SIDE. */
export function sideTexts(l: { a: string | null; b: string | null }): { A: string; B: string } {
  return { A: l.a ?? UNNAMED_SIDE.A, B: l.b ?? UNNAMED_SIDE.B };
}

/** Each side's name for text (one teams read, only when a side needs it). */
export async function matchSideTexts(m: MatchSides): Promise<{ A: string; B: string }> {
  return sideTexts(await matchSideLabels(m).catch(() => ({ a: m.team_a_name?.trim() || null, b: m.team_b_name?.trim() || null })));
}

/** As matchSideTexts, for a path run many times a match (a ball, a poll): registered names kept by team id. */
export async function matchSideTextsCached(m: MatchSides): Promise<{ A: string; B: string }> {
  return sideTexts(await matchSideLabelsCached(m).catch(() => ({ a: m.team_a_name?.trim() || null, b: m.team_b_name?.trim() || null })));
}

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

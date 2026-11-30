import { detectProfanity } from './profanity';

/**
 * N-R7-S122: the words from the check in any award's title or typed name (none: []). They go on the awards poster
 * and a player's certificate. E64 final L3 FC-N4: shared by every path that takes awards (setAwards, a tournament's
 * edit and its creation).
 */
export function awardsProfanity(awards: unknown): string[] {
  if (!Array.isArray(awards)) return [];
  const found = awards.flatMap((x) => {
    const a = (x ?? {}) as { title?: unknown; name?: unknown };
    return [a.title, a.name].flatMap((v) => (typeof v === 'string' && v.trim() ? detectProfanity(v) : []));
  });
  return [...new Set(found)];
}

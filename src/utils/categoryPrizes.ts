/**
 * BG-11 B (Dipak, 4 Dec 2026; built 11 Dec 2026) · prizes per category, chess and carrom. The organiser lists each
 * category's prizes (a label — "₹5,000 + trophy" — and, if they like, its worth: used only to hand out the bigger prize
 * first; no money moves in the app); the server suggests the winners from the final table; the organiser confirms.
 * Stored in the tournament's settings as `prizes` (server-owned: written by PUT /tournaments/:id/prizes and its
 * confirm, kept as stored by an edit) — no migration.
 *
 * Who may win a category (`who`): men / women, under an age / from an age (on the start date, as the event categories
 * count it), a rating band on the entry's rating (the tournament's ratings: CH-5's typed ones when it uses them; an
 * unrated player isn't in a band), unrated only, or a hand-picked list of entries. A team entry fits when every
 * player does. Withdrawn entries win nothing.
 *
 * The suggestion (one prize each, the usual rule — on unless switched off): prizes are handed out biggest first (worth,
 * then the order the organiser listed the categories, then the place), each to the best-placed entry that fits and
 * has none yet. Ties: the final rank already has the tie-breaks; entries level on every one of them are named beside
 * the prize ("level with") for the organiser to settle (option C, splitting a tie automatically, was not chosen).
 */
import { categoryProblem, type CategoryPlayer } from './tournamentSettings';

export type PrizeWho = {
  gender?: 'men' | 'women'; underAge?: number; minAge?: number; maxRating?: number; minRating?: number; unrated?: boolean; entries?: string[];
};
export type Prize = { place: number; label: string; worth?: number };
export type PrizeCategory = { key: string; name: string; who: PrizeWho; prizes: Prize[] };
export type PrizeWinner = { category: string; place: number; team_id: string | null };
export type PrizeList = { categories: PrizeCategory[]; onePrizeEach: boolean; confirmed?: PrizeWinner[]; confirmed_at?: string; confirmed_by?: string };
type Refusal = { error: string; code: string };

const bad = (error: string): Refusal => ({ error, code: 'BAD_PRIZES' });
const whole = (v: unknown, lo: number, hi = Number.MAX_SAFE_INTEGER) => typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi;
const text = (v: unknown, max: number) => typeof v === 'string' && v.trim().length >= 1 && v.trim().length <= max;

/** Why a prize list can't be stored (null = fine). No cap on how many categories or prizes. */
export function prizesRefusal(body: unknown): Refusal | null {
  const b = (body ?? {}) as { categories?: unknown; one_prize_each?: unknown };
  if (!Array.isArray(b.categories)) return bad('The prizes are a list of categories.');
  if (b.one_prize_each != null && typeof b.one_prize_each !== 'boolean') return bad('One prize each is on or off.');
  const keys = new Set<string>();
  for (const c of b.categories as Array<Record<string, unknown>>) {
    if (!c || typeof c !== 'object') return bad('Each category needs a name and its prizes.');
    if (!text(c.key, 40)) return bad('Each category needs a short key.');
    const key = String(c.key).trim();
    if (keys.has(key)) return bad('Two categories have the same key.');
    keys.add(key);
    if (!text(c.name, 60)) return bad('A category’s name is 1 to 60 characters.');
    const name = String(c.name).trim();
    const w = (c.who ?? {}) as Record<string, unknown>;
    if (typeof w !== 'object' || Array.isArray(w)) return bad(`${name}: say who can win it.`);
    if (w.gender != null && w.gender !== 'men' && w.gender !== 'women') return bad(`${name}: a category is for men or for women (or everyone).`);
    for (const k of ['underAge', 'minAge'] as const) if (w[k] != null && !whole(w[k], 1, 120)) return bad(`${name}: an age is a whole number of years.`);
    for (const k of ['maxRating', 'minRating'] as const) if (w[k] != null && !whole(w[k], 0)) return bad(`${name}: a rating limit is a whole number.`);
    if (w.maxRating != null && w.minRating != null && (w.minRating as number) > (w.maxRating as number)) return bad(`${name}: the lowest rating can’t be above the highest.`);
    if (w.unrated != null && typeof w.unrated !== 'boolean') return bad(`${name}: unrated only is on or off.`);
    if (w.entries != null && !(Array.isArray(w.entries) && w.entries.every((x) => typeof x === 'string'))) return bad(`${name}: pick the entries by their ids.`);
    if (!Array.isArray(c.prizes)) return bad(`${name}: list its prizes.`);
    const places = new Set<number>();
    for (const p of c.prizes as Array<Record<string, unknown>>) {
      if (!p || !whole(p.place, 1)) return bad(`${name}: a place is a whole number from 1.`);
      if (places.has(p.place as number)) return bad(`${name}: place ${p.place} is listed twice.`);
      places.add(p.place as number);
      if (!text(p.label, 80)) return bad(`${name}: each prize says what it is (1 to 80 characters).`);
      if (p.worth != null && !whole(p.worth, 0)) return bad(`${name}: a prize’s worth is a whole number.`);
    }
  }
  return null;
}

/** The list as stored (checked by prizesRefusal first); the confirmation kept for the categories and places still there. */
export function storedPrizes(body: unknown, current: PrizeList | null | undefined): PrizeList {
  const b = body as { categories: Array<Record<string, any>>; one_prize_each?: boolean };
  const categories: PrizeCategory[] = b.categories.map((c) => {
    const w = (c.who ?? {}) as Record<string, any>;
    const who: PrizeWho = {};
    if (w.gender) who.gender = w.gender;
    for (const k of ['underAge', 'minAge', 'maxRating', 'minRating'] as const) if (w[k] != null) who[k] = w[k];
    if (w.unrated) who.unrated = true;
    if (Array.isArray(w.entries) && w.entries.length) who.entries = [...new Set(w.entries as string[])];
    const prizes = (c.prizes as Array<Record<string, any>>).map((p) => ({ place: p.place as number, label: String(p.label).trim(), ...(p.worth != null ? { worth: p.worth as number } : {}) }))
      .sort((x, y) => x.place - y.place);
    return { key: String(c.key).trim(), name: String(c.name).trim(), who, prizes };
  });
  const out: PrizeList = { categories, onePrizeEach: b.one_prize_each !== false };
  const still = (w: PrizeWinner) => categories.some((c) => c.key === w.category && c.prizes.some((p) => p.place === w.place));
  if (current?.confirmed?.length) {
    const kept = current.confirmed.filter(still);
    if (kept.length) Object.assign(out, { confirmed: kept, ...(current.confirmed_at ? { confirmed_at: current.confirmed_at } : {}), ...(current.confirmed_by ? { confirmed_by: current.confirmed_by } : {}) });
  }
  return out;
}

/** The stored list, read safely (null when there's none). */
export function prizesOf(settings: unknown): PrizeList | null {
  const p = settings && typeof settings === 'object' ? (settings as Record<string, unknown>).prizes : null;
  if (!p || typeof p !== 'object' || !Array.isArray((p as PrizeList).categories)) return null;
  const x = p as PrizeList;
  const categories = x.categories.filter((c) => c && typeof c === 'object' && typeof c.key === 'string')
    .map((c) => ({ key: c.key, name: typeof c.name === 'string' ? c.name : c.key, who: c.who && typeof c.who === 'object' ? c.who : {}, prizes: Array.isArray(c.prizes) ? c.prizes.filter((q) => q && Number.isInteger(q.place)) : [] }));
  return { ...x, categories, onePrizeEach: x.onePrizeEach !== false };
}

/** An entry in the final table, as the suggestion sees it. */
export type PrizeCandidate = { team_id: string; name: string; rank: number; withdrawn: boolean; rating: number | null; players: CategoryPlayer[] };

/** Does this entry fit the category? */
export function fitsCategory(who: PrizeWho, c: PrizeCandidate, on: Date): boolean {
  if (c.withdrawn) return false;
  if (who.entries && !who.entries.includes(c.team_id)) return false;
  if (who.unrated && c.rating != null) return false;
  if ((who.maxRating != null || who.minRating != null) && c.rating == null) return false; // an unrated player isn't in a band
  if (who.maxRating != null && c.rating! > who.maxRating) return false;
  if (who.minRating != null && c.rating! < who.minRating) return false;
  if (who.gender || who.underAge != null || who.minAge != null) {
    if (!c.players.length) return false;
    // SEC-W-3b (audit B1): a suggestion is shown to every viewer and the organiser edits these categories at will — a
    // private birth date is never read for it (that entry isn't suggested for an age prize; the organiser can pick it)
    if ((who.underAge != null || who.minAge != null) && c.players.some((p) => p.ageUnchecked)) return false;
    if (categoryProblem({ gender: who.gender ?? null, underAge: who.underAge ?? null, minAge: who.minAge ?? null }, c.players, on)) return false;
  }
  return true;
}

export type PrizeSuggestion = { category: string; category_name: string; place: number; label: string; worth: number | null; team_id: string | null; name: string | null; rank: number | null; level_with: string[] };

/** The suggested winner of every prize, in the order listed (category, then place). `level`: clusters level on every tie-break. */
export function suggestPrizes(categories: PrizeCategory[], onePrizeEach: boolean, candidates: PrizeCandidate[], level: string[][], on: Date): PrizeSuggestion[] {
  const ranked = candidates.slice().sort((a, b) => a.rank - b.rank);
  const all = categories.flatMap((c, ci) => c.prizes.map((p) => ({ c, ci, p })));
  const handOut = all.slice().sort((x, y) => (y.p.worth ?? -1) - (x.p.worth ?? -1) || x.ci - y.ci || x.p.place - y.p.place);
  const has = new Set<string>();
  const won = new Map<string, PrizeCandidate | null>();
  const keyOf = (ci: number, place: number) => `${ci}|${place}`;
  for (const { c, ci, p } of handOut) {
    // Within a category its places go best-placed first: the category's earlier places are handed out before its later ones.
    const taken = new Set([...won.entries()].filter(([k, v]) => k.startsWith(`${ci}|`) && v).map(([, v]) => v!.team_id));
    const who = ranked.find((x) => !taken.has(x.team_id) && !(onePrizeEach && has.has(x.team_id)) && fitsCategory(c.who, x, on)) ?? null;
    won.set(keyOf(ci, p.place), who);
    if (who) has.add(who.team_id);
  }
  const nameOf = new Map(candidates.map((x) => [x.team_id, x.name]));
  return all.map(({ c, ci, p }) => {
    const w = won.get(keyOf(ci, p.place)) ?? null;
    const lv = w ? (level.find((cl) => cl.includes(w.team_id)) ?? []).filter((x) => x !== w.team_id).map((x) => nameOf.get(x) ?? 'Player') : [];
    return { category: c.key, category_name: c.name, place: p.place, label: p.label, worth: p.worth ?? null, team_id: w?.team_id ?? null, name: w?.name ?? null, rank: w?.rank ?? null, level_with: lv };
  });
}

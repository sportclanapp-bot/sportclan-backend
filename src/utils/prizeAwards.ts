/**
 * Board group follow-up (Dipak, 12 Dec 2026) · SERVER GAP 4 of the app early log: the confirmed category prizes (BG-11 B)
 * on the awards poster and the certificates. GET /tournaments/:id/awards carries `prizes`: each confirmed prize that has a
 * winner, in the order the organiser listed the categories, then by place — with the title as the poster and the
 * certificate print it ("Women · 1st · Trophy"), the winning entry and its players (a certificate each). Suggestions
 * that aren't confirmed never show; a prize confirmed to nobody is left out. No money: the label is the prize.
 */
import type { PrizeList } from './categoryPrizes';
import { ordinal } from './plural';

export type PrizeAward = {
  category: string; category_name: string; place: number; label: string;
  /** What the poster's line and the certificate print: "<category> · <1st> · <label>". */
  title: string;
  team_id: string; name: string;
  players: Array<{ id: string; name: string }>;
};

export function confirmedPrizeAwards(
  list: PrizeList | null | undefined,
  nameOf: ReadonlyMap<string, string>,
  playersOf: ReadonlyMap<string, Array<{ id: string; name: string }>>,
): PrizeAward[] {
  if (!list?.confirmed?.length) return [];
  const out: PrizeAward[] = [];
  list.categories.forEach((c) => {
    for (const p of [...c.prizes].sort((a, b) => a.place - b.place)) {
      const w = list.confirmed!.find((x) => x.category === c.key && x.place === p.place);
      if (!w?.team_id) continue;
      out.push({
        category: c.key, category_name: c.name, place: p.place, label: p.label,
        title: `${c.name} · ${ordinal(p.place)} · ${p.label}`,
        team_id: w.team_id, name: nameOf.get(w.team_id) ?? 'Player', players: playersOf.get(w.team_id) ?? [],
      });
    }
  });
  return out;
}

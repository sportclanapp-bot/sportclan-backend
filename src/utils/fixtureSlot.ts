/**
 * E64-024 / E64-025 · a fixture's time and ground for a notice, in India time,
 * the house way: "Sun 6 Dec · 5:20 pm · Baner 1". Null when it has neither.
 */
import { formatSlotIst } from './scheduleFixtures';

export function fixtureSlotWords(scheduledAt: string | null | undefined, ground: string | null | undefined): string | null {
  if (!scheduledAt && !(ground ?? '').trim()) return null;
  const w = formatSlotIst(scheduledAt ?? null, (ground ?? '').trim() || null);
  return w === 'a new slot' ? null : w;
}

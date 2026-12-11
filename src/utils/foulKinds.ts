/**
 * What kind a foul event may carry, by sport (server only: basketballRules.ts is the app's shared file and stays as it is).
 *   basketball (and every sport but carrom, as before): FIBA's kinds (Stage 15 · BB2).
 *   carrom: CR-4 C (Dipak, 4 Dec 2026; built 11 Dec 2026) — 'time', the umpire's call when a stroke or placing a due /
 *           penalty takes over 10 seconds (no pad timer); no kind = the plain foul. Every carrom foul is a piece due.
 */
import { FOUL_KINDS } from './basketballRules';

export const CARROM_FOUL_KINDS: ReadonlyArray<{ key: 'time'; label: string }> = [{ key: 'time', label: 'Time (over 10 seconds)' }];

export function foulKindRefusal(sport: string | null | undefined, kind: unknown): { error: string; code: string } | null {
  if (kind == null) return null;
  const known = sport === 'carrom' ? CARROM_FOUL_KINDS.some((k) => k.key === kind) : FOUL_KINDS.some((k) => k.key === kind);
  return known ? null : { error: 'That isn’t a kind of foul.', code: 'BAD_FOUL' };
}

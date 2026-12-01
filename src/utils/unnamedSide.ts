/**
 * E64 final h (audit #2, decision 45 leftovers): what a side is called in text when it has no name at all — not
 * typed, no registered team found, nothing stored. Never "Team A" / "Team B"; the match form's own words for an
 * unnamed side (the app's src/utils/sideNames.ts says the same). No imports: pure helpers use it too.
 */
export const UNNAMED_SIDE = { A: 'Home team', B: 'Away team' } as const;

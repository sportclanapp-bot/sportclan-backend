/**
 * E64 final · L3 FB-S2 (server side): no text falls back to "Team A" / "Team B" — typed ('Team A') or templated
 * (`Team ${side}`: a line-up start refusal, the hub's short-side list, a tie order below the fewest players, the
 * basketball end refusal). A side with no name is UNNAMED_SIDE ("Home team" / "Away team"). Aside: the dev tools,
 * and F-14 — an open pickup's blank side is STORED as the name "Team A" / "Team B" (teamSidesFor).
 */
import fs from 'fs';
import path from 'path';

test('no "Team A" / "Team B" fallback in the server\'s code', () => {
  const root = path.join(__dirname, '..');
  const hits: string[] = [];
  const walk = (d: string): void => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { if (e.name !== '__tests__') walk(p); continue; }
      if (!/\.ts$/.test(e.name) || e.name === 'dev.controller.ts') continue;
      fs.readFileSync(p, 'utf8').split('\n').forEach((line, i) => {
        if (/^\s*(\*|\/\/|\/\*)/.test(line)) return;
        const code = line.replace(/\/\/.*$/, '');
        if (/if \(!args\.team[AB]Id && ![ab]\) [ab] = 'Team [AB]';/.test(code)) return; // F-14: stored as the name
        if (/'Team [AB]'|"Team [AB]"|Team \$\{/.test(code)) hits.push(`${path.relative(root, p)}:${i + 1}`);
      });
    }
  };
  walk(root);
  expect(hits).toEqual([]);
});

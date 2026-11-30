/** E64 final L3 FC-N2: run by jestAtTool.unit.test.ts under scripts/jest-at.sh, then interrupted (not part of the normal suite). */
test('waits until interrupted', () => new Promise((ok) => setTimeout(ok, 60_000)), 90_000);

/** E64 final L3 FC-S4: run by jestAtTool.unit.test.ts under scripts/jest-at.sh (not part of the normal suite). */
test('a Date subclass keeps its prototype and methods under the moved clock', () => {
  class S extends Date { tag() { return 'S'; } }
  const s = new S();
  expect(s instanceof S).toBe(true);
  expect(s.tag()).toBe('S');
  expect(Math.abs(s.getTime() - Date.parse(process.env.JEST_AT ?? ''))).toBeLessThan(60_000);
  expect(new S(0).getTime()).toBe(0);
  expect(new Date() instanceof Date).toBe(true);
  expect(typeof Date()).toBe('string');
});

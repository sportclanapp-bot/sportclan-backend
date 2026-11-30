/**
 * E64 final gaps · item f: the wall clock a test file sees starts at JEST_AT (an ISO time with its offset, e.g.
 * 2026-12-01T23:30:00+05:30) and runs on from there in real time — new Date(), Date() and Date.now() only;
 * dates built from a value (new Date(x), Date.parse, Date.UTC) and the timers are untouched. Loaded per test file as
 * a setupFiles entry by scripts/jest-at.sh. A test's own jest.useFakeTimers() takes over while it's on (it starts
 * at JEST_AT too unless it sets a time: the config's fakeTimers.now), and jest.useRealTimers() comes back to this
 * clock. TZ (the time zone) is the process's: set it on the command line.
 */
/* eslint-disable */
const at = Date.parse(process.env.JEST_AT || '');
if (!Number.isNaN(at)) {
  const RealDate = Date;
  const offset = at - RealDate.now();
  function AtDate(...args) {
    if (!new.target) return new RealDate(RealDate.now() + offset).toString();
    // E64 final L3 FC-S4: built for the caller's class (new.target), so `class X extends Date` keeps its prototype.
    return Reflect.construct(RealDate, args.length === 0 ? [RealDate.now() + offset] : args, new.target);
  }
  AtDate.prototype = RealDate.prototype;
  Object.setPrototypeOf(AtDate, RealDate);
  AtDate.now = () => RealDate.now() + offset;
  AtDate.parse = RealDate.parse;
  AtDate.UTC = RealDate.UTC;
  globalThis.Date = AtDate;
}

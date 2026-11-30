#!/bin/zsh
# E64 final gaps · item f: run jest with the wall clock set to a given time, to find tests that pass or fail by
# the time of day / the day boundary (IST vs UTC).
#   scripts/jest-at.sh <when> [jest args …]
#     <when>: a full ISO time with its offset (2026-12-01T23:30:00+05:30, 2026-12-01T18:29:00Z), or just a time
#             with its offset (23:30+05:30, 18:29Z) = that time on today's date in that offset.
#   TZ=UTC scripts/jest-at.sh 00:15Z …   also runs the process in UTC (as the server on Render); default: this machine's.
# Each test file's clock starts at <when> (scripts/jest-at-clock.js, added to the repo's own setupFiles through a
# temporary config that extends the repo's), and so does a test's jest.useFakeTimers() that sets no time itself.
# Known artifact: a test comparing Date.now() with a file's mtime (the backend's liveLock) sees the moved clock
# against the real one. The backend's *.integration.test.ts files are left out: they talk to
# a running server, whose clock isn't moved. Same script in the app (scripts/jest-at.sh).
set -u
[[ $# -ge 1 ]] || { print -u2 "usage: $0 <when> [jest args …]"; exit 2; }
WHEN=$1; shift
REPO=${0:A:h:h}
# a bare time (23:30+05:30, 18:29Z): today's date as seen in that offset
WHEN=$(node -e '
  const w = process.argv[1];
  const m = /^(\d\d):(\d\d)(Z|[+-]\d\d:\d\d)$/.exec(w);
  if (m) {
    const off = m[3] === "Z" ? 0 : (m[3][0] === "-" ? -1 : 1) * (Number(m[3].slice(1, 3)) * 60 + Number(m[3].slice(4, 6)));
    const day = new Date(Date.now() + off * 60000).toISOString().slice(0, 10);
    console.log(`${day}T${m[1]}:${m[2]}:00${m[3]}`);
  } else if (/T.*(Z|[+-]\d\d:\d\d)$/.test(w) && !Number.isNaN(Date.parse(w))) console.log(w); // E64 final L3 FC-N1: with its offset
  else process.exit(1);
' "$WHEN") || { print -u2 "jest-at: can't read the time — give it with its offset (2026-12-01T23:30:00+05:30, 2026-12-01T18:00:00Z or 23:30+05:30)"; exit 2; }
TMPF=$(mktemp -t jest-at); rm -f $TMPF; CFG=$TMPF.cjs
# E64 final L3 FC-N2: the temporary config goes however the run ends (Ctrl-C included).
trap 'rm -f $CFG' EXIT
trap 'rm -f $CFG; exit 130' INT TERM
cat > $CFG <<EOF
const path = require('path');
const repo = ${(qqq)REPO};
let base;
try { base = require(path.join(repo, 'jest.config.js')); } catch { base = require(path.join(repo, 'package.json')).jest || {}; }
const ignore = base.testPathIgnorePatterns || ['/node_modules/'];
module.exports = {
  ...base,
  rootDir: repo,
  setupFiles: [...(base.setupFiles || []), path.join(repo, 'scripts/jest-at-clock.js')],
  // a test's own jest.useFakeTimers() with no time of its own starts at <when> too (jest merges this in)
  fakeTimers: { ...(base.fakeTimers || {}), now: Date.parse(process.env.JEST_AT) },
  testPathIgnorePatterns: [...ignore, '\\\\.integration\\\\.test\\\\.ts\$'],
};
EOF
print -u2 "jest-at: clock starts at $WHEN (TZ=${TZ:-local}) in $REPO"
cd $REPO
JEST_AT=$WHEN npx jest --config $CFG "$@"
rc=$?
rm -f $CFG
exit $rc

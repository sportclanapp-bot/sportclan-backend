/**
 * E64 final L3 FC-S4 / FC-N1 / FC-N2: scripts/jest-at.sh (run jest with the wall clock moved), checked by running
 * it. The fixtures in jestAtFixtures/ (*.fx.ts) aren't part of the normal suite; the tool is pointed at them.
 */
import { spawn, spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

const repo = path.join(__dirname, '..', '..');
const tool = path.join(repo, 'scripts', 'jest-at.sh');
const fixture = (name: string) => ['--testMatch', `**/jestAtFixtures/${name}.fx.ts`, '--runInBand'];
const run = (args: string[], env: Record<string, string> = {}) => spawnSync(tool, args, { cwd: repo, encoding: 'utf8', env: { ...process.env, ...env }, timeout: 120_000 });

test('FC-S4: a Date subclass built under the moved clock keeps its prototype (new.target)', () => {
  const r = run(['2026-12-01T23:30:00+05:30', ...fixture('subclass')]);
  expect(`${r.stderr}`).toMatch(/Tests:\s+1 passed/);
  expect(r.status).toBe(0);
}, 120_000);

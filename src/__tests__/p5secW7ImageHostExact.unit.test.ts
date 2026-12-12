/**
 * Phase 5 security SEC-W-7 (S-20; Dipak 12 Dec 2026): the picture allowlist took ANY *.r2.dev bucket and any
 * *.googleusercontent.com address. Prepared for launch: when R2_PUBLIC_BASE_URL is set, only its exact host (and the
 * account's own R2 endpoint) passes; the wildcards stay only while it is unset. (Setting the live value is on
 * Dipak's launch checklist — no live change here.)
 */
import { isAllowedImageUrl } from '../utils/validation';

const saved = { pub: process.env.R2_PUBLIC_BASE_URL, acct: process.env.R2_ACCOUNT_ID };
afterEach(() => {
  if (saved.pub === undefined) delete process.env.R2_PUBLIC_BASE_URL; else process.env.R2_PUBLIC_BASE_URL = saved.pub;
  if (saved.acct === undefined) delete process.env.R2_ACCOUNT_ID; else process.env.R2_ACCOUNT_ID = saved.acct;
});

test('set: only the exact public host (and our own R2 endpoint)', () => {
  process.env.R2_PUBLIC_BASE_URL = 'https://pub-ours.r2.dev';
  process.env.R2_ACCOUNT_ID = 'acct1';
  expect(isAllowedImageUrl('https://pub-ours.r2.dev/u/a.jpg')).toBe(true);
  expect(isAllowedImageUrl('https://acct1.r2.cloudflarestorage.com/u/a.jpg')).toBe(true);
  expect(isAllowedImageUrl('https://pub-someone-else.r2.dev/track.jpg')).toBe(false);
  expect(isAllowedImageUrl('https://lh3.googleusercontent.com/a')).toBe(false);
  expect(isAllowedImageUrl('http://pub-ours.r2.dev/u/a.jpg')).toBe(false);
});

test('unset: the wildcards still work (local, before the launch setting)', () => {
  delete process.env.R2_PUBLIC_BASE_URL;
  delete process.env.R2_ACCOUNT_ID;
  expect(isAllowedImageUrl('https://pub-anything.r2.dev/a.jpg')).toBe(true);
  expect(isAllowedImageUrl('https://lh3.googleusercontent.com/a')).toBe(true);
  expect(isAllowedImageUrl('https://evil.example/a.jpg')).toBe(false);
});

test('set to something that isn’t a URL: treated as unset (never locks every upload out)', () => {
  process.env.R2_PUBLIC_BASE_URL = 'not a url';
  expect(isAllowedImageUrl('https://pub-anything.r2.dev/a.jpg')).toBe(true);
});

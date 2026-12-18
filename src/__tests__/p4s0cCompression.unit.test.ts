/**
 * Phase 4 scale fix 0c (12 Dec 2026): reads were 350–490 KB of uncompressed JSON (a 1024-entry
 * knockout's bracket and standings) and 1000 viewers saturated one process. A body of 1 KB or more
 * now goes out compressed (Brotli when asked, else gzip); a smaller one, a stream, an image, a body
 * already encoded, a HEAD — as they were. The JSON the app reads is the same, byte for byte, once
 * decoded. (Served from a real Express app on 127.0.0.1, as the server mounts it.)
 */
import fs from 'fs';
import http from 'http';
import path from 'path';
import zlib from 'zlib';
import express from 'express';
import type { AddressInfo } from 'net';
import { compressResponses, pickEncoding, COMPRESS_MIN_BYTES } from '../middleware/compress';

/** A knockout bracket's worth of rows (what /bracket sends), ~350 KB. */
const big = { fixtures: Array.from({ length: 1023 }, (_, i) => ({ id: `m-${i}`, round: 1 + (i % 10), match_no: i, team_a_name: `Team ${i}`, team_b_name: `Team ${i + 1}`, status: 'scheduled', score_summary: null, venue: 'Court 1' })) };
const small = { ok: true, n: 1 };

let server: http.Server;
let port = 0;
beforeAll(async () => {
  const app = express();
  app.use(compressResponses);
  app.get('/big', (_q, r) => { r.json(big); });
  app.get('/small', (_q, r) => { r.json(small); });
  app.get('/edge', (q, r) => { r.json({ s: 'x'.repeat(Number(q.query.n) - 8) }); }); // JSON of exactly n bytes
  app.get('/html', (_q, r) => { r.send(`<p>${'hello '.repeat(400)}</p>`); });
  app.get('/stream', (_q, r) => { r.setHeader('Content-Type', 'text/event-stream'); r.write(`data: ${'x'.repeat(4000)}\n\n`); r.end(); });
  app.get('/png', (_q, r) => { r.type('png').send(Buffer.alloc(5000, 1)); });
  app.get('/encoded', (_q, r) => { r.setHeader('Content-Encoding', 'identity'); r.json(big); });
  app.get('/notransform', (_q, r) => { r.setHeader('Cache-Control', 'no-transform'); r.json(big); });
  app.get('/twice', (_q, r) => { r.json(big); r.status(500).json({ error: 'second' }); });
  app.get('/err', (_q, r) => { r.status(400).json({ error: 'x'.repeat(3000) }); });
  server = app.listen(0, '127.0.0.1');
  await new Promise((ok) => server.once('listening', ok));
  port = (server.address() as AddressInfo).port;
});
afterAll(async () => { await new Promise((ok) => server.close(ok)); });

type Got = { status: number; headers: http.IncomingHttpHeaders; raw: Buffer; text: string };
const get = (p: string, accept?: string, method = 'GET'): Promise<Got> => new Promise((ok, bad) => {
  const req = http.request({ host: '127.0.0.1', port, path: p, method, headers: accept != null ? { 'accept-encoding': accept } : {} }, (res) => {
    const parts: Buffer[] = [];
    res.on('data', (c: Buffer) => parts.push(c));
    res.on('end', () => {
      const raw = Buffer.concat(parts);
      const enc = res.headers['content-encoding'];
      const text = (enc === 'gzip' ? zlib.gunzipSync(raw) : enc === 'br' ? zlib.brotliDecompressSync(raw) : raw).toString('utf8');
      ok({ status: res.statusCode ?? 0, headers: res.headers, raw, text });
    });
  });
  req.on('error', bad);
  req.end();
});

describe('a big JSON read goes out compressed, the same JSON once decoded', () => {
  test('gzip (what Android’s client asks for): ~10× smaller', async () => {
    const r = await get('/big', 'gzip');
    expect(r.headers['content-encoding']).toBe('gzip');
    expect(r.headers.vary).toMatch(/Accept-Encoding/i);
    expect(JSON.parse(r.text)).toEqual(big);
    const plain = Buffer.byteLength(JSON.stringify(big));
    expect(plain).toBeGreaterThan(100_000);
    expect(r.raw.length).toBeLessThan(plain / 8);
    expect(Number(r.headers['content-length'])).toBe(r.raw.length);
  });
  test('Brotli when the client takes it (preferred to gzip)', async () => {
    const r = await get('/big', 'gzip, deflate, br');
    expect(r.headers['content-encoding']).toBe('br');
    expect(JSON.parse(r.text)).toEqual(big);
  });
  test('an error body that big too (a 4xx is still JSON the app reads)', async () => {
    const r = await get('/err', 'gzip');
    expect([r.status, r.headers['content-encoding']]).toEqual([400, 'gzip']);
    expect(JSON.parse(r.text).error).toHaveLength(3000);
  });
  test('a second answer while the first is compressed: the first stands (as without compression)', async () => {
    const r = await get('/twice', 'gzip');
    expect(r.status).toBe(200);
    expect(JSON.parse(r.text)).toEqual(big);
  });
  test('html sent as text', async () => {
    const r = await get('/html', 'gzip');
    expect(r.headers['content-encoding']).toBe('gzip');
    expect(r.headers['content-type']).toMatch(/text\/html/);
    expect(r.text).toMatch(/^<p>hello hello/);
  });
});

describe('left as it was', () => {
  test('under 1 KB: not worth it', async () => {
    const r = await get('/small', 'gzip, br');
    expect(r.headers['content-encoding']).toBeUndefined();
    expect(JSON.parse(r.text)).toEqual(small);
  });
  test('the size line: 1 KB is compressed, a byte less is not', async () => {
    const at = await get(`/edge?n=${COMPRESS_MIN_BYTES}`, 'gzip');
    const under = await get(`/edge?n=${COMPRESS_MIN_BYTES - 1}`, 'gzip');
    expect(at.headers['content-encoding']).toBe('gzip');
    expect(at.text).toHaveLength(COMPRESS_MIN_BYTES);
    expect(under.headers['content-encoding']).toBeUndefined();
    expect(under.raw).toHaveLength(COMPRESS_MIN_BYTES - 1);
  });
  test('a client that asks for none (or refuses with q=0)', async () => {
    for (const accept of [undefined, 'identity', 'gzip;q=0, br;q=0']) {
      const r = await get('/big', accept);
      expect(r.headers['content-encoding']).toBeUndefined();
      expect(JSON.parse(r.text)).toEqual(big);
    }
  });
  test('a stream (server-sent events) written as it goes', async () => {
    const r = await get('/stream', 'gzip');
    expect(r.headers['content-encoding']).toBeUndefined();
    expect(r.text.startsWith('data: xxx')).toBe(true);
  });
  test('an image, a body already encoded, no-transform, a HEAD', async () => {
    expect((await get('/png', 'gzip')).headers['content-encoding']).toBeUndefined();
    expect((await get('/encoded', 'gzip')).headers['content-encoding']).toBe('identity');
    expect((await get('/notransform', 'gzip')).headers['content-encoding']).toBeUndefined();
    const head = await get('/big', 'gzip', 'HEAD');
    expect([head.status, head.headers['content-encoding'], head.raw.length]).toEqual([200, undefined, 0]);
  });
});

test('the encoding chosen from Accept-Encoding', () => {
  expect(pickEncoding('gzip')).toBe('gzip');
  expect(pickEncoding('br, gzip')).toBe('br');
  expect(pickEncoding('gzip, br;q=0')).toBe('gzip');
  expect(pickEncoding('*')).toBe('br');
  expect(pickEncoding('identity')).toBeNull();
  expect(pickEncoding(undefined)).toBeNull();
});

test('the server mounts it before every route', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'index.ts'), 'utf8');
  const at = src.indexOf('app.use(compressResponses);');
  expect(at).toBeGreaterThan(0);
  expect(at).toBeLessThan(src.indexOf("app.use('/auth', authLimiter, authRoutes);"));
  expect(at).toBeLessThan(src.indexOf('app.use(express.json('));
});

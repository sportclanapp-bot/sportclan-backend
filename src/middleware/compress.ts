/**
 * Phase 4 scale fix 0c (12 Dec 2026): response compression.
 *
 * The scale run's reads were 350–490 KB of uncompressed JSON (a 1024-entry
 * knockout's bracket and standings), and 1000 viewers saturated one node
 * process. JSON of repeated keys compresses ~10×: a body of COMPRESS_MIN_BYTES
 * or more goes out as Brotli (when the app's client asks for it) or gzip,
 * compressed on libuv's thread pool (zlib's async calls), so the event loop
 * isn't held while it's done. Small bodies go out as they are (not worth it).
 *
 * Only `res.send` bodies are touched (res.json ends there): a stream written
 * with res.write (a file, a server-sent event stream) is left alone, as is a
 * body that already has a Content-Encoding, a HEAD, a 204/304, a
 * `Cache-Control: no-transform`, or a type that doesn't compress (images).
 * Express's own ETag / 304 handling runs on the compressed body, as usual.
 *
 * No new dependency: Node's zlib does the work (the `compression` package isn't
 * installed, and it would also wrap streams we don't want touched).
 */
import zlib from 'zlib';
import type { Request, Response, NextFunction } from 'express';

/** Below this a body goes out as it is (a header or two would eat the saving). */
export const COMPRESS_MIN_BYTES = 1024;

const COMPRESSIBLE = /^(application\/(json|javascript|xml|[\w.+-]+\+json|[\w.+-]+\+xml)|text\/|image\/svg\+xml)/i;

/** The encoding to use for this Accept-Encoding: br, else gzip, else none (q=0 refuses one). */
export function pickEncoding(accept: string | string[] | undefined): 'br' | 'gzip' | null {
  const raw = Array.isArray(accept) ? accept.join(',') : accept ?? '';
  const offered = new Map<string, number>();
  for (const part of raw.split(',')) {
    const [name, ...params] = part.trim().toLowerCase().split(';');
    if (!name) continue;
    const q = params.map((p) => p.trim()).find((p) => p.startsWith('q='));
    offered.set(name, q ? Number(q.slice(2)) || 0 : 1);
  }
  const ok = (e: string) => (offered.get(e) ?? offered.get('*') ?? 0) > 0;
  if (ok('br')) return 'br';
  if (ok('gzip')) return 'gzip';
  return null;
}

function compress(enc: 'br' | 'gzip', buf: Buffer, done: (err: Error | null, out?: Buffer) => void): void {
  if (enc === 'br') {
    // Quality 4: most of Brotli's saving at a fraction of its default (11) cost.
    zlib.brotliCompress(buf, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: buf.length } }, done);
  } else {
    zlib.gzip(buf, { level: 6 }, done);
  }
}

function addVary(res: Response): void {
  const cur = res.getHeader('Vary');
  const list = (Array.isArray(cur) ? cur.join(',') : String(cur ?? '')).split(',').map((v) => v.trim()).filter(Boolean);
  if (list.includes('*') || list.some((v) => v.toLowerCase() === 'accept-encoding')) return;
  res.setHeader('Vary', [...list, 'Accept-Encoding'].join(', '));
}

export function compressResponses(req: Request, res: Response, next: NextFunction): void {
  const send = res.send.bind(res) as (body?: unknown) => Response;
  let pending = false;
  (res as unknown as { send: (body?: unknown) => Response }).send = (body?: unknown): Response => {
    // A second answer while the first is being compressed: the first one stands (as it would have).
    if (pending) return res;
    // Objects go round through res.json (which calls send again with the text).
    if (typeof body !== 'string' && !Buffer.isBuffer(body)) return send(body);
    if (res.headersSent || req.method === 'HEAD' || res.statusCode === 204 || res.statusCode === 304 || res.statusCode < 200) return send(body);
    // A string with no type goes out as html (express's own default) — set it now, as send would.
    if (typeof body === 'string' && !res.getHeader('Content-Type')) res.type('html');
    const type = String(res.getHeader('Content-Type') ?? '');
    if (!COMPRESSIBLE.test(type)) return send(body);
    addVary(res);
    if (res.getHeader('Content-Encoding') || /no-transform/i.test(String(res.getHeader('Cache-Control') ?? ''))) return send(body);
    const enc = pickEncoding(req.headers['accept-encoding']);
    const buf = typeof body === 'string' ? Buffer.from(body, 'utf8') : body;
    if (!enc || buf.length < COMPRESS_MIN_BYTES) return send(body);
    pending = true;
    const status = res.statusCode; // the answer's own status, whatever is set after it
    compress(enc, buf, (err, out) => {
      if (res.headersSent || res.destroyed) return;
      if (err || !out) { res.statusCode = status; send(body); return; }
      res.statusCode = status;
      res.setHeader('Content-Encoding', enc);
      send(out);
    });
    return res;
  };
  next();
}

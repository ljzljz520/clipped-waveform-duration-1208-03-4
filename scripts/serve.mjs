#!/usr/bin/env node
// Dependency-free host for the viewer and its demo data.
//
// Serves the project root on 127.0.0.1 and supports single byte ranges on the
// band files (the viewer streams them and refuses a 200 response where it
// asked for a range). Pass --norange to verify that failure path.
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.bin': 'application/octet-stream',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

function parseRange(header, size) {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m) return 'invalid';
  const hasStart = m[1] !== '';
  const hasEnd = m[2] !== '';
  if (!hasStart && !hasEnd) return 'invalid';
  let start;
  let end;
  if (!hasStart) {
    const suffix = Number(m[2]);
    if (suffix === 0) return 'unsatisfiable';
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = hasEnd ? Number(m[2]) : size - 1;
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start >= size || end >= size || start > end) return 'unsatisfiable';
  return { start, end };
}

export function createServer({ noRange = false, rootDir = root } = {}) {
  return http.createServer(async (req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD' }).end();
      return;
    }
    const url = new URL(req.url, 'http://localhost');
    const rel = decodeURIComponent(url.pathname);
    if (rel.includes('\0')) return res.writeHead(400).end();
    const safe = path.normalize(rel).replace(/^(\/|\\)+/, '');
    const abs = path.join(rootDir, safe);
    if (abs !== rootDir && !abs.startsWith(rootDir + path.sep)) {
      res.writeHead(403).end('outside root');
      return;
    }
    let st;
    try {
      st = await fs.promises.stat(abs);
    } catch {
      res.writeHead(404).end('not found');
      return;
    }
    if (!st.isFile()) {
      res.writeHead(404).end('not found');
      return;
    }
    const mime = MIME[path.extname(abs).toLowerCase()] ?? 'application/octet-stream';
    res.setHeader('Content-Type', mime);
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Accept-Ranges', noRange ? 'none' : 'bytes');

    if (!noRange && req.headers.range) {
      const r = parseRange(req.headers.range, st.size);
      if (r === 'invalid' || r === 'unsatisfiable') {
        res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }).end();
        return;
      }
      if (r) {
        res.writeHead(206, {
          'Content-Range': `bytes ${r.start}-${r.end}/${st.size}`,
          'Content-Length': r.end - r.start + 1,
        });
        if (req.method === 'HEAD') return res.end();
        fs.createReadStream(abs, { start: r.start, end: r.end }).on('error', () => res.destroy()).pipe(res);
        return;
      }
    }
    res.writeHead(200, { 'Content-Length': st.size });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(abs).on('error', () => res.destroy()).pipe(res);
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT ?? 8123);
  const noRange = process.argv.includes('--norange');
  const server = createServer({ noRange });
  server.listen(port, '127.0.0.1', () => {
    console.log(`viewer: http://127.0.0.1:${port}/index.html${noRange ? '  (byte ranges disabled)' : ''}`);
  });
  const stop = () => server.close(() => process.exit(0));
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

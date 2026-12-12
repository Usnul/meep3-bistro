import { createReadStream, statSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { defineConfig, type Connect, type Plugin } from 'vite';

// Cross-origin isolation (SharedArrayBuffer for the engine's workers), in development and on the host.
const isolation = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
  'Cross-Origin-Resource-Policy': 'same-origin',
};

const TYPES: Record<string, string> = {
  '.json': 'application/json', '.mtf': 'application/octet-stream', '.mtt': 'application/octet-stream',
  '.hdr': 'application/octet-stream', '.avif': 'image/avif', '.webp': 'image/webp', '.png': 'image/png',
};

/**
 * Baked content is served straight from disk, with Range (MTF texture files stream their finer levels by range):
 * Vite's own public-file list is fixed when the server starts (public/content is not watched), so files a bake
 * writes later would 404 as the SPA page.
 */
const content = (): Plugin => ({
  name: 'bistro-content',
  configureServer(server) {
    const root = join(server.config.root, 'public');
    server.middlewares.use((req, res, next) => {
      const path = decodeURIComponent((req.url ?? '').split('?')[0]!);
      if (!path.startsWith('/content/')) return next();
      const file = normalize(join(root, path));
      if (!file.startsWith(join(root, 'content'))) return next();
      let size: number;
      try { const st = statSync(file); if (!st.isFile()) return next(); size = st.size; } catch { res.statusCode = 404; return res.end(); }
      res.setHeader('Content-Type', TYPES[extname(file)] ?? 'application/octet-stream');
      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('Cache-Control', 'no-cache');
      const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
      let start = 0, end = size - 1;
      if (range) {
        start = range[1] ? Number(range[1]) : size - Number(range[2]);
        end = range[1] && range[2] ? Math.min(size - 1, Number(range[2])) : size - 1;
        if (start > end || start >= size) { res.statusCode = 416; res.setHeader('Content-Range', `bytes */${size}`); return res.end(); }
        res.statusCode = 206;
        res.setHeader('Content-Range', `bytes ${start}-${end}/${size}`);
      }
      res.setHeader('Content-Length', end - start + 1);
      if (req.method === 'HEAD') return res.end();
      createReadStream(file, { start, end }).pipe(res);
    });
  },
});

const isolate = (): Plugin => ({
  name: 'bistro-isolation',
  configureServer(server) {
    const apply: Connect.NextHandleFunction = (req, res, next) => {
      for (const [k, v] of Object.entries(isolation)) res.setHeader(k, v);
      // MTF texture levels stream by HTTP Range; a HEAD must advertise it.
      if (req.method === 'HEAD') res.setHeader('Accept-Ranges', 'bytes');
      next();
    };
    server.middlewares.use(apply);
    return () => { server.middlewares.use(apply); };
  },
});

export default defineConfig({
  base: './',
  optimizeDeps: { exclude: ['@woosh/meep-engine'], include: ['opentype.js'] },
  define: { ENV_PRODUCTION: 'import.meta.env.PROD' },
  plugins: [isolate(), content()],
  worker: { format: 'es' },
  // BISTRO_COPY_PUBLIC=0 leaves public/ (the baked content) out of dist/, for a host it is uploaded to separately.
  build: { target: 'es2022', chunkSizeWarningLimit: 4000, copyPublicDir: process.env.BISTRO_COPY_PUBLIC !== '0' },
  // build/ is tool output; watching it, or the content a bake writes, would reload the page mid-bake.
  server: { host: '127.0.0.1', port: 5192, strictPort: true, hmr: false, watch: { ignored: ['**/build/**', '**/public/content/**'] } },
  preview: { host: '127.0.0.1', port: 5193, strictPort: true, headers: isolation },
});

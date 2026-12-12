// The Brick4 lightmap: the engine path-traces it on the GPU, so it is baked in a browser. This stage serves the app
// with Vite, opens it in a headless Chrome with WebGPU at ?bake=lightmap (src/bakeLightmap.ts: the scene loaded as the
// app loads it, then the engine's Brick4 bake), and writes what the page made to content/lightmap.svlm.
//
// BISTRO_LM_MB (default 16) is the map's size budget in MB, BISTRO_LM_CELL (default 0.5) its finest cell in metres,
// BISTRO_LM_SAMPLES (default 8192, a power of two) the paths traced a probe, BISTRO_LM_BOUNCES (default 5) their depth.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { CONTENT, ROOT, fresh } from './common.ts';
import { PACKAGE } from './mtf.ts';
import { MANIFEST } from './lights.ts';

export const LIGHTMAP = join(CONTENT, 'lightmap.svlm');
const PAGE = fileURLToPath(new URL('../../src/bakeLightmap.ts', import.meta.url));
const PROBES = fileURLToPath(new URL('../../src/brick4BakeProbes.ts', import.meta.url));
const MB = process.env.BISTRO_LM_MB ?? '16';
const CELL = process.env.BISTRO_LM_CELL ?? '0.5';
const SAMPLES = process.env.BISTRO_LM_SAMPLES ?? '8192';
const BOUNCES = process.env.BISTRO_LM_BOUNCES ?? '5';

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

export async function bakeLightmap(): Promise<void> {
  if (fresh(LIGHTMAP, PACKAGE, MANIFEST, PAGE, PROBES, fileURLToPath(import.meta.url))) { console.log(`lightmap: ${LIGHTMAP} is current`); return; }

  const server = await createServer({ root: ROOT, configFile: join(ROOT, 'vite.config.ts'), server: { port: 5196, strictPort: false }, logLevel: 'warn' });
  await server.listen();
  const url = `${server.resolvedUrls!.local[0]}?bake=lightmap&mb=${MB}&cell=${CELL}&samples=${SAMPLES}&bounces=${BOUNCES}`;

  const chrome = [
    process.env.CHROME,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  ].find(p => p && existsSync(p));
  if (!chrome) throw new Error('lightmap: no Chrome (set CHROME)');
  const profile = mkdtempSync(join(tmpdir(), 'bistro-bake-'));
  const port = 9800 + Math.floor(Math.random() * 100);
  const browser = spawn(chrome, [
    '--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
    '--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist', '--no-first-run',
    // the page must keep running while hidden: the bake waits on its own frames
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
    '--window-size=960,540', 'about:blank',
  ], { stdio: 'ignore' });

  try {
    let socket = '';
    for (let i = 0; i < 50 && !socket; i++) {
      try {
        const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json() as { type: string; webSocketDebuggerUrl: string }[];
        socket = list.find(t => t.type === 'page')?.webSocketDebuggerUrl ?? '';
      } catch { /* not up yet */ }
      if (!socket) await sleep(200);
    }
    if (!socket) throw new Error('lightmap: Chrome did not start');
    const ws = new WebSocket(socket);
    await new Promise(r => ws.addEventListener('open', r, { once: true }));
    let id = 0;
    const pending = new Map<number, (v: any) => void>();
    ws.addEventListener('message', e => {
      const m = JSON.parse(String(e.data));
      if (m.id && pending.has(m.id)) { pending.get(m.id)!(m); pending.delete(m.id); }
      if (m.method === 'Runtime.exceptionThrown') console.log(`lightmap: page: ${m.params.exceptionDetails.exception?.description?.slice(0, 600)}`);
      if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
        console.log(`lightmap: page: ${m.params.args.map((a: any) => a.value ?? a.description ?? '').join(' ').slice(0, 600)}`);
      }
    });
    const send = (method: string, params: object = {}) => new Promise<any>(r => {
      const i = ++id;
      pending.set(i, r);
      ws.send(JSON.stringify({ id: i, method, params }));
    });
    const evaluate = async <T>(expression: string): Promise<T> => (await send('Runtime.evaluate', { expression, returnByValue: true })).result?.result?.value as T;

    await send('Runtime.enable');
    await send('Page.navigate', { url });
    console.log(`lightmap: baking in headless Chrome, ${MB} MB, cell ${CELL} m, ${SAMPLES} samples, ${BOUNCES} bounces (${url})`);

    const started = Date.now();
    let shown = 0, state = '';
    for (;;) {
      await sleep(3000);
      const s = await evaluate<{ state: string; log: string[]; error?: string } | null>(
        'window.bistroBake ? { state: bistroBake.state, log: bistroBake.log, error: bistroBake.error } : null');
      if (!s) {
        if (Date.now() - started > 10 * 60_000) throw new Error('lightmap: the scene did not load');
        continue;
      }
      for (const line of s.log.slice(shown)) console.log(`lightmap: ${line}`);
      shown = s.log.length;
      if (s.state !== state) { state = s.state; console.log(`lightmap: ${state} (${((Date.now() - started) / 1000).toFixed(0)} s)`); }
      if (s.state === 'failed') throw new Error(`lightmap: the bake failed: ${s.error}`);
      if (s.state === 'done') break;
    }

    // read the bytes out in base64 pieces
    const size = await evaluate<number>('bistroBake.bytes.length');
    const bytes = new Uint8Array(size);
    const PIECE = 1 << 20;
    for (let at = 0; at < size; at += PIECE) {
      const b64 = await evaluate<string>(`(() => { const b = bistroBake.bytes.subarray(${at}, ${at + PIECE}); let s = ''; for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode.apply(null, b.subarray(i, i + 8192)); return btoa(s); })()`);
      bytes.set(Buffer.from(b64, 'base64'), at);
    }
    writeFileSync(LIGHTMAP, bytes);
    const probes = await evaluate<number>('bistroBake.probes');
    console.log(`lightmap: wrote ${LIGHTMAP}, ${(size / (1 << 20)).toFixed(1)} MB, ${probes.toLocaleString()} probes, ${((Date.now() - started) / 1000).toFixed(0)} s`);
    ws.close();
  } finally {
    browser.kill();
    await server.close();
    await sleep(500);
    try { rmSync(profile, { recursive: true, force: true }); } catch { /* Chrome may still hold it */ }
  }
}

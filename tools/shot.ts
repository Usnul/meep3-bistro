// Screenshot the running showcase in a headless Chrome with WebGPU, over the DevTools protocol.
//
//   node tools/shot.ts [url] [--out build/shots/x.png] [--wait 20] [--size 1600x900] [--eval "js"]
//
// Uses a throwaway profile; prints the page's console errors and the #status text. For checking the scene
// from a terminal or CI-like setting where an interactive browser has no GPU.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const args = process.argv.slice(2);
const opt = (name: string, d: string) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1]! : d; };
const url = args.find(a => /^https?:/.test(a)) ?? 'http://127.0.0.1:5192/';
const out = opt('out', 'build/shots/shot.png');
const wait = Number(opt('wait', '20'));
const [w, h] = opt('size', '1600x900').split('x').map(Number) as [number, number];
const extra = opt('eval', '');

const CHROME = [
  process.env.CHROME,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find(p => p && existsSync(p))!;
const profile = mkdtempSync(join(tmpdir(), 'bistro-chrome-'));
const port = 9300 + Math.floor(Math.random() * 500);
const chrome = spawn(CHROME, [
  '--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
  '--enable-unsafe-webgpu', '--enable-features=Vulkan', '--ignore-gpu-blocklist', '--no-first-run',
  `--window-size=${w},${h}`, 'about:blank',
], { stdio: 'ignore' });

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
async function target(): Promise<string> {
  for (let i = 0; i < 50; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json() as { type: string; webSocketDebuggerUrl: string }[];
      const page = list.find(t => t.type === 'page');
      if (page) return page.webSocketDebuggerUrl;
    } catch { /* not up yet */ }
    await sleep(200);
  }
  throw new Error('chrome did not start');
}

const ws = new WebSocket(await target());
await new Promise(r => ws.addEventListener('open', r, { once: true }));
let id = 0;
const pending = new Map<number, (v: any) => void>();
const logs: string[] = [];
ws.addEventListener('message', e => {
  const m = JSON.parse(String(e.data));
  if (m.id && pending.has(m.id)) { pending.get(m.id)!(m); pending.delete(m.id); }
  if (m.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(m.params.type)) {
    logs.push(`[${m.params.type}] ${m.params.args.map((a: any) => a.value ?? a.description ?? '').join(' ').slice(0, 400)}`);
  }
  if (m.method === 'Runtime.exceptionThrown') logs.push(`[exception] ${m.params.exceptionDetails.exception?.description?.slice(0, 600)}`);
});
const send = (method: string, params: object = {}, ms = 60000) => new Promise<any>(r => {
  const i = ++id;
  const timer = setTimeout(() => { pending.delete(i); console.log(`(${method} timed out: the page is busy)`); r({}); }, ms);
  pending.set(i, v => { clearTimeout(timer); r(v); });
  ws.send(JSON.stringify({ id: i, method, params }));
});

await send('Runtime.enable');
await send('Page.enable');
await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url });
await sleep(wait * 1000);
if (extra) {
  const r = await send('Runtime.evaluate', { expression: extra, awaitPromise: true, returnByValue: true });
  console.log('eval:', JSON.stringify(r.result?.result?.value ?? r.result));
  await sleep(3000);
}
const status = await send('Runtime.evaluate', { expression: "document.getElementById('status')?.textContent", returnByValue: true });
const shot = await send('Page.captureScreenshot', { format: 'png' });
mkdirSync(dirname(out), { recursive: true });
if (shot.result?.data) writeFileSync(out, Buffer.from(shot.result.data, 'base64'));
console.log(`status: ${status.result?.result?.value}`);
for (const l of logs.slice(0, 30)) console.log(l);
console.log(`wrote ${out}`);
ws.close();
chrome.kill();
await sleep(500);
try { rmSync(profile, { recursive: true, force: true }); } catch { /* chrome may still hold it */ }
process.exit(0);

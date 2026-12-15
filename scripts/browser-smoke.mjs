// Real-browser smoke test over the Chrome DevTools Protocol. Zero dependencies (Node 22 global WebSocket and fetch).
// Loads a URL in headless Edge or Chrome, clicks "Try a sample" and "Screen this posting" in mock mode, and fails (exit 1) on
// any console error, uncaught exception, failed or 4xx/5xx request, request to /api/, or missing verdict.
// Stubbed-DOM unit tests cannot see a bundle that throws on load in a real browser; this can.
// Usage: node scripts/browser-smoke.mjs [--url <url>] [--shots <dir>] [--browser <path>]
//   default URL: the local dev server (web/dev-server.mjs), started on a free port and stopped afterwards.
//   Use it with the live URL only in mock mode: it never selects mode (a) or (b) and never types a key.
// It kills only the browser process it launched (by PID) and removes its own temporary profile.
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startDevServer } from '../web/dev-server.mjs';
const argv = process.argv.slice(2);
const opt = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
const SHOTS = opt('--shots') || join(tmpdir(), 'browser-test');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const withTimeout = (p, ms, what) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(`timeout: ${what}`)), ms))]);
function findBrowser() {
  const given = opt('--browser') || process.env.BROWSER_PATH;
  if (given) return given;
  const candidates = [
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    '/usr/bin/microsoft-edge', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  ];
  return candidates.find((p) => existsSync(p));
}
const problems = [];
const fail = (m) => { problems.push(m); console.log('FAIL', m); };
const ok = (m) => console.log('ok  ', m);
let server = null;
let child = null;
let profile = null;
function cleanup() {
  if (child && child.pid) {
    try {
      if (process.platform === 'win32') execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
      else child.kill('SIGKILL');
    } catch { /* already gone */ }
  }
  if (server) server.close();
  if (profile) setTimeout(() => { try { rmSync(profile, { recursive: true, force: true, maxRetries: 5 }); } catch { /* best effort */ } }, 1000).unref();
}
async function main() {
  let url = opt('--url');
  if (!url) {
    server = await startDevServer({ port: 0 });
    url = `http://127.0.0.1:${server.address().port}/`;
  }
  console.log('target:', url);
  const exe = findBrowser();
  if (!exe) { fail('no msedge/chrome found; pass --browser <path>'); return; }
  mkdirSync(SHOTS, { recursive: true });
  profile = mkdtempSync(join(tmpdir(), 'smoke-profile-'));
  child = spawn(exe, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--disable-gpu', '--disk-cache-size=1', 'about:blank'], { stdio: 'ignore' });
  child.on('error', (e) => fail(`could not launch browser: ${e.message}`));
  let port = null;
  for (let i = 0; i < 60 && !port; i++) {
    await sleep(250);
    try { port = Number(readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]); } catch { /* not yet */ }
  }
  if (!port) { fail('browser did not open a DevTools port'); return; }
  let target;
  for (let i = 0; i < 30 && !target; i++) {
    try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page'); } catch { /* retry */ }
    if (!target) await sleep(250);
  }
  if (!target) { fail('no page target'); return; }
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await withTimeout(new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('websocket error')); }), 10000, 'websocket');
  let id = 0;
  const pending = new Map();
  const reqs = new Map();
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.id && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id); return; }
    const p = d.params || {};
    if (d.method === 'Runtime.consoleAPICalled' && p.type === 'error') fail(`console.error: ${(p.args || []).map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 200)}`);
    if (d.method === 'Runtime.exceptionThrown') fail(`uncaught exception: ${(p.exceptionDetails.exception?.description || p.exceptionDetails.text || '').slice(0, 300)}`);
    if (d.method === 'Log.entryAdded' && p.entry.level === 'error' && !/status of 4\d\d|status of 5\d\d/.test(p.entry.text)) fail(`log error: ${p.entry.text} ${p.entry.url || ''}`.slice(0, 300));
    if (d.method === 'Network.requestWillBeSent') {
      reqs.set(p.requestId, p.request.url);
      if (/\/api\//.test(new URL(p.request.url).pathname)) fail(`unexpected request to ${p.request.url} (smoke must stay in mock mode)`);
    }
    if (d.method === 'Network.responseReceived' && p.response.status >= 400) fail(`HTTP ${p.response.status} ${p.response.url}`);
    if (d.method === 'Network.loadingFailed' && !p.canceled) fail(`request failed: ${reqs.get(p.requestId) || ''} ${p.errorText}`);
  };
  const send = (method, params = {}) => withTimeout(new Promise((res) => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); }), 15000, method);
  const ev = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.result.exceptionDetails) throw new Error(`evaluate failed: ${JSON.stringify(r.result.exceptionDetails).slice(0, 200)}`);
    return r.result.result.value;
  };
  const shot = async (name) => {
    const r = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
    const f = join(SHOTS, `smoke-${name}.png`);
    writeFileSync(f, Buffer.from(r.result.data, 'base64'));
    console.log('screenshot:', f);
  };
  for (const m of ['Page.enable', 'Runtime.enable', 'Network.enable', 'Log.enable']) await send(m);
  await send('Network.setCacheDisabled', { cacheDisabled: true });
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url });
  for (let i = 0; i < 40; i++) { await sleep(500); try { if ((await ev('document.readyState')) === 'complete') break; } catch { /* navigating */ } }
  await sleep(1500);
  await shot('1-loaded');
  // init() only runs when the bundle imported cleanly; a dead page has no wired buttons.
  const hasUi = await ev("!!document.querySelector('#run') && !!document.querySelector('#try-sample')");
  if (!hasUi) { fail('page has no #run / #try-sample'); return; }
  await ev("(() => { const m = document.querySelector('input[name=mode][value=mock]'); if (m) m.click(); })()");
  await ev("document.querySelector('#try-sample').click()");
  await sleep(300);
  const filled = await ev("document.querySelector('#jd').value.length > 80 && document.querySelector('#resume').value.length > 200");
  if (!filled) fail('Try a sample did not fill the job description and resume (page script is not running)');
  else ok('Try a sample filled the form');
  await ev("document.querySelector('#run').click()");
  let verdict = '';
  for (let i = 0; i < 30 && !verdict; i++) {
    await sleep(500);
    verdict = await ev("(() => { const o = document.querySelector('#out'); return o && !o.hidden ? document.querySelector('#verdict').textContent.trim() : ''; })()");
  }
  if (!/^(Apply|Stretch|Skip)\b/.test(verdict)) fail(`no verdict after Run (got "${verdict}")`);
  else ok(`verdict: ${verdict}`);
  await shot('2-result');
  // Invalid criteria must never fail silently.
  await ev("(() => { document.querySelector('#criteria-details').open = true; const s = document.querySelector('#c-stretchAtYears'); const k = document.querySelector('#c-skipAtYears'); s.value = '5'; k.value = '5'; })()");
  await ev("document.querySelector('#run').click()");
  await sleep(1000);
  const banner = await ev("(() => { const b = document.querySelector('#banner'); return b.hidden ? '' : b.textContent; })()");
  if (!/Stretch must be below Skip/.test(banner)) fail(`stretch >= skip showed no clear message (banner: "${banner}")`);
  else ok(`criteria message: ${banner}`);
  await shot('3-criteria-message');
  ws.close();
}
const guard = setTimeout(() => { fail('global timeout (120 s)'); cleanup(); process.exit(1); }, 120000);
try {
  await main();
} catch (e) {
  fail(`script error: ${e.message}`);
}
clearTimeout(guard);
cleanup();
console.log(problems.length ? `SMOKE FAILED (${problems.length} problem${problems.length === 1 ? '' : 's'})` : 'SMOKE PASSED');
setTimeout(() => process.exit(problems.length ? 1 : 0), 300);

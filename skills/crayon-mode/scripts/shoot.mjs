#!/usr/bin/env node
// Deterministic screenshot / GIF capture for browser games.
//
// It loads the game in headless Chrome with a virtual clock: requestAnimationFrame,
// performance.now, Date.now and Math.random are replaced, so the game advances by
// exactly the time we ask for, however slowly the machine renders. The same
// command gives the same picture every run, which makes before/after fair.
//
// Usage:
//   node shoot.mjs --url http://localhost:5173/?demo --out before.png --t 1.4
//   node shoot.mjs --url ... --gif after.gif --t 0.5 --seconds 4 --fps 15
//   node shoot.mjs --url ... --out a.png --keys "0.2:KeyW:down,1.0:Space,1.5:KeyC"
//   node shoot.mjs --url ... --gif a.gif --sheet a-sheet.png   (contact sheet of the GIF's frames)
//   node shoot.mjs --url ... --perf 6                          (real frame rate, no virtual clock)
//
// Options:
//   --url       page to open (required)
//   --out       PNG path for a still taken at --t
//   --gif       GIF path; records --seconds of game time starting at --t
//   --t         seconds of game time to run before the still / first GIF frame (default 2)
//   --seconds   GIF length in seconds (default 4)
//   --fps       GIF frame rate (default 15)
//   --size      viewport, e.g. 960x540 (default 960x540)
//   --gifwidth  GIF width in px (default 480)
//   --keys      comma list of time:Code[:down|up]; no suffix = tap (down then up next frame)
//   --eval      JavaScript run after every game frame, e.g. to move the camera for a close-up
//               and draw again: "game.camera.position.set(1,2,3); game.renderer.render(game.scene, game.camera)"
//   --sheet     PNG contact sheet of the GIF frames (12 frames in a 4x3 grid), so you can see motion in one image
//   --perf      measure the real frame rate for N seconds (uncapped, no virtual clock) and print it
//   --noreload  skip the warm-up reload (by default the page is loaded, given 1.5 s, then reloaded once,
//               so dev servers that re-optimise dependencies on first load can't spoil the shot)
//   --headed    show the browser window
//
// Needs Playwright (npm i -D playwright, or playwright-core) resolvable from the current
// directory, and Chrome or Chromium. It uses installed Google Chrome when it can find it.
// GIFs need ffmpeg on PATH.
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, all) => {
    if (a.startsWith('--')) acc.push([a.slice(2), all[i + 1] && !all[i + 1].startsWith('--') ? all[i + 1] : true]);
    return acc;
  }, [])
);
if (args.help || !args.url || (!args.out && !args.gif && !args.perf)) {
  console.error(`usage: node shoot.mjs --url <url> [options]
  --out still.png      still taken at --t seconds of game time (default 2)
  --gif clip.gif       --seconds (4) of game time from --t, at --fps (15), --gifwidth px wide (480)
  --sheet sheet.png    with --gif: 12 frames of the GIF in a 4x3 contact sheet
  --size 960x540       viewport (default 960x540)
  --keys "0.2:KeyW:down,1:Space"   key presses at game times (down/up, or a tap)
  --eval "js"          JS run after every game frame (e.g. move the camera and render again)
  --perf 6             real uncapped frame rate for N seconds instead of shots
  --noreload           skip the warm-up reload      --headed   show the browser
Page errors, console errors/warnings (including WebGL ones) and failed requests are printed.`);
  process.exit(args.help ? 0 : 1);
}

const req = createRequire(join(process.cwd(), 'noop.js'));
let pw;
for (const name of ['playwright', 'playwright-core', '@playwright/test']) {
  try { pw = req(name); break; } catch {}
}
if (!pw) {
  console.error('Playwright not found from ' + process.cwd() + '. Run: npm i -D playwright  (then: npx playwright install chromium, unless Google Chrome is installed)');
  process.exit(1);
}

const [W, H] = String(args.size || '960x540').split('x').map(Number);
const T0 = Number(args.t ?? 2);
const SECONDS = Number(args.seconds ?? 4);
const FPS = Number(args.fps ?? 15);
const GIFW = Number(args.gifwidth ?? 480);
const keyEvents = String(args.keys || '')
  .split(',')
  .filter(Boolean)
  .map((s) => {
    const [t, code, kind] = s.split(':');
    return { t: Number(t), code, kind: kind || 'tap', done: false };
  })
  .sort((a, b) => a.t - b.t);

const CHROME_PATHS = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
];
const launchOpts = {
  headless: !args.headed,
  args: ['--use-angle=default', '--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'],
};
if (args.perf) launchOpts.args.push('--disable-gpu-vsync', '--disable-frame-rate-limit');
const chromePath = CHROME_PATHS.find((p) => existsSync(p));
if (chromePath) launchOpts.executablePath = chromePath;

const browser = await pw.chromium.launch(launchOpts);
const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
page.on('pageerror', (e) => console.error('[page error]', e.message));
page.on('console', (m) => {
  if (m.type() !== 'error' && m.type() !== 'warning') return;
  if (/Failed to load resource/.test(m.text())) return; // reported with its URL below
  console.error('[console ' + m.type() + ']', m.text());
});
page.on('response', (r) => { if (r.status() >= 400 && !/favicon/.test(r.url())) console.error(`[http ${r.status()}] ${r.url()}`); });
page.on('requestfailed', (r) => { if (!/favicon/.test(r.url())) console.error(`[request failed] ${r.url()}`); });

if (args.perf) {
  await page.goto(args.url, { waitUntil: 'load' });
  await page.waitForTimeout(2500);
  const secs = Number(args.perf) || 6;
  const r = await page.evaluate(async (secs) => {
    const times = [];
    await new Promise((res) => { const t0 = performance.now(); const f = (t) => { times.push(t); if (t - t0 < secs * 1000) requestAnimationFrame(f); else res(); }; requestAnimationFrame(f); });
    const dts = times.slice(1).map((t, i) => t - times[i]).sort((a, b) => a - b);
    const avg = dts.reduce((a, b) => a + b, 0) / dts.length;
    return { fps: +(1000 / avg).toFixed(1), msAvg: +avg.toFixed(2), msP95: +dts[Math.floor(dts.length * 0.95)].toFixed(2) };
  }, secs);
  console.log(`perf ${W}x${H}: ${r.fps} fps uncapped (avg ${r.msAvg} ms, p95 ${r.msP95} ms per frame). 60 fps needs under 16.7 ms.`);
  await browser.close();
  process.exit(0);
}

await page.addInitScript(() => {
  // ---- virtual clock ----
  let now = 0;
  let queue = [];
  let nextId = 1;
  const realDateNow = Date.now();
  performance.now = () => now;
  Date.now = () => realDateNow + now;
  window.requestAnimationFrame = (cb) => { const id = nextId++; queue.push({ id, cb }); return id; };
  window.cancelAnimationFrame = (id) => { queue = queue.filter((q) => q.id !== id); };
  // seeded Math.random so shakes and particles match between runs
  let s = 123456789;
  Math.random = () => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return ((s >>> 0) % 1e9) / 1e9; };
  window.__vc = {
    step(ms) {
      now += ms;
      const q = queue; queue = [];
      for (const { cb } of q) { try { cb(now); } catch (e) { console.error(e); } }
      if (window.__vc.after) { try { window.__vc.after(); } catch (e) { console.error(e); } }
    },
    get now() { return now; },
  };
});

await page.goto(args.url, { waitUntil: 'load' });
// let module scripts and assets settle in real time; the virtual clock is not advancing yet
await page.waitForFunction(() => document.querySelector('canvas') !== null, null, { timeout: 30000 });
await page.waitForTimeout(1500);
if (!args.noreload) {
  // dev servers (Vite) may re-optimise new imports on the first load and reload the page mid-shot
  await page.reload({ waitUntil: 'load' });
  await page.waitForFunction(() => document.querySelector('canvas') !== null, null, { timeout: 30000 });
  await page.waitForTimeout(1500);
}

const STEP = 1000 / 60;
let gameTime = 0;
let targetTime = 0;
async function advance(seconds) {
  // step at 60 Hz until game time reaches the target, so any --fps keeps exact timing
  targetTime += seconds;
  const steps = Math.max(0, Math.round((targetTime - gameTime) * 60));
  for (let i = 0; i < steps; i++) {
    const tNow = gameTime;
    for (const k of keyEvents) {
      if (!k.done && k.t <= tNow) {
        k.done = true;
        if (k.kind === 'down') await page.keyboard.down(k.code);
        else if (k.kind === 'up') await page.keyboard.up(k.code);
        else { await page.keyboard.down(k.code); k.release = true; }
      } else if (k.release) {
        k.release = false;
        await page.keyboard.up(k.code);
      }
    }
    await page.evaluate((ms) => window.__vc.step(ms), STEP);
    gameTime += STEP / 1000;
  }
}

if (args.eval) await page.evaluate((code) => { window.__vc.after = new Function(code); }, String(args.eval));
await page.evaluate(() => window.__vc.step(0));
await advance(T0);

async function shot(path) {
  await page.screenshot({ path, type: 'png' });
}

if (args.out) {
  await shot(resolve(args.out));
  console.log('wrote', resolve(args.out));
}

if (args.gif) {
  const dir = mkdtempSync(join(tmpdir(), 'shoot-'));
  const n = Math.round(SECONDS * FPS);
  for (let i = 0; i < n; i++) {
    await shot(join(dir, `f${String(i).padStart(4, '0')}.png`));
    await advance(1 / FPS);
  }
  const out = resolve(args.gif);
  if (args.sheet) {
    const pick = Array.from({ length: 12 }, (_, i) => Math.round((i * (n - 1)) / 11));
    const sel = pick.map((k) => `eq(n\\,${k})`).join('+');
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', String(FPS), '-i', join(dir, 'f%04d.png'),
      '-vf', `select='${sel}',scale=480:-1,tile=4x3:padding=4:color=white`, '-frames:v', '1', resolve(args.sheet)]);
    console.log('wrote', resolve(args.sheet), `(frames ${pick.join(', ')} of ${n}, left to right, top to bottom)`);
  }
  execFileSync('ffmpeg', [
    '-y', '-loglevel', 'error', '-framerate', String(FPS), '-i', join(dir, 'f%04d.png'),
    '-vf', `scale=${GIFW}:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4`,
    '-loop', '0', out,
  ]);
  rmSync(dir, { recursive: true, force: true });
  console.log('wrote', out);
}

await browser.close();

// Shared setup for the browser tests: serves the game from this project folder,
// starts Chrome, and (optionally) swaps Firebase for the fake one in ./mockfb.
// Code: © Corey J Ruff
import { chromium } from 'playwright';
import http from 'http';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = process.env.ROOT || path.resolve(HERE, '..', '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.webp': 'image/webp', '.png': 'image/png', '.webmanifest': 'application/json', '.json': 'application/json' };

/** Start a web server and a browser. mock: true = use the fake Firebase. */
export async function start({ port = 9300, mock = true, viewport = { width: 1100, height: 700 } } = {}) {
  const server = http.createServer((req, res) => {
    const u = decodeURIComponent(req.url.split('?')[0]);
    const file = path.join(ROOT, u === '/' ? 'index.html' : u);
    if (!file.startsWith(ROOT)) { res.writeHead(403); return res.end(); }
    fs.readFile(file, (err, data) => {
      if (err) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
      res.end(data);
    });
  });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  // Uses your installed Chrome. Set CHROME=<path to chrome> to pick another browser.
  const browser = await chromium.launch(process.env.CHROME
    ? { executablePath: process.env.CHROME, args: ['--no-proxy-server'] }
    : { channel: 'chrome', args: ['--no-proxy-server'] });
  const ctx = await browser.newContext({ viewport });
  if (mock) {
    await ctx.route(/https:\/\/www\.gstatic\.com\/firebasejs\/.*/, (route) => route.fulfill({
      status: 200, contentType: 'text/javascript',
      body: fs.readFileSync(path.join(HERE, 'mockfb', route.request().url().split('/').pop())),
    }));
  }
  const errors = [];
  const watch = (page, who) => {
    page.on('pageerror', (e) => errors.push(`${who}: ${e.message}`));
    page.on('console', (m) => { if (m.type() === 'error' && !/404|Failed to load/.test(m.text())) errors.push(`${who}: ${m.text()}`); });
  };
  return {
    browser, ctx, errors, watch,
    base: `http://127.0.0.1:${port}/`,
    async close() { await browser.close(); server.close(); },
  };
}

/** Report checks the same way in every test. Returns the exit code. */
export function report(title, checks, errors) {
  console.log(`== ${title}`);
  for (const [name, ok] of checks) console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`);
  console.log(errors.length ? 'PAGE ERRORS:\n' + [...new Set(errors)].slice(0, 10).join('\n') : 'no page errors');
  return checks.every(([, ok]) => ok) && !errors.length ? 0 : 1;
}

/** One move for whoever's turn it is on this page, by tapping like a person. */
export async function tryMove(p) {
  if (await p.locator('#overlay:not(.hidden) button.by-slot').count()) {
    await p.locator('#overlay:not(.hidden) button.by-slot').first().click({ timeout: 1500 }).catch(() => {}); return 'draw';
  }
  const tile = p.locator('#hand svg.playable').first();
  if (await tile.count()) {
    await tile.click({ timeout: 1500 }).catch(() => {}); await p.waitForTimeout(120);
    const ghost = p.locator('svg .ghost').first();
    if (await ghost.count()) { await ghost.dispatchEvent('click'); return 'play'; }
  }
  if (await p.locator('#btnPass:not([disabled])').isVisible().catch(() => false)) { await p.click('#btnPass', { timeout: 1500 }).catch(() => {}); return 'pass'; }
  if (await p.locator('#btnDraw:not([disabled])').isVisible().catch(() => false)) { await p.click('#btnDraw', { timeout: 1500 }).catch(() => {}); return 'draw'; }
  return null;
}

/** Corey hosts, Lori joins. Returns { host, guest, code } with both in the lobby. */
export async function hostAndJoin(t, { mode = 'draw', players = 2, query = 'online=1' } = {}) {
  const host = await t.ctx.newPage(); t.watch(host, 'host');
  await host.goto(`${t.base}?${query}`);
  await host.click(`#segMode button[data-v="${mode}"]`);
  await host.click(`#segPlayers button[data-v="${players}"]`);
  await host.click('#btnOnline');
  await host.fill('#olName', 'Corey');
  await host.click('#olHost');
  await host.waitForFunction(() => /^[A-Z]{4}$/.test(document.querySelector('.room-code')?.textContent.trim() || ''));
  const code = (await host.locator('.room-code').textContent()).trim();
  const guest = await t.ctx.newPage(); t.watch(guest, 'guest');
  await guest.goto(`${t.base}?${query}`);
  await guest.click('#btnOnline');
  await guest.fill('#olName', 'Lori');
  await guest.click('#olJoin');
  await guest.fill('#olCode', code);
  await guest.click('#olGo');
  await guest.waitForSelector('.wait-host', { timeout: 8000 });
  await host.waitForSelector('.seat-row.guest', { timeout: 5000 });
  return { host, guest, code };
}

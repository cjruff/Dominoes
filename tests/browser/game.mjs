// Two tabs play an online game against each other by tapping, like people.
// Checks: lobby, wrong code, full game, guest waits for the host to deal, both screens
// agree on the scores, the guest's boneyard opens by itself, and the guest's device
// never receives anyone else's tiles.
//
//   node tests/browser/game.mjs [mode] [players] [hands]     e.g.  node tests/browser/game.mjs fives 3 3
//   LINK=local node tests/browser/game.mjs                    (tabs linked directly, no Firebase)
// Code: © Corey J Ruff
import { start, report, tryMove, hostAndJoin } from './setup.mjs';

const [MODE = 'draw', NP = '2', HANDS = '3'] = process.argv.slice(2);
const local = process.env.LINK === 'local';
const t = await start({ port: +(process.env.PORT || 9310), mock: !local });
const checks = [];
const ok = (n, v) => checks.push([n, !!v]);

// A wrong code first
{
  const p = await t.ctx.newPage(); t.watch(p, 'wrong-code');
  await p.goto(`${t.base}?${local ? 'online=local' : 'online=1'}`);
  await p.click('#btnOnline'); await p.fill('#olName', 'Tester'); await p.click('#olJoin');
  await p.fill('#olCode', 'ZZZZ'); await p.click('#olGo');
  ok('wrong code says no game found', await p.waitForSelector('#olMsg:has-text("No game found")', { timeout: 9000 }).then(() => true, () => false));
  await p.close();
}

const { host, guest, code } = await hostAndJoin(t, { mode: MODE, players: +NP, query: local ? 'online=local' : 'online=1' });
ok(`room ${code}: guest waits for Corey to start`, /Corey/.test(await guest.locator('.wait-host').textContent()));
ok('host sees Lori joined', /Lori/.test(await host.locator('.seat-row.guest').textContent()));

// Record everything Lori's tab receives (fake Firebase or tab link), to check privacy
await guest.evaluate((c) => {
  window.__seen = [];
  const a = new BroadcastChannel(`moes-dominoes-room-${c}`); a.onmessage = (e) => window.__seen.push(e.data);
  const b = new BroadcastChannel('mockdb'); b.onmessage = (e) => { const d = e.data; if (d.kind === 'push' && d.v && d.parent === `rooms/${c}/msgs`) window.__seen.push(JSON.parse(d.v.d)); };
}, code);

await host.click('#olStart');
ok('guest enters the game when the host starts', await guest.waitForSelector('#game:not(.hidden)', { timeout: 8000 }).then(() => true, () => false));
ok("host's card on the guest's screen says Online", await guest.locator('.dock[data-idx="0"] .lv:has-text("Online")').count());

const moves = { host: 0, guest: 0 };
let hands = 0, compared = 0, mismatches = 0, autoOpened = 0, notOpened = 0;
const t0 = Date.now();
while (Date.now() - t0 < 170000) {
  await host.waitForTimeout(100);
  if (await host.locator('#btnAgain').isVisible().catch(() => false)) break;
  if (await host.locator('#btnNext').isVisible().catch(() => false)) {
    hands++;
    await guest.waitForSelector('.panel.summary .wait-host', { timeout: 5000 }).catch(() => {});
    if (!(await guest.locator('.panel.summary .wait-host').count())) ok(`hand ${hands}: guest sees the result and waits for the host`, false);
    compared++;
    if ((await host.locator('#scoreBadge').textContent()) !== (await guest.locator('#scoreBadge').textContent())) mismatches++;
    if (hands >= +HANDS) break;
    await host.click('#btnNext');
    continue;
  }
  if (await tryMove(host)) { moves.host++; continue; }
  // Lori never taps Draw: her boneyard should open by itself
  if (await guest.locator('#btnDraw:not([disabled])').isVisible().catch(() => false) && !(await guest.locator('#overlay:not(.hidden) button.by-slot').count())) {
    await guest.waitForTimeout(1500);
    if (await guest.locator('#overlay:not(.hidden) button.by-slot').count()) autoOpened++; else { notOpened++; await guest.click('#btnDraw').catch(() => {}); }
    continue;
  }
  if (await tryMove(guest)) moves.guest++;
}
ok(`${hands} hands played (Corey ${moves.host} moves, Lori ${moves.guest})`, hands > 0 && moves.guest > 0);
ok('scores matched on both screens at every hand end', compared > 0 && mismatches === 0);
ok(`Lori's boneyard opened by itself (${autoOpened} times, missed ${notOpened})`, notOpened === 0);

const priv = await guest.evaluate(() => {
  let views = 0, bad = 0;
  for (const m of window.__seen) {
    if (m.t !== 'view') continue;
    views++;
    for (const p of m.view.players) if (p.idx !== m.seat && p.hand.some((x) => x[0] !== -1)) bad++;
    if (m.view.boneyard.some((x) => x[0] !== -1)) bad++;
  }
  return { views, bad };
});
ok(`${priv.views} views reached Lori's tab, none showing hidden tiles`, priv.views > 0 && priv.bad === 0);

const code_ = report(`online game: ${MODE}, ${NP} players${local ? ', tab link' : ', fake Firebase'}`, checks, t.errors);
await t.close();
process.exit(code_);

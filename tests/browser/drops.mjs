// People dropping out of online games, over the fake Firebase.
//   node tests/browser/drops.mjs [scenario]      (no scenario = all, one after another; about 3 minutes)
// Scenarios:
//   lobbyDrop     guest drops in the lobby                -> seat frees up
//   hostClose     host closes the tab mid-game            -> guest sees "Corey closed the game"
//   hostBlip      host drops, back in 8 s                 -> guest banner, then clears; game continues
//   hostGone      host drops for good                     -> guest countdown, then "didn't come back"
//   guestBlip     guest drops, back in 8 s                -> host sees Offline, then Online; no prompt
//   guestReplace  guest drops; host lets a computer play  -> game continues; guest told when back
// Code: © Corey J Ruff
import { start, report, tryMove, hostAndJoin } from './setup.mjs';

const ALL = ['lobbyDrop', 'hostClose', 'hostBlip', 'hostGone', 'guestBlip', 'guestReplace'];
const which = process.argv[2] ? [process.argv[2]] : ALL;
const secs = (t0) => ((Date.now() - t0) / 1000).toFixed(1);
let failed = 0;

for (const [i, SCEN] of which.entries()) {
  const t = await start({ port: 9320 + i, mock: true });
  const checks = [];
  const ok = (n, v) => checks.push([n, !!v]);
  const { host, guest } = await hostAndJoin(t);

  const playFor = async (ms) => {
    let n = 0; const t1 = Date.now();
    while (Date.now() - t1 < ms) {
      if (await host.locator('#btnNext').isVisible().catch(() => false)) await host.click('#btnNext');
      if ((await tryMove(host)) || (await tryMove(guest))) n++;
      await host.waitForTimeout(150);
    }
    return n;
  };

  if (SCEN === 'lobbyDrop') {
    await guest.evaluate(() => window.__mockDrop());
    const t0 = Date.now();
    await host.waitForFunction(() => !document.querySelector('.seat-row.guest'), null, { timeout: 8000 }).catch(() => {});
    ok(`host's lobby frees Lori's seat (${secs(t0)}s)`, !(await host.locator('.seat-row.guest').count()));
    ok('Start goes back to disabled', await host.locator('#olStart').isDisabled());
  } else {
    await host.click('#olStart');
    await guest.waitForSelector('#game:not(.hidden)', { timeout: 8000 });
    await playFor(6000);

    if (SCEN === 'hostClose') {
      const t0 = Date.now();
      await host.close({ runBeforeUnload: true });
      await guest.waitForSelector('#panel:has-text("closed the game")', { timeout: 8000 }).catch(() => {});
      ok(`guest told "Corey closed the game." (${secs(t0)}s)`, /Corey closed the game/.test(await guest.locator('#panel').innerText()));
      ok('guest is back on the main screen', await guest.locator('#setup:not(.hidden)').count());
    }

    if (SCEN === 'hostBlip' || SCEN === 'hostGone') {
      const t0 = Date.now();
      await host.evaluate(() => window.__mockDrop());
      await guest.waitForSelector('#hostLost', { timeout: 6000 }).catch(() => {});
      ok(`guest sees "Lost connection to Corey" (${secs(t0)}s)`, /Lost connection to Corey/.test(await guest.locator('#hostLost').innerText().catch(() => '')));
      if (SCEN === 'hostBlip') {
        await guest.waitForTimeout(8000);
        await host.evaluate(() => window.__mockRestore());
        await guest.waitForFunction(() => !document.getElementById('hostLost'), null, { timeout: 6000 }).catch(() => {});
        ok('banner clears when Corey comes back', !(await guest.locator('#hostLost').count()));
        ok(`game carries on afterwards`, (await playFor(10000)) > 2);
        ok('both screens agree on the scores', (await host.locator('#scoreBadge').textContent()) === (await guest.locator('#scoreBadge').textContent()));
      } else {
        await guest.waitForSelector('#panel:has-text("didn\'t come back")', { timeout: 70000 }).catch(() => {});
        ok(`after the countdown: "Corey didn't come back" (${secs(t0)}s)`, /didn't come back/.test(await guest.locator('#panel').innerText()));
        ok('guest is back on the main screen', await guest.locator('#setup:not(.hidden)').count());
      }
    }

    if (SCEN === 'guestBlip' || SCEN === 'guestReplace') {
      const t0 = Date.now();
      await guest.evaluate(() => window.__mockDrop());
      await host.waitForFunction(() => [...document.querySelectorAll('.dock .lv')].some((e) => e.textContent === 'Offline'), null, { timeout: 6000 }).catch(() => {});
      ok(`host's table shows Lori as Offline (${secs(t0)}s)`, await host.locator('.dock .lv:has-text("Offline")').count());
      if (SCEN === 'guestBlip') {
        await host.waitForTimeout(8000);
        await guest.evaluate(() => window.__mockRestore());
        await host.waitForFunction(() => [...document.querySelectorAll('.dock .lv')].some((e) => e.textContent === 'Online'), null, { timeout: 6000 }).catch(() => {});
        ok('back to Online when she returns', await host.locator('.dock .lv:has-text("Online")').count());
        await host.waitForTimeout(14000);
        ok('no replace prompt after she came back', !(await host.locator('#olReplace').count()));
        ok('game carries on with Lori', (await playFor(10000)) > 2);
        ok('both screens agree on the scores', (await host.locator('#scoreBadge').textContent()) === (await guest.locator('#scoreBadge').textContent()));
      } else {
        const t1 = Date.now();
        while (Date.now() - t1 < 40000 && !(await host.locator('#olReplace').count())) {
          if (await host.locator('#btnNext').isVisible().catch(() => false)) await host.click('#btnNext');
          await tryMove(host); await host.waitForTimeout(300);
        }
        ok(`host asked "Computer plays for Lori" (${secs(t0)}s after the drop)`, await host.locator('#olReplace').count());
        await host.click('#olReplace');
        await host.waitForTimeout(500);
        ok("her seat now shows a computer level", await host.locator('.dock .lv:has-text("Medium")').count());
        await guest.evaluate(() => window.__mockRestore());
        await guest.waitForSelector('#panel:has-text("away too long")', { timeout: 6000 }).catch(() => {});
        ok('when Lori comes back she is told a computer took her seat', /away too long/.test(await guest.locator('#panel').innerText()));
      }
    }
  }
  if (report(SCEN, checks, t.errors)) failed++;
  await t.close();
}
process.exit(failed ? 1 : 0);

const { chromium } = require('playwright'); const { execSync } = require('child_process');
(async () => {
  const b = await chromium.launch(); const errs = []; const p = await (await b.newContext({ viewport: { width: 1280, height: 720 } })).newPage(); p.on('pageerror', e => errs.push(e.message));
  await p.goto('http://localhost:8787/'); await p.waitForSelector('[data-act="mode:online"]:not(.off)');
  await p.click('[data-act="mode:online"]'); await p.click('[data-act="room:new"]'); await p.waitForSelector('.room-head .code');
  execSync(__dirname + '/stopsrv.sh'); execSync(__dirname + '/startsrv.sh');
  let msg = '';
  for (let i = 0; i < 20 && !msg; i++) { await p.waitForTimeout(1000); msg = await p.locator('.net-msg').first().innerText({ timeout: 500 }).catch(() => ''); }
  console.log('net-msg:', msg); console.log('errors', errs); await b.close();
})();

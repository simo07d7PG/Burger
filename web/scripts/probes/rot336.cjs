const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch(); const ctx = await b.newContext({ viewport: { width: 844, height: 390 }, hasTouch: true }); const p = await ctx.newPage(); const errs = []; p.on('pageerror', e => errs.push(e.message));
  await p.goto('http://localhost:8787/'); await p.evaluate(() => { localStorage.clear(); localStorage.setItem('bt.coach','0'); }); await p.reload(); await p.waitForTimeout(800);
  await p.click('[data-act="mode:ai"]'); await p.click('[data-act="pick:fry"]'); await p.click('[data-act="ready"]'); await p.waitForTimeout(500);
  await p.locator('.prep-card [data-act="ready"]').click({ timeout: 5000 }).catch(() => {}); await p.waitForTimeout(3000);
  const clock = () => p.locator('.wall-clock, .clock-tag').first().innerText({ timeout: 2000 }).then(t => t.replace(/\n/g, ' ')).catch(() => '?');
  console.log('landscape clock', await clock(), 'pause', await p.locator('.pause-card').count());
  await p.setViewportSize({ width: 390, height: 844 }); await p.waitForTimeout(5000);
  const c1 = await clock(); await p.setViewportSize({ width: 844, height: 390 }); await p.waitForTimeout(500);
  console.log('after portrait 5s clock', c1, 'pause-card', await p.locator('.pause-card').count(), 'errs', errs); await b.close();
})();

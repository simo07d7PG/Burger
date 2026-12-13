const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: 1280, height: 720 } }); const errs = []; p.on('pageerror', e => errs.push(e.message));
  await p.goto('http://localhost:8787/'); await p.evaluate(() => { localStorage.clear(); localStorage.setItem('bt.coach','0'); }); await p.reload(); await p.waitForTimeout(800);
  await p.click('[data-act="mode:ai"]'); await p.click('[data-act="pick:counter"]'); await p.click('[data-act="ready"]'); await p.waitForTimeout(500);
  await p.locator('.prep-card [data-act="ready"]').click({ timeout: 5000 }).catch(() => {}); await p.waitForTimeout(4000);
  const c = async (sel) => { const r = await p.locator(sel).first().boundingBox(); return {x:r.x+r.width/2,y:r.y+r.height/2}; };
  let a = await c('[data-src="cupstack:M"]'); let t = await c('[data-drop="nozzle:cola"]');
  await p.mouse.move(a.x,a.y); await p.mouse.down(); await p.mouse.move(t.x,t.y+20,{steps:6}); await p.waitForTimeout(1500);
  console.log('pouring before hide', await p.locator('.pouring').count());
  await p.evaluate(() => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); document.dispatchEvent(new Event('visibilitychange')); });
  await p.waitForTimeout(800);
  await p.evaluate(() => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => false }); document.dispatchEvent(new Event('visibilitychange')); });
  await p.waitForTimeout(800);
  console.log('pouring after return', await p.locator('.pouring').count(), 'pause-card', await p.locator('.pause-card').count());
  await p.mouse.up(); await p.waitForTimeout(300);
  console.log('errors', errs); await b.close();
})();

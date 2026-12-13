const { chromium, devices } = require('playwright');
(async () => {
  const b = await chromium.launch(); const errs = [];
  const runs = [['ai','board'],['ai','fry'],['ai','counter'],['solo','board'],['ai','board','Pixel 7 landscape']];
  for (const [md, r, dev] of runs) {
    const tag = md + '-' + r + (dev ? '-ph' : '');
    const ctx = dev ? await b.newContext({...devices[dev]}) : await b.newContext({ viewport: { width: 1280, height: 720 } });
    const p = await ctx.newPage();
    p.on('pageerror', e => errs.push(tag + ': ' + e.message));
    p.on('console', m => { if (m.type()==='error') errs.push(tag+' console: '+m.text()); });
    await p.goto('http://localhost:8787/');
    await p.click(`[data-act="mode:${md}"]`); await p.click(`[data-act="pick:${r}"]`); await p.click('[data-act="ready"]'); await p.waitForTimeout(700);
    await p.screenshot({ path: `/tmp/shots/f57-${tag}-0prep.png` });
    await p.click('.dbg-open'); if (md==='ai') await p.click(`[data-act="stub:${r}"]`); for (let k=0;k<8;k++) await p.click('[data-act="money:50000"]'); await p.click('.dbg-open');
    await p.click('.prep-card [data-act="ready"]');
    await p.click('.dbg-open'); await p.click('[data-act="speed:8"]'); await p.click('[data-act="jump:625"]'); await p.click('.dbg-open');
    for (let i=0;i<60;i++){ await p.waitForTimeout(250); if (await p.locator('.rush-banner:not(.hidden)').count()) break; }
    await p.screenshot({ path: `/tmp/shots/f57-${tag}-1rush.png` });
    await p.waitForSelector('.last-call-tag', { timeout: 60000 }).catch(()=>errs.push(tag+': no last-call tag'));
    await p.screenshot({ path: `/tmp/shots/f57-${tag}-2last.png` });
    await p.waitForSelector('.receipt', { timeout: 90000 }).catch(()=>errs.push(tag+': no receipt'));
    await p.waitForTimeout(3000);
    await p.screenshot({ path: `/tmp/shots/f57-${tag}-3settle.png` });
    console.log(tag, 'net:', await p.locator('.receipt tr.sum td').innerText().catch(()=>'?'), 'stamp', await p.locator('.rc-stamp').innerText().catch(()=>'?'));
    await p.click('[data-act="buy:phuSlot"]').catch(()=>console.log(tag,'cant buy phuSlot'));
    await p.click('.receipt [data-act="ready"]').catch(()=>errs.push(tag+': no next-day btn'));
    await p.waitForTimeout(800);
    await p.screenshot({ path: `/tmp/shots/f57-${tag}-4day2prep.png` });
    await p.click('.prep-card [data-act="ready"]').catch(()=>errs.push(tag+': no day2 prep card'));
    await p.waitForTimeout(2500);
    await p.screenshot({ path: `/tmp/shots/f57-${tag}-5day2.png` });
    console.log(tag, 'clock', (await p.locator('.wall-clock').innerText().catch(()=>'?')).replace(/\n/g,' '), '| overlays', await p.evaluate(()=>['.prep-card','.open-fx','.coach:not(.hidden)','.rush-banner:not(.hidden)','.closed-sign'].map(s=>s+':'+document.querySelectorAll(s).length).join(' ')));
    { const w = await p.evaluate(() => getComputedStyle(document.querySelector('.stage')).width); if (w !== '1280px') errs.push(tag + ': stage width ' + w); }
    await ctx.close();
  }
  console.log('errors', errs); await b.close();
})();

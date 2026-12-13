// 2일 차 신입 점검: 1일 차는 AI가 내 자리를 대신(×8) → 상점 '추천' 구매 → 2일 차를 안내만 따라. usage: node follow76.cjs <role> [speed]
const { chromium } = require('playwright');
const role = process.argv[2] || 'board';
const speed = process.argv[3] || '2';
(async () => {
  const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: 1280, height: 720 } });
  const errs = []; p.on('pageerror', (e) => errs.push(e.message));
  await p.goto('http://localhost:8787/');
  await p.evaluate(() => localStorage.clear()); await p.reload(); await p.waitForTimeout(800);
  await p.click('[data-act="mode:solo"]'); await p.click(`[data-act="pick:${role}"]`); await p.click('[data-act="ready"]'); await p.waitForTimeout(500);
  if (process.env.JUMP) { await p.click('.dbg-open'); await p.click('[data-act="day:2"]'); await p.click('[data-act="coachall"]'); await p.click(`[data-act="speed:${speed}"]`); await p.click('.dbg-open'); }
  if (!process.env.JUMP) {
  await p.click('.dbg-open'); await p.click(`[data-act="stub:${role}"]`); await p.click('[data-act="speed:8"]'); await p.click('.dbg-open');
  await p.locator('.prep-card [data-act="ready"]').click({ timeout: 3000 }).catch(() => console.log('noprep'));
  await p.waitForSelector('.receipt', { timeout: 300000 });
  await p.waitForTimeout(3000);
  console.log('day1', (await p.locator('.receipt').innerText({ timeout: 500 })).replace(/\n+/g, ' | ').slice(0, 200));
  const rec = await p.evaluate(() => { const b = document.querySelector('.shop-item.rec [data-act^="buy:"]'); return b ? b.getAttribute('data-act') : null; });
  console.log('buy', rec);
  if (rec) await p.click(`[data-act="${rec}"]`);
  await p.click('.dbg-open'); await p.click(`[data-act="stub:${role}"]`); await p.click(`[data-act="speed:${speed}"]`); if (process.argv[4] === 'full') await p.click('[data-act="coachall"]'); await p.click('.dbg-open');
  await p.click('.receipt [data-act="ready"]');
  await p.waitForTimeout(800);
  }
  await p.locator('.prep-card [data-act="ready"]').click({ timeout: 5000 }).catch(() => console.log('noprep2'));
  await p.waitForTimeout(1500);
  const info = () => p.evaluate(() => {
    const c = document.querySelector('.coach:not(.hidden)');
    const vis = (s) => { if (!s) return null; const e = [...document.querySelectorAll(s)].find((e) => e.getBoundingClientRect().width > 0); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width, h: r.height }; };
    return { text: c ? c.textContent.trim() : null, sel: c?.dataset.sel, to: c?.dataset.to, box: vis(c?.dataset.sel), dest: vis(c?.dataset.to || null), receipt: !!document.querySelector('.receipt') };
  });
  const all = (s) => p.evaluate((s) => [...document.querySelectorAll(s)].filter((e) => e.getBoundingClientRect().width > 0).map((e) => { const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }), s);
  const center = async (s) => (await all(s))[0] || null;
  const counts = {}; let same = 0, last = '', stuck = [];
  const t0 = Date.now();
  while (Date.now() - t0 < 14 * 60000) {
    const i = await info();
    if (i.receipt) break;
    if (process.env.PHULOG && Date.now() - (globalThis.lastLog || 0) > 8000) { globalThis.lastLog = Date.now(); console.log('PHU', await p.evaluate(() => [document.querySelector('.wall-clock')?.textContent?.trim(), document.querySelector('.obj-phu')?.textContent?.replace(/\s+/g, ' ').slice(0, 140), (() => { const c = document.querySelector('.coach'); return c ? (c.classList.contains('hidden') ? 'HIDDEN ' : 'SHOW ') + c.dataset.sel + ' ' + c.textContent : 'nocoach'; })(), document.querySelector('.kds, .obj-kds')?.textContent?.replace(/\s+/g,' ').slice(0, 80)].join(' | '))); }
    if (process.argv[4] === 'idle' || !i.text || !i.box) { await p.waitForTimeout(500); continue; }
    const key = i.text + '|' + i.sel;
    counts[i.text] = (counts[i.text] || 0) + 1;
    same = key === last ? same + 1 : 0; last = key;
    if (same === 12) { stuck.push(key); console.log('STUCK?', key, i.to); await p.screenshot({ path: `/tmp/shots/f118-${role}-stuck${stuck.length}.png` }); }
    const { box, dest, text: txt } = i;
    const down = async () => { await p.mouse.move(box.x, box.y); await p.mouse.down(); };
    try {
      if (/그어/.test(txt) && dest) { await down(); await p.mouse.move(dest.x - 50, dest.y - 10, { steps: 6 }); await p.mouse.move(dest.x + 50, dest.y - 10, { steps: 10 }); await p.mouse.up(); }
      else if (/소금통/.test(txt)) { const bin = await center('[data-drop="bin"]'); await down(); await p.mouse.move(bin.x, bin.y, { steps: 6 }); for (let k = 0; k < 6; k++) { await p.mouse.move(bin.x, bin.y - 22, { steps: 3 }); await p.mouse.move(bin.x, bin.y + 10, { steps: 3 }); } await p.mouse.up(); }
      else if (/흔들/.test(txt)) { await down(); for (let k = 0; k < 4; k++) { await p.mouse.move(box.x + 40, box.y, { steps: 3 }); await p.mouse.move(box.x - 40, box.y, { steps: 3 }); } await p.mouse.move(box.x, box.y, { steps: 2 }); await p.mouse.up(); }
      else if (/상자를 통에/.test(txt) && dest) { const bin = await center('[data-drop="bin"]'); await down(); await p.mouse.move(bin.x, bin.y, { steps: 6 }); for (let k = 0; k < 40; k++) { await p.waitForTimeout(150); if (await p.evaluate(() => !!document.querySelector('.carton.ready'))) break; } await p.mouse.move(dest.x, dest.y, { steps: 8 }); await p.mouse.up(); }
      else if (/노즐 아래|기계 아래/.test(txt) && dest) {
        await down(); await p.mouse.move(dest.x, dest.y + 20, { steps: 6 });
        // 선까지: 안내가 '뚜껑'으로 바뀌거나 최대 6초
        for (let k = 0; k < 30; k++) { await p.waitForTimeout(200); const fill = await p.evaluate(() => { const c = document.querySelector('.carry-ct i[style*="--f"]'); return c ? c.style.getPropertyValue('--f') : ''; }); if (fill && Number(fill) >= 0.86) break; if (k > 4 && fill === '' && k * 200 > 3000 / speed) break; }
        await p.mouse.up();
      }
      else if (/부어|대고 있으면/.test(txt) && dest) { await down(); await p.mouse.move(dest.x, dest.y, { steps: 6 }); await p.waitForTimeout(1500 / speed + 400); await p.mouse.up(); }
      else if (/레인/.test(txt)) { const lanes = await all('[data-drop^="lane:"]'); await down(); for (const l of lanes) await p.mouse.move(l.x, l.y, { steps: 5 }); await p.mouse.up(); }
      else if (/말풍선/.test(txt) && dest) { const reqs = await all('.bubble .req:not(.in)'); await down(); for (const r of reqs) await p.mouse.move(r.x, r.y, { steps: 3 }); await p.mouse.move(dest.x, dest.y, { steps: 8 }); await p.mouse.up(); }
      else if (dest) { await down(); await p.mouse.move(dest.x, dest.y, { steps: 10 }); await p.mouse.up(); }
      else await p.mouse.click(box.x, box.y);
    } catch (e) { console.log('act err', e.message.slice(0, 80)); await p.mouse.up().catch(() => {}); }
    await p.waitForTimeout(250);
  }
  const rc = await p.locator('.receipt').innerText({ timeout: 500 }).catch(() => 'NO RECEIPT');
  console.log(`== ${role} ${Math.round((Date.now() - t0) / 1000)}s`);
  console.log(rc.replace(/\n+/g, ' | ').slice(0, 900));
  console.log('top hints', Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 10));
  console.log('stuck', stuck);
  await p.screenshot({ path: `/tmp/shots/f118-${role}-${process.argv[4] || "nudge"}-end.png` });
  console.log('errs', errs); await b.close();
})();

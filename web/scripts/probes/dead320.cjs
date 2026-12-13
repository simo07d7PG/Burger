const { chromium } = require('playwright');
(async () => {
  const b = await chromium.launch(); const errs = [];
  const mk = async () => { const c = await b.newContext({ viewport: { width: 1280, height: 720 } });
    await c.addInitScript(() => { const W = window.WebSocket; window.__all = []; window.__mute = () => window.__all.forEach(w => w.dead = true);
      window.WebSocket = class extends W { constructor(...a) { super(...a); window.__all.push(this); const add = this.addEventListener.bind(this);
        this.addEventListener = (t, fn, o) => add(t, t === 'message' ? (ev) => { if (!this.dead) fn(ev); } : fn, o); }
        send(d) { if (!this.dead) super.send(d); } }; });
    const p = await c.newPage(); p.on('pageerror', e => errs.push(e.message)); return p; };
  const U = 'http://localhost:8787/';
  const A = await mk(); await A.goto(U); await A.waitForSelector('[data-act="mode:online"]:not(.off)');
  await A.click('[data-act="mode:online"]'); await A.click('[data-act="room:new"]'); await A.waitForSelector('.room-head .code');
  const code = (await A.locator('.room-head .code').innerText()).trim();
  const B = await mk(); await B.goto(U + '?room=' + code); await B.waitForSelector('.room-head .code');
  await A.waitForTimeout(500);
  const picks = async () => (await B.locator('.picks').innerText({ timeout: 2000 })).replace(/\n/g, ' ');
  console.log('before', await picks());
  await A.evaluate(() => window.__mute());
  let saw = false;
  for (let i = 0; i < 24; i++) { await A.waitForTimeout(500); const t = await A.locator('.overlay, .net-msg, body').first().innerText({ timeout: 1000 }).catch(() => '');
    if (/끊겼|연결 중/.test(t)) { saw = true; break; } }
  const health = async () => (await (await fetch(U + 'health')).json()).rooms;
  console.log('A noticed dead link', saw);
    await A.waitForTimeout(7000);
  console.log('sockets', await A.evaluate(() => window.__all.length), 'after', await picks(), '| A still in room', await A.locator('.room-head .code').count(), 'rooms', await health());
  console.log('errors', errs); await b.close();
})();

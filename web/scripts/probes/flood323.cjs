const WebSocket = require('ws');
const ws = new WebSocket('ws://localhost:8787/ws'); let replies = 0;
ws.on('open', () => ws.send(JSON.stringify({ t: 'join', room: '', name: 'f' })));
ws.on('message', (d) => { const m = JSON.parse(d); if (m.t === 'reply') replies++; if (m.t === 'welcome') {
  for (let i = 0; i < 500; i++) ws.send(JSON.stringify({ t: 'op', seq: i + 1, op: { type: 'nope' } }));
  setTimeout(() => { console.log('replies after flood', replies); ws.send(JSON.stringify({ t: 'op', seq: 999, op: { type: 'nope' } }));
    setTimeout(() => { console.log('replies after 1.2s', replies);
      const big = new WebSocket('ws://localhost:8787/ws'); big.on('open', () => big.send('x'.repeat(200 * 1024)));
      big.on('close', (c) => { console.log('big closed', c); ws.close(); setTimeout(() => process.exit(0), 300); }); }, 300); }, 1200); } });

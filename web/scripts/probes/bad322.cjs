const WebSocket = require('ws');
const ws = new WebSocket('ws://localhost:8787/ws');
ws.on('open', () => { for (const j of ['null', '5', '{"t":"join","room":7,"name":{}}']) ws.send(j); });
let replies = 0;
ws.on('message', (d) => { const m = JSON.parse(d); if (m.t === 'reply') replies++; if (m.t === 'welcome') {
  for (const bad of ['null', '[]', { t: 'op', seq: 1, op: null }, { t: 'op', seq: 2 }, { t: 'op', seq: 3, op: { type: 'nope' } }, { t: 'op', seq: 'x', op: { type: 'ready' } }, { t: 'station', role: 'zzz', state: 5 }, { t: 'station', role: 'board', state: { junk: 1 } }, { t: 'time' }, { t: 'op', seq: 4, op: { type: 'ready', on: true } }])
    ws.send(typeof bad === 'string' ? bad : JSON.stringify(bad));
  setTimeout(() => { console.log('welcome ok, replies', replies); ws.close(); process.exit(0); }, 4000); } });

import { createServer, type IncomingMessage } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, type WebSocket } from 'ws';
import { Room } from './room';
import type { ClientMsg } from '../src/net/protocol';

/**
 * 버거 타운 온라인 서버. 정적 파일(dist)과 WebSocket(/ws)을 한 주소로 제공합니다.
 * 어느 호스팅에 올려도 되도록 PORT 환경 변수만 씁니다.
 *   npm run build && npm run server   →   http://localhost:8787
 */
const PORT = Number(process.env.PORT ?? 8787);
const DIST = fileURLToPath(new URL('../dist/', import.meta.url));
const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json' };

const rooms = new Map<string, Room>();
/** 방마다 100ms 틱이 돌아요. 작은 서버 한 대가 버틸 만큼만 열어 둡니다(환경 변수로 조정). */
const MAX_ROOMS = Number(process.env.MAX_ROOMS ?? 60);

function newCode(): string {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  for (;;) {
    const code = Array.from({ length: 4 }, () => A[Math.floor(Math.random() * A.length)]).join('');
    if (!rooms.has(code)) return code;
  }
}

const http = createServer(async (req, res) => {
  let url: URL;
  try {
    url = new URL(req.url ?? '/', 'http://x');
  } catch {
    res.writeHead(400).end();
    return;
  }
  if (url.pathname === '/health') {
    res.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*' });
    res.end(JSON.stringify({ ok: true, burger: true, rooms: rooms.size }));
    return;
  }
  // 깨진 %인코딩(예: /%E0%A4%A)은 decodeURIComponent가 던져요. 그대로 두면 서버 전체가 꺼집니다.
  let path: string;
  try {
    path = decodeURIComponent(url.pathname);
  } catch {
    res.writeHead(400).end();
    return;
  }
  const rel = normalize(path).replace(/^([/\\])+/, '') || 'index.html';
  if (rel.includes('..')) {
    res.writeHead(400).end();
    return;
  }
  let file = join(DIST, rel);
  try {
    if ((await stat(file)).isDirectory()) file = join(file, 'index.html');
    // assets/는 파일 이름에 해시가 붙어 바뀌면 이름도 바뀌어요 → 1년 캐시. index.html은 항상 새로 받아 새 버전을 바로 씁니다.
    const cache = rel.startsWith('assets/') ? 'public, max-age=31536000, immutable' : 'no-cache';
    // 파일을 다 읽은 뒤에 머리를 씁니다(읽다 실패하면 404를 쓸 수 있게 — 먼저 200을 쓰면 서버가 꺼졌어요).
    const body = await readFile(file);
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'cache-control': cache, 'x-content-type-options': 'nosniff' });
    res.end(body);
  } catch {
    if (!res.headersSent) res.writeHead(404).end('not found');
    else res.end();
  }
});

// 작업대 상태는 1KB 안팎, 공유 상태 요청도 작아요 → 64KB 넘는 메시지는 받지 않습니다(기본값 100MB).
// 공유 상태(영업 중 평균 2.4KB)를 100ms마다 보내요. 압축하면 약 0.9KB(방당 초당 72KB → 26KB, 메시지당 0.04ms).
// 연결마다 압축 사전을 들고 있지 않게(no context takeover) 해서 메모리도 아껴요.
const wss = new WebSocketServer({
  server: http,
  path: '/ws',
  maxPayload: 64 * 1024,
  perMessageDeflate: { threshold: 512, zlibDeflateOptions: { level: 1 }, serverNoContextTakeover: true, clientNoContextTakeover: true },
});
/** 한 연결이 1초에 보낼 수 있는 메시지 수. 보통 플레이는 초당 몇 개라 넉넉하고, 넘치면 그 초의 나머지는 버려요. */
const MSG_PER_SEC = 60;
wss.on('error', (e) => console.warn('WebSocket 서버 오류:', e.message));

// 휴대폰이 잠기거나 와이파이가 바뀌면 소켓이 '열린 채 죽어' 자리가 AI에게 넘어가지 않아요.
// 15초마다 ping → 다음 차례까지 pong이 없으면 끊어서 room.leave가 불리게 합니다.
const alive = new WeakMap<WebSocket, boolean>();
setInterval(() => {
  for (const ws of wss.clients) {
    if (alive.get(ws) === false) {
      ws.terminate();
      continue;
    }
    alive.set(ws, false);
    try {
      ws.ping();
    } catch {
      /* 무시 */
    }
  }
}, 15 * 1000);

// 방 코드는 4글자라 마구 넣어 보면 남의 방에 들어갈 수 있어요 → 한 주소에서 1분에 10번 넘게 틀리면 잠시 막아요.
const misses = new Map<string, { n: number; at: number }>();
const MISS_MAX = 10;
function missed(ip: string): void {
  const now = Date.now();
  const m = misses.get(ip);
  if (!m || now - m.at > 60_000) misses.set(ip, { n: 1, at: now });
  else m.n++;
}
function blocked(ip: string): boolean {
  const m = misses.get(ip);
  return !!m && Date.now() - m.at <= 60_000 && m.n >= MISS_MAX;
}
setInterval(() => {
  const now = Date.now();
  for (const [ip, m] of misses) if (now - m.at > 60_000) misses.delete(ip);
}, 60_000);

wss.on('connection', (ws: WebSocket, req: IncomingMessage) => {
  // 호스팅의 프록시 뒤에서는 원래 주소가 머리에 실려 와요(Fly: fly-client-ip, Render 등: x-forwarded-for 첫 칸)
  const fwd = req.headers['fly-client-ip'] ?? String(req.headers['x-forwarded-for'] ?? '').split(',')[0];
  const ip = (Array.isArray(fwd) ? fwd[0] : fwd)?.trim() || req.socket.remoteAddress || '?';
  let room: Room | null = null;
  let id: string | null = null;
  // 너무 큰 메시지·깨진 프레임은 소켓 'error'로 와요. 듣는 곳이 없으면 프로세스가 통째로 죽어요.
  ws.on('error', () => ws.terminate());
  alive.set(ws, true);
  ws.on('pong', () => alive.set(ws, true));
  let winAt = 0;
  let winN = 0;
  ws.on('message', (data) => {
    const now = Date.now();
    if (now - winAt >= 1000) {
      winAt = now;
      winN = 0;
    }
    if (++winN > MSG_PER_SEC) return;
    const raw = data.toString();
    if (!room) {
      let msg: ClientMsg;
      try {
        msg = JSON.parse(raw) as ClientMsg;
      } catch {
        return;
      }
      if (!msg || typeof msg !== 'object' || msg.t !== 'join') return;
      const code = (typeof msg.room === 'string' ? msg.room : '').toUpperCase().trim();
      if (code && blocked(ip)) {
        ws.send(JSON.stringify({ t: 'error', message: '방 코드를 너무 많이 틀렸어요. 1분 뒤에 다시 해 주세요' }));
        return;
      }
      if (code && !rooms.has(code)) {
        missed(ip);
        ws.send(JSON.stringify({ t: 'error', message: `${code.slice(0, 8)} 방이 없어요` }));
        return;
      }
      if (!code && rooms.size >= MAX_ROOMS) {
        ws.send(JSON.stringify({ t: 'error', message: '지금은 방이 꽉 찼어요. 잠시 뒤에 다시 만들어 주세요' }));
        return;
      }
      const r = code ? rooms.get(code)! : new Room(newCode());
      if (!code) {
        rooms.set(r.code, r);
        r.start();
      }
      const pid = r.join(ws, (typeof msg.name === 'string' && msg.name ? msg.name : '손님').slice(0, 12), typeof msg.pid === 'string' ? msg.pid : undefined);
      if (pid) {
        room = r;
        id = pid;
      }
      return;
    }
    try {
      room.handle(id!, raw);
    } catch (e) {
      console.warn(`[${room.code}] 요청 처리 오류:`, (e as Error).message);
    }
  });
  ws.on('close', () => {
    if (room && id) room.leave(id, ws);
  });
});

// 아무도 없는 방은 10분 뒤 정리
setInterval(() => {
  for (const [code, r] of rooms) {
    // 로비에서 모두 나간 방은 2분, 영업 중이던 방은 돌아올 사람을 위해 10분 기다려요
    const wait = r.host.state.phase === 'lobby' ? 2 * 60 * 1000 : 10 * 60 * 1000;
    if (r.humans === 0 && Date.now() - r.lastActive > wait) {
      r.stop();
      rooms.delete(code);
    }
  }
}, 60 * 1000);

http.listen(PORT, () => console.log(`버거 타운 서버: http://localhost:${PORT}`));

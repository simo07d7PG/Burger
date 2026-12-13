import { spawn, type ChildProcess } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';

/** 실제 서버를 띄워, 이상한 주소·메시지 하나로 서버가 꺼지지 않는지 확인합니다(라운드 322·323·328에서 찾은 문제들). */
const PORT = 18000 + Math.floor(Math.random() * 1000);
const base = `http://127.0.0.1:${PORT}`;
let proc: ChildProcess;

async function alive(): Promise<boolean> {
  try {
    return (await fetch(`${base}/health`)).ok;
  } catch {
    return false;
  }
}

beforeAll(async () => {
  proc = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], { env: { ...process.env, PORT: String(PORT) }, stdio: 'ignore' });
  for (let i = 0; i < 100 && !(await alive()); i++) await new Promise((r) => setTimeout(r, 100));
}, 20000);

afterAll(() => {
  proc?.kill();
});

describe('서버가 이상한 요청에 꺼지지 않는다', () => {
  it('깨진 주소·폴더 주소', async () => {
    expect(await alive()).toBe(true);
    expect((await fetch(`${base}/%E0%A4%A`)).status).toBe(400);
    expect((await fetch(`${base}/%`)).status).toBe(400);
    expect((await fetch(`${base}/assets/`)).status).toBe(404);
    expect((await fetch(`${base}/nope.js`)).status).toBe(404);
    expect(await alive()).toBe(true);
  });

  it('깨진 메시지·너무 큰 메시지', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
    await new Promise((r) => ws.once('open', r));
    const welcome = new Promise((r) => ws.on('message', (d) => JSON.parse(String(d)).t === 'welcome' && r(true)));
    for (const raw of ['null', '5', '{"t":"join","room":7,"name":{}}']) ws.send(raw);
    expect(await welcome).toBe(true);
    for (const raw of ['null', '[]', '{"t":"op","seq":1,"op":null}', '{"t":"op","seq":2}', '{"t":"station","role":"x","state":1}', '{"t":"time"}']) ws.send(raw);
    const big = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
    big.on('error', () => {});
    await new Promise((r) => big.once('open', r));
    big.send('x'.repeat(200 * 1024));
    await new Promise((r) => big.once('close', r));
    ws.close();
    await new Promise((r) => setTimeout(r, 200));
    expect(await alive()).toBe(true);
  });
});

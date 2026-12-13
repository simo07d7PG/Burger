# 점검 스크립트 (Playwright · ws)

게임을 브라우저로 직접 움직여 보는 점검들이에요. `web/`에서 실행하고, 스크린샷은 `/tmp/shots/`에 남아요(`mkdir -p /tmp/shots`).

| 스크립트 | 하는 일 |
|---|---|
| `startsrv.sh` / `stopsrv.sh` | 8787 서버 켜기·끄기(끄기는 PORT=8787 프로세스만). 따로따로 실행하세요 — `pkill -f "tsx server/index.ts"`는 그 글자가 든 셸까지 죽여요 |
| `pub.sh` | 아티팩트용 빌드(dist) |
| `flow57.cjs` | 전 화면 회귀 점검(끝에 `errors []`가 나와야 통과) |
| `follow75.cjs <board\|fry\|counter> 2` | AI 동료와 그 자리를 하루 플레이(약 460초) → 정산표 |
| `follow118.cjs` | 혼자 모드 2일 차(`JUMP=1`) |
| `online.cjs` | 브라우저 3개로 온라인 방 만들기·참가·만석 |
| `follow324on.cjs <자리> 1` | 온라인에서 그 자리를 플레이(서버 로그에 '막은 요청'이 없어야 함) |
| `dead320.cjs` | 죽은 연결 흉내 → 재접속 후 같은 자리 |
| `restart331.cjs` | 서버 재시작 → 안내 문구 |
| `bad322.cjs` / `flood323.cjs` | 깨진 메시지·폭주·너무 큰 메시지에도 서버가 살아 있는지 |
| `vis316.cjs` / `rot336.cjs` | 탭 숨김·세로 회전 때 잡은 물건 놓기·일시정지 |

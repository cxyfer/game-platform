// 端到端測試用的假外接遊戲伺服器（ADR-0002 方式二）：收開局通知、提供玩家頁面、依測試的指示送出簽章報告。
// 只用 Node 內建模組，不 import 平台程式碼：它扮演的是一個與平台無關的獨立伺服器。
import { createHmac, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';

const PORT = Number(process.env.E2E_EXT_PORT ?? 3211);
const PLATFORM = process.env.E2E_PLATFORM_URL ?? 'http://localhost:3210';
const SECRET = process.env.EXT_SECRET_ARENA ?? '';

const hmacHex = (data) => createHmac('sha256', SECRET).update(data).digest('hex');
const signature = (ts, body) => `sha256=${hmacHex(`${ts}.${body}`)}`;
const safeEqual = (a, b) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** 收到的開局通知，依開局先後 */
const matches = [];

async function read(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  return Buffer.concat(chunks).toString('utf8');
}

/** 驗證平台簽發的入場憑證（`base64url(JSON).base64url(HMAC)`），回傳內容或 null */
function verifyEntry(token) {
  const [payload, mac, ...rest] = String(token).split('.');
  if (!payload || !mac || rest.length) return null;
  const expected = createHmac('sha256', SECRET).update(payload).digest('base64url');
  if (!safeEqual(mac, expected)) return null;
  const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  return claims.exp >= Date.now() ? claims : null;
}

// 玩家頁面：只接受平台來源的 postMessage，驗證憑證後把結果寫進畫面，測試靠畫面文字判斷
const PLAY_PAGE = `<!doctype html><meta charset="utf-8"><title>arena</title>
<p id="status">waiting</p>
<script>
const platform = ${JSON.stringify(new URL(PLATFORM).origin)};
window.addEventListener('message', async (e) => {
  if (e.origin !== platform || !e.data || e.data.type !== 'platform.entry') return;
  const res = await fetch('/verify', { method: 'POST', body: e.data.token });
  const claims = await res.json();
  document.getElementById('status').textContent = claims ? 'entry ok seat=' + claims.seat + ' match=' + claims.matchId : 'entry invalid';
});
</script>`;

createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const send = (status, body, type = 'application/json') => {
    res.writeHead(status, { 'content-type': type });
    res.end(body);
  };
  try {
    if (req.method === 'POST' && url.pathname === '/platform/start') {
      const body = await read(req);
      const ts = req.headers['x-platform-timestamp'];
      if (!safeEqual(String(req.headers['x-platform-signature'] ?? ''), signature(ts, body))) return send(401, '{"error":"bad-signature"}');
      matches.push({ start: JSON.parse(body), finished: false });
      return send(204, '');
    }
    if (req.method === 'GET' && url.pathname === '/play') return send(200, PLAY_PAGE, 'text/html; charset=utf-8');
    if (req.method === 'POST' && url.pathname === '/verify') return send(200, JSON.stringify(verifyEntry(await read(req))));
    if (req.method === 'GET' && url.pathname === '/matches') return send(200, JSON.stringify(matches.map((m) => ({ matchId: m.start.matchId, finished: m.finished }))));
    // 依開局通知的座位名單，替最新一場還沒結束的對局送出報告：座位 0 勝
    if (req.method === 'POST' && url.pathname === '/finish') {
      const m = [...matches].reverse().find((x) => !x.finished);
      if (!m) return send(404, '{"error":"no-match"}');
      const { start } = m;
      const now = Date.now();
      const report = {
        format: 1,
        matchId: start.matchId,
        gameId: start.gameId,
        rulesVersion: start.rulesVersion,
        rulesetId: start.rulesetId,
        options: start.options,
        startedAt: start.startedAt,
        endedAt: now,
        endReason: 'completed',
        ranked: false,
        ladder: null,
        category: start.category,
        seats: start.seats.map((s, i) => ({ seat: s.seat, participant: { kind: 'user', userId: s.userId }, result: i === 0 ? 'win' : 'loss', team: `p${i}`, stats: { kills: i === 0 ? 3 : 1 } })),
      };
      const body = JSON.stringify(report);
      const r = await fetch(`${PLATFORM}/api/external/reports`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-platform-server': 'arena', 'x-platform-timestamp': String(now), 'x-platform-signature': signature(now, body) },
        body,
      });
      m.finished = r.ok;
      return send(r.status, await r.text());
    }
    return send(404, '{"error":"not-found"}');
  } catch (e) {
    return send(500, JSON.stringify({ error: String(e) }));
  }
}).listen(PORT, () => console.log(`fake external game listening on ${PORT}`));

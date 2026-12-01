// e2e 用的假 SMTP 收信箱：收下平台寄出的信，再以 HTTP 讓測試取回最新一封（讓測試能走完整的註冊與驗證流程）。
// SMTP 在 E2E_SMTP_PORT；HTTP 在 E2E_MAIL_HTTP_PORT：GET /health、GET /last?to=<email> 回該收件人最新信件的純文字內文（沒有則 404）。
import { createServer as createHttp } from 'node:http';
import { createServer as createSmtp } from 'node:net';

const SMTP_PORT = Number(process.env.E2E_SMTP_PORT ?? 3212);
const HTTP_PORT = Number(process.env.E2E_MAIL_HTTP_PORT ?? 3213);
/** 收件人（小寫）→ 該收件人最新一封信的內文 */
const last = new Map();

/** 解開 quoted-printable（只有標頭宣告時才解，避免弄壞網址裡的 `=`） */
function decodeQp(s) {
  return s.replace(/=\r?\n/g, '').replace(/=([0-9A-F]{2})/gi, (_, h) => String.fromCharCode(Number.parseInt(h, 16)));
}

function parseMail(raw) {
  const i = raw.indexOf('\r\n\r\n');
  const head = i < 0 ? raw : raw.slice(0, i);
  let body = i < 0 ? '' : raw.slice(i + 4);
  if (/content-transfer-encoding:\s*quoted-printable/i.test(head)) body = decodeQp(body);
  return body;
}

createSmtp((sock) => {
  let buf = '';
  let to = [];
  let inData = false;
  const reply = (s) => sock.write(`${s}\r\n`);
  reply('220 sink ESMTP');
  sock.on('data', (chunk) => {
    buf += chunk.toString('latin1');
    for (;;) {
      if (inData) {
        const end = buf.indexOf('\r\n.\r\n');
        if (end < 0) return;
        const body = parseMail(buf.slice(0, end).replace(/^\.\./gm, '.'));
        buf = buf.slice(end + 5);
        for (const addr of to) last.set(addr, body);
        to = [];
        inData = false;
        reply('250 queued');
        continue;
      }
      const nl = buf.indexOf('\r\n');
      if (nl < 0) return;
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 2);
      const cmd = line.slice(0, 4).toUpperCase();
      if (cmd === 'EHLO') reply('250 sink');
      else if (cmd === 'HELO') reply('250 sink');
      else if (cmd === 'MAIL') reply('250 ok');
      else if (cmd === 'RCPT') {
        const m = /<([^>]+)>/.exec(line);
        if (m) to.push(m[1].toLowerCase());
        reply('250 ok');
      } else if (cmd === 'DATA') {
        inData = true;
        reply('354 go');
      } else if (cmd === 'QUIT') {
        reply('221 bye');
        sock.end();
      } else reply('250 ok');
    }
  });
  sock.on('error', () => {});
}).listen(SMTP_PORT);

createHttp((req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  if (url.pathname === '/health') return void res.end('ok');
  if (url.pathname === '/last') {
    const body = last.get((url.searchParams.get('to') ?? '').toLowerCase());
    if (body === undefined) return void res.writeHead(404).end();
    return void res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' }).end(body);
  }
  res.writeHead(404).end();
}).listen(HTTP_PORT);

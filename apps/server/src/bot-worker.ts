// bot worker：只做一件事——收到 (view, legal, budgetMs, rngSeed) 回傳指令（P-BOT-01、P-BOT-02）
import { parentPort, workerData } from 'node:worker_threads';
import { runBot, type BotRequest, type Logger } from '@platform/core';
import { buildRegistry, loadGames, type GameSource } from './games';

// 主執行緒已經記錄過載入結果；worker 只回報錯誤，避免每個 worker 重複寫同樣的 log
const quiet: Logger = {
  info() {},
  warn() {},
  error: (msg, data) => console.error(JSON.stringify({ level: 'error', msg: `bot worker: ${msg}`, ...data })),
};

// 和主執行緒載入同一份遊戲清單（ADR-0005）
const ready = loadGames(workerData as GameSource, quiet).then(buildRegistry);

parentPort!.on('message', (msg: { id: number; req: BotRequest }) => {
  ready
    .then((registry) => {
      const cmd = runBot(registry, msg.req);
      parentPort!.postMessage({ id: msg.id, ok: true, cmd });
    })
    .catch((e) => parentPort!.postMessage({ id: msg.id, ok: false, error: String((e as Error)?.stack ?? e) }));
});

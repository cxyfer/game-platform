import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { CONTRACTS_DIR, renderContracts } from './lib';

const committed = (name: string) => readFileSync(`${CONTRACTS_DIR}/${name}`, 'utf8');

describe('契約檔（REPORT-10a）', () => {
  it('[REPORT-10a] 由契約定義重新產生的結果與已提交的檔案逐字相同', () => {
    const files = renderContracts();
    expect(Object.keys(files)).toEqual(['match-report.schema.json']);
    for (const [name, text] of Object.entries(files)) expect(committed(name), `${name} 與 zod 定義不一致：執行 pnpm contracts 重新產生`).toBe(text);
  });

  it('[REPORT-10a] 用契約檔驗證：合法的報告通過，缺少座位清單的報告不通過', () => {
    const schema = z.fromJSONSchema(JSON.parse(committed('match-report.schema.json')));
    const valid = {
      format: 1,
      matchId: 'm1',
      gameId: 'sample',
      rulesVersion: '1',
      rulesetId: 'sample/solo@1',
      options: {},
      startedAt: 1,
      endedAt: 2,
      endReason: 'completed',
      ranked: false,
      ladder: null,
      category: 'other',
      seats: [{ seat: 0, participant: { kind: 'user', userId: 'u1' }, result: 'win', team: 'p0', stats: { score: 1 } }],
    };
    expect(schema.safeParse(valid).success).toBe(true);
    const { seats: _seats, ...noSeats } = valid;
    expect(schema.safeParse(noSeats).success).toBe(false);
    expect(schema.safeParse({ ...valid, format: 2 }).success).toBe(false);
  });
});

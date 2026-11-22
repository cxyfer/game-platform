// 契約檔的產生邏輯（CLAUDE.md「契約」）：zod schema 是單一來源，JSON Schema 由這裡產生、不手改。
// 純函式，不寫檔；寫檔與檢查在 generate.ts。
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { MATCH_REPORT_FORMAT, matchReport } from '../../packages/protocol/src/report';

export const CONTRACTS_DIR = fileURLToPath(new URL('../../contracts', import.meta.url));

/** 檔名 → 檔案內容。新增契約時在這裡加一筆 */
export function renderContracts(): Record<string, string> {
  const reportSchema = z.toJSONSchema(matchReport, { target: 'draft-2020-12', io: 'input' });
  return {
    'match-report.schema.json': stringify({
      ...reportSchema,
      title: 'MatchReport',
      description: `Match settlement report, format ${MATCH_REPORT_FORMAT}. Generated from packages/protocol/src/report.ts; do not edit by hand. Cross-field rules (seat numbering, void reports, ranked/ladder) are documented in the source and enforced by the platform.`,
    }),
  };
}

const stringify = (json: unknown) => `${JSON.stringify(json, null, 2)}\n`;

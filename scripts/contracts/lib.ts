// 契約檔的產生邏輯（CLAUDE.md「契約」）：zod schema 是單一來源，JSON Schema 由這裡產生、不手改。
// 純函式，不寫檔；寫檔與檢查在 generate.ts。
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { EXTERNAL_HEADERS, EXTERNAL_PROTOCOL_VERSION, externalEntryClaims, externalError, externalGameDescriptor, externalReportResponse, externalStartRequest } from '../../packages/protocol/src/external';
import { MATCH_REPORT_FORMAT, matchReport } from '../../packages/protocol/src/report';

export const CONTRACTS_DIR = fileURLToPath(new URL('../../contracts', import.meta.url));

/** 檔名 → 檔案內容。新增契約時在這裡加一筆 */
export function renderContracts(): Record<string, string> {
  const reportSchema = z.toJSONSchema(matchReport, { target: 'draft-2020-12', io: 'input' });
  const schema = (s: z.ZodType) => z.toJSONSchema(s, { target: 'draft-2020-12', io: 'input' });
  const header = (name: string, description: string) => ({ name, in: 'header', required: true, description, schema: { type: 'string' } });
  const signatureHeaders = [
    header(EXTERNAL_HEADERS.server, 'Registered id of the calling game server.'),
    header(EXTERNAL_HEADERS.timestamp, 'Request time in milliseconds; rejected when more than 5 minutes from the platform clock.'),
    header(EXTERNAL_HEADERS.signature, 'sha256=<hex>: HMAC-SHA256 of `<timestamp>.<raw body bytes>` with the server shared secret.'),
  ];
  const errorResponse = (description: string) => ({ description, content: { 'application/json': { schema: { $ref: '#/components/schemas/ExternalError' } } } });
  const externalApi = {
    openapi: '3.1.0',
    info: {
      title: 'External game server protocol',
      version: String(EXTERNAL_PROTOCOL_VERSION),
      description: 'Generated from packages/protocol/src/external.ts; do not edit by hand. Players enter the game through an entry token (see ExternalEntryClaims: base64url(JSON) + "." + HMAC-SHA256 with the same shared secret). External matches are never ranked.',
    },
    paths: {
      '/api/external/reports': {
        post: {
          operationId: 'submitReport',
          summary: 'Submit the settlement report of a finished match (game server -> platform).',
          parameters: signatureHeaders,
          requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/MatchReport' } } } },
          responses: {
            '200': { description: 'Settled (or an identical report was already settled).', content: { 'application/json': { schema: { $ref: '#/components/schemas/ExternalReportResponse' } } } },
            '400': errorResponse('bad-request, unsupported-format, bad-report, undeclared-stat, report-mismatch, ranked-not-allowed'),
            '401': errorResponse('unknown-server, bad-signature, stale-timestamp'),
            '403': errorResponse('wrong-server'),
            '404': errorResponse('match-not-found'),
            '409': errorResponse('match-closed, report-conflict'),
            '413': errorResponse('bad-request (the body is larger than 1 MiB)'),
          },
        },
      },
    },
    webhooks: {
      matchStart: {
        post: {
          operationId: 'matchStart',
          summary: 'A match starts (platform -> game server, to the registered startUrl). Respond 2xx to accept; anything else cancels the match.',
          parameters: signatureHeaders,
          requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/ExternalStartRequest' } } } },
          responses: { '2XX': { description: 'Accepted.' } },
        },
      },
    },
    components: {
      schemas: {
        MatchReport: reportSchema,
        ExternalStartRequest: schema(externalStartRequest),
        ExternalEntryClaims: schema(externalEntryClaims),
        ExternalReportResponse: schema(externalReportResponse),
        ExternalError: schema(externalError),
      },
    },
  };
  return {
    'match-report.schema.json': stringify({
      ...reportSchema,
      title: 'MatchReport',
      description: `Match settlement report, format ${MATCH_REPORT_FORMAT}. Generated from packages/protocol/src/report.ts; do not edit by hand. Cross-field rules (seat numbering, void reports, ranked/ladder) are documented in the source and enforced by the platform.`,
    }),
    'external-game-descriptor.schema.json': stringify({
      ...schema(externalGameDescriptor),
      title: 'ExternalGameDescriptor',
      description: `Descriptor of an external game server, protocol ${EXTERNAL_PROTOCOL_VERSION}. Generated from packages/protocol/src/external.ts; do not edit by hand. The shared secret is never part of the descriptor: it only names the environment variable that holds it.`,
    }),
    'external-game.openapi.json': stringify(externalApi),
  };
}

const stringify = (json: unknown) => `${JSON.stringify(json, null, 2)}\n`;

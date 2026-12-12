import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runCollectorAgent } from './baseAgent.js';
import {
  createDataHubCollectors,
  createDriverForPack,
  loadQueryPackFile,
  validateQueryPack,
} from './collectors/datahub.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

function resolveExistingPath(rawPath: string): string {
  const fromCwd = path.resolve(rawPath);
  if (fs.existsSync(fromCwd)) return fromCwd;
  const fromRoot = path.resolve(REPO_ROOT, rawPath);
  if (fs.existsSync(fromRoot)) return fromRoot;
  return fromCwd;
}

function resolvePackPath(argv: string[]): string {
  const idx = argv.indexOf('--pack');
  if (idx !== -1 && argv[idx + 1]) {
    return resolveExistingPath(argv[idx + 1]);
  }
  const envPath = process.env.AGENT_DATAHUB_QUERY_PACK?.trim();
  if (envPath) {
    return resolveExistingPath(envPath);
  }
  throw new Error(
    '쿼리 팩 경로가 필요합니다. AGENT_DATAHUB_QUERY_PACK 환경변수 또는 --pack <path> 인자를 지정하세요. (예: queries/snowflake.example.yaml)',
  );
}

/**
 * DataHub 수집기 에이전트 (Snowflake · Splunk · 범용 HTTP JSON)
 * - 회사마다 다른 데이터 레이크 스키마를 선언형 YAML 쿼리 팩으로 매핑하여 수집한다.
 * - Read-Only 쿼리 검증, 1행 집계 강제(원문/PII 차단), observed_at 신선도 검증 내장.
 * - `--validate` 옵션으로 외부 연결 없이 YAML/변수/Read-Only 정책을 사전 검증할 수 있다.
 */
export async function startDataHubAgent(options?: {
  packPath?: string;
  once?: boolean;
  validateOnly?: boolean;
  address?: string;
  enrollmentToken?: string;
}) {
  const packPath = options?.packPath ? path.resolve(options.packPath) : resolvePackPath(process.argv);
  const pack = loadQueryPackFile(packPath);
  const summary = validateQueryPack(pack);

  const validateOnly = options?.validateOnly ?? process.argv.includes('--validate');
  if (validateOnly) {
    console.log(
      `[DataHub QueryPack 검증 성공] pack=${summary.packName} driver=${summary.driver} queries=${summary.queryCount} (${summary.factKeys.join(', ')})`,
    );
    return { validated: true as const, summary };
  }

  const driver = createDriverForPack(pack);
  const collectors = createDataHubCollectors(pack, driver);
  const hostId = process.env.AGENT_DATAHUB_HOST_ID?.trim() || `datahub-${pack.driver}-${pack.packName}`;

  return runCollectorAgent(
    {
      hostIdentifier: hostId,
      displayName: `DataHub Collector (${pack.driver}: ${pack.packName})`,
      agentType: 'AGENT_TYPE_DB_INSPECTOR',
      networkZone: 'NETWORK_ZONE_MANAGEMENT',
      capabilities: Array.from(new Set(summary.factKeys)),
      labels: {
        driver: pack.driver,
        pack: pack.packName,
        host: os.hostname(),
        mode: 'datahub-yaml',
      },
      collectors,
    },
    {
      once: options?.once,
      address: options?.address,
      enrollmentToken: options?.enrollmentToken,
    },
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  startDataHubAgent().catch((err) => {
    console.error('[DataHub Agent] 실행 실패:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
}

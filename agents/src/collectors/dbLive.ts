import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { CollectorSkip, clampInt, type AgentObservationInput, type Collector } from '../collect.js';

const execFileAsync = promisify(execFile);

export type PgQueryRunner = (dsn: string, sql: string) => Promise<string>;

const SAFE_IDENT = /^[a-zA-Z_][a-zA-Z0-9_.]*$/;

async function defaultPsqlRunner(dsn: string, sql: string): Promise<string> {
  const { stdout } = await execFileAsync(
    'psql',
    ['-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1', dsn, '-c', sql],
    { timeout: 10_000, maxBuffer: 64 * 1024 },
  );
  return stdout.trim();
}

export function mapPgTlsVersion(ssl: string, minProto: string): 'NONE' | 'TLS_1_0' | 'TLS_1_2' | 'TLS_1_3' | null {
  if (ssl.toLowerCase() !== 'on') return 'NONE';
  const norm = minProto.trim().toUpperCase().replace(/^TLSV/, 'TLS');
  if (norm.includes('1.3')) return 'TLS_1_3';
  if (norm.includes('1.2')) return 'TLS_1_2';
  if (norm.includes('1.0') || norm.includes('1.1')) return 'TLS_1_0';
  return null;
}

/**
 * PostgreSQL 읽기 전용 메타데이터 수집기 (개인정보 레코드 원문 일체 미조회)
 * - AGENT_PG_DSN: 접속 문자열 (예: postgresql://readonly@db.internal:5432/app?sslmode=require)
 * - AGENT_PG_AUDIT_TABLE (선택): 접속기록 테이블명 (예: audit.access_logs)
 * - AGENT_PG_AUDIT_TIME_COL (선택, 기본 created_at): 시각 컬럼명
 */
export function createPostgresCollector(opts?: {
  dsn?: string;
  auditTable?: string;
  auditTimeCol?: string;
  runQuery?: PgQueryRunner;
}): Collector {
  return {
    name: 'db_postgres_live',
    run: async (): Promise<AgentObservationInput[]> => {
      const dsn = (opts?.dsn ?? process.env.AGENT_PG_DSN ?? '').trim();
      if (!dsn) throw new CollectorSkip('PG_NOT_CONFIGURED', 'AGENT_PG_DSN 미설정');

      const runQuery = opts?.runQuery ?? defaultPsqlRunner;
      const safeTarget = (() => {
        try {
          const u = new URL(dsn);
          return `postgresql://${u.host}${u.pathname}`;
        } catch {
          return 'postgresql://configured-dsn';
        }
      })();

      const out: AgentObservationInput[] = [];

      // 1. 전송구간 TLS 설정 메타데이터 조회
      const tlsRaw = await runQuery(
        dsn,
        "SELECT current_setting('ssl') || '|' || current_setting('ssl_min_protocol_version');",
      );
      const [ssl = '', minProto = ''] = tlsRaw.split('|');
      const tlsEnum = mapPgTlsVersion(ssl, minProto);
      if (tlsEnum) {
        out.push({
          factKey: 'tech.tls_min_version',
          collectorName: 'db_postgres_live',
          targetResource: `${safeTarget}#ssl`,
          value: tlsEnum,
          valueKind: 'enum',
          rawSnapshotForHash: { ssl, minProto, mapped: tlsEnum },
        });
      }

      // 2. 선택: 접속기록 테이블 보관 일수(최소 시각 기준 집계치만 조회 — 개별 행 미조회)
      const auditTable = (opts?.auditTable ?? process.env.AGENT_PG_AUDIT_TABLE ?? '').trim();
      const auditTimeCol = (opts?.auditTimeCol ?? process.env.AGENT_PG_AUDIT_TIME_COL ?? 'created_at').trim();
      if (auditTable) {
        if (!SAFE_IDENT.test(auditTable) || !SAFE_IDENT.test(auditTimeCol)) {
          throw new CollectorSkip('PG_INVALID_IDENTIFIER', '안전하지 않은 테이블/컬럼 식별자');
        }
        const daysRaw = await runQuery(
          dsn,
          `SELECT COALESCE(FLOOR(EXTRACT(EPOCH FROM (NOW() - MIN(${auditTimeCol}))) / 86400), -1) FROM ${auditTable};`,
        );
        const days = Number(daysRaw);
        if (Number.isFinite(days) && days >= 0) {
          out.push({
            factKey: 'tech.access_log_retention_days',
            collectorName: 'db_postgres_live',
            targetResource: `${safeTarget}/${auditTable}`,
            value: clampInt(days, 0, 3650),
            valueKind: 'int',
            rawSnapshotForHash: { auditTable, observedSpanDays: clampInt(days, 0, 3650) },
          });
        }
      }

      if (out.length === 0) {
        throw new CollectorSkip('PG_NO_DETERMINABLE_FACTS', '판정 가능한 PostgreSQL 메타데이터가 없습니다');
      }
      return out;
    },
  };
}

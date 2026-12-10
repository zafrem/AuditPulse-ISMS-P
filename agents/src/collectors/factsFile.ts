import fs from 'node:fs';
import { CollectorSkip, clampInt, type AgentObservationInput, type Collector } from '../collect.js';

/**
 * DB·IdP 실수집: 제품(PostgreSQL/Oracle/Okta/Keycloak 등)별 커넥터를 내장하는 대신,
 * 운영자의 점검 도구가 만든 "설정 메타데이터 JSON"을 읽는다. 에이전트는 허용된 팩트 키·타입만 통과시키며,
 * 관측 시각(observedAt)이 오래된 파일은 값을 보고하지 않는다(서버에서 UNKNOWN 처리).
 *
 * 파일 형식: { "observedAt": "2026-01-01T00:00:00Z", "target": "postgres://pii-db-01", "facts": { "<factKey>": <값> } }
 * 개인정보 원문·비밀값은 넣지 않는다 (설정 상태·수치만).
 */
type Kind = 'bool' | 'int' | 'list';
interface FactSpec {
  kind: Kind;
  min?: number;
  max?: number;
  allowed?: string[];
}

export interface FactsCollectorSpec {
  name: string;
  envVar: string;
  facts: Record<string, FactSpec>;
}

export const DBIDP_COLLECTOR_SPECS: FactsCollectorSpec[] = [
  {
    name: 'db_audit_log',
    envVar: 'AGENT_DB_AUDIT_FACTS_PATH',
    facts: {
      'tech.access_log_retention_days': { kind: 'int', min: 0, max: 36500 },
      'tech.access_log_monthly_audit_enabled': { kind: 'bool' },
    },
  },
  {
    name: 'db_encryption_meta',
    envVar: 'AGENT_DB_ENCRYPTION_FACTS_PATH',
    facts: { 'tech.encrypted_fields': { kind: 'list', allowed: ['PASSWORD_HASH', 'UNIQUE_ID', 'BANK_ACCOUNT', 'BIOMETRIC'] } },
  },
  {
    name: 'db_retention_batch',
    envVar: 'AGENT_DB_RETENTION_FACTS_PATH',
    facts: { 'privacy.auto_destruction_enabled': { kind: 'bool' } },
  },
  {
    name: 'idp_access_review',
    envVar: 'AGENT_IDP_REVIEW_FACTS_PATH',
    facts: {
      'tech.access_rights_review_interval_days': { kind: 'int', min: 1, max: 1095 },
      'tech.terminated_account_revoked_within_hours': { kind: 'int', min: 0, max: 8760 },
    },
  },
];

function maxAgeMs(): number {
  const h = Number(process.env.AGENT_FACTS_MAX_AGE_HOURS ?? 48);
  return (Number.isFinite(h) && h > 0 ? h : 48) * 3600 * 1000;
}

export function collectFromFactsFile(spec: FactsCollectorSpec, now = new Date()): AgentObservationInput[] {
  const file = process.env[spec.envVar];
  if (!file) throw new CollectorSkip('FACTS_FILE_NOT_CONFIGURED');

  let doc: { observedAt?: unknown; target?: unknown; facts?: unknown };
  try {
    doc = JSON.parse(fs.readFileSync(file, 'utf-8'));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') throw new CollectorSkip('FACTS_FILE_MISSING');
    throw new CollectorSkip('FACTS_FILE_UNREADABLE');
  }

  const observed = typeof doc.observedAt === 'string' ? Date.parse(doc.observedAt) : NaN;
  if (Number.isNaN(observed)) throw new CollectorSkip('FACTS_FILE_NO_OBSERVED_AT');
  const age = now.getTime() - observed;
  if (age > maxAgeMs()) throw new CollectorSkip('FACTS_FILE_STALE');
  if (age < -5 * 60 * 1000) throw new CollectorSkip('FACTS_FILE_FUTURE_TIMESTAMP');
  if (!doc.facts || typeof doc.facts !== 'object') throw new CollectorSkip('FACTS_FILE_INVALID');

  const target = typeof doc.target === 'string' && doc.target.length <= 200 ? doc.target : `facts-file://${spec.name}`;
  const out: AgentObservationInput[] = [];
  for (const [key, raw] of Object.entries(doc.facts as Record<string, unknown>)) {
    const fs_ = spec.facts[key];
    if (!fs_) continue; // 허용 목록 밖의 키는 무시
    let value: AgentObservationInput['value'];
    if (fs_.kind === 'bool') {
      if (typeof raw !== 'boolean') throw new CollectorSkip('FACT_TYPE_INVALID');
      value = raw;
    } else if (fs_.kind === 'int') {
      if (typeof raw !== 'number' || !Number.isFinite(raw)) throw new CollectorSkip('FACT_TYPE_INVALID');
      value = clampInt(raw, fs_.min ?? 0, fs_.max ?? 1_000_000);
    } else {
      if (!Array.isArray(raw) || raw.some((x) => typeof x !== 'string')) throw new CollectorSkip('FACT_TYPE_INVALID');
      const list = (raw as string[]).filter((x) => !fs_.allowed || fs_.allowed.includes(x));
      value = Array.from(new Set(list)).sort();
    }
    out.push({
      factKey: key,
      collectorName: spec.name,
      targetResource: target,
      value,
      valueKind: fs_.kind,
      rawSnapshotForHash: { key, value, observedAt: doc.observedAt },
    });
  }
  if (out.length === 0) throw new CollectorSkip('FACTS_FILE_EMPTY');
  return out;
}

export const dbIdpCollectors: Collector[] = DBIDP_COLLECTOR_SPECS.map((spec) => ({
  name: spec.name,
  run: () => collectFromFactsFile(spec),
}));

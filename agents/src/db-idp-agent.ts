import { runCollectorAgent, type AgentDefinition } from './baseAgent.js';
import { isDemoMode } from './collect.js';
import { dbIdpCollectors } from './collectors/factsFile.js';
import { createPostgresCollector } from './collectors/dbLive.js';
import { createEntraIdCollector, createOktaCollector } from './collectors/idpLive.js';
import os from 'node:os';

/** 실수집 정의: PostgreSQL·Okta·Entra ID 직접 수집기 + 운영자 팩트 JSON 파일(AGENT_*_FACTS_PATH) 수집기를 함께 구동한다. */
export function createDbIdpDefinition(): AgentDefinition {
  const collectors = [
    createPostgresCollector(),
    createOktaCollector(),
    createEntraIdCollector(),
    ...dbIdpCollectors,
  ];
  return {
    hostIdentifier: process.env.AGENT_HOST_ID ?? os.hostname(),
    displayName: process.env.AGENT_DISPLAY_NAME ?? 'DB·IdP Agent',
    agentType: 'AGENT_TYPE_DB_INSPECTOR',
    networkZone: 'NETWORK_ZONE_INTERNAL_DB',
    capabilities: collectors.map((c) => c.name),
    labels: { mode: 'live-and-facts-file' },
    collectors,
  };
}

/** 데모/시연 전용: 고정값(및 --drift 시 취약 상태)을 보고한다. 실제 환경 점검이 아니다. */
export function createDbIdpDemoDefinition(drift = false): AgentDefinition {
  return {
    hostIdentifier: 'prod-db-idp-01',
    displayName: 'DB·IdP Agent (Core PII DB & IAM)',
    agentType: 'AGENT_TYPE_DB_INSPECTOR',
    networkZone: 'NETWORK_ZONE_INTERNAL_DB',
    capabilities: ['db_audit_log', 'db_encryption_meta', 'db_retention_batch', 'idp_access_review'],
    labels: {
      env: 'prod',
      tier: 'pii-database',
      idp: 'corp-sso',
    },
    collectors: [
      {
        name: 'demo',
        run: () => {
      // 개인정보 원문은 절대 수집하지 않고 설정/메타데이터 상태만 보고
      const logRetentionDays = drift ? 365 : 730;
      const encryptedFields = drift
        ? ['PASSWORD_HASH', 'BANK_ACCOUNT'] // UNIQUE_ID 누락 드리프트 시뮬레이션
        : ['PASSWORD_HASH', 'UNIQUE_ID', 'BANK_ACCOUNT'];

      return [
        {
          factKey: 'tech.access_log_retention_days',
          collectorName: 'db_audit_log',
          targetResource: 'postgres://pii-db-01/audit_access_logs',
          value: logRetentionDays,
          valueKind: 'int',
          rawSnapshotForHash: { table: 'audit_access_logs', partitionRetentionDays: logRetentionDays, appendOnly: true },
        },
        {
          factKey: 'tech.access_log_monthly_audit_enabled',
          collectorName: 'db_audit_log',
          targetResource: 'postgres://pii-db-01/monthly-audit-job',
          value: true,
          valueKind: 'bool',
          rawSnapshotForHash: { monthlyReportSchedule: 'ACTIVE', lastRunSuccess: true },
        },
        {
          factKey: 'tech.encrypted_fields',
          collectorName: 'db_encryption_meta',
          targetResource: 'postgres://pii-db-01/schema-crypto-check',
          value: encryptedFields,
          valueKind: 'list',
          rawSnapshotForHash: { algorithm: 'AES-256-GCM', hashedPasswords: true, encryptedFields },
        },
        {
          factKey: 'tech.access_rights_review_interval_days',
          collectorName: 'idp_access_review',
          targetResource: 'idp://corp-sso/access-review-policy',
          value: 90,
          valueKind: 'int',
          rawSnapshotForHash: { quarterlyReviewEnabled: true, intervalDays: 90, historyRetentionYears: 3 },
        },
        {
          factKey: 'tech.terminated_account_revoked_within_hours',
          collectorName: 'idp_access_review',
          targetResource: 'idp://corp-sso/hr-offboarding-sync',
          value: 4,
          valueKind: 'int',
          rawSnapshotForHash: { hrWebhookSync: true, p99RevokeHours: 4 },
        },
        {
          factKey: 'privacy.auto_destruction_enabled',
          collectorName: 'db_retention_batch',
          targetResource: 'postgres://pii-db-01/expired-pii-purger',
          value: true,
          valueKind: 'bool',
          rawSnapshotForHash: { purgeBatchEnabled: true, maxRetentionGraceDays: 5 },
        },
      ];
        },
      },
    ],
  };
}

const isMain = import.meta.url === `file://${process.argv[1]}`;
if (isMain) {
  const drift = process.argv.includes('--drift') || process.env.AGENT_DRIFT === 'true';
  const def = isDemoMode() ? createDbIdpDemoDefinition(drift) : createDbIdpDefinition();
  runCollectorAgent(def).catch((err) => {
    console.error('[DB·IdP Agent] 실행 실패:', err);
    process.exit(1);
  });
}

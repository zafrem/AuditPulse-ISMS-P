import { runCollectorAgent, type AgentDefinition } from './baseAgent.js';

export function createCloudAgentDefinition(drift = false): AgentDefinition {
  return {
    hostIdentifier: 'aws-prod-ap-northeast-2',
    displayName: 'Cloud Agent (AWS Prod VPC)',
    agentType: 'AGENT_TYPE_CLOUD_AWS',
    networkZone: 'NETWORK_ZONE_CLOUD_VPC',
    capabilities: ['aws_iam', 'aws_s3', 'aws_cloudtrail', 'aws_alb_tls', 'aws_kms_rds'],
    labels: {
      env: 'prod',
      provider: 'aws',
      region: 'ap-northeast-2',
    },
    collect: () => {
      const mfaEnabled = !drift;
      const publicBlocked = !drift;
      const retentionDays = 730;
      const tlsVersion = 'TLS_1_3';
      const encryptedFields = ['PASSWORD_HASH', 'UNIQUE_ID', 'BANK_ACCOUNT'];

      return [
        {
          factKey: 'company.uses_cloud',
          collectorName: 'aws_iam',
          targetResource: 'aws://account/prod',
          value: true,
          valueKind: 'bool',
          rawSnapshotForHash: { account: 'prod', provider: 'aws' },
        },
        {
          factKey: 'tech.admin_mfa_enabled',
          collectorName: 'aws_iam',
          targetResource: 'iam://root-and-admins',
          value: mfaEnabled,
          valueKind: 'bool',
          rawSnapshotForHash: { iamAdminCount: 6, mfaEnabledCount: mfaEnabled ? 6 : 5 },
        },
        {
          factKey: 'tech.password_min_length',
          collectorName: 'aws_iam',
          targetResource: 'iam://account-password-policy',
          value: 12,
          valueKind: 'int',
          rawSnapshotForHash: { minimumPasswordLength: 12, requireSymbols: true, requireNumbers: true },
        },
        {
          factKey: 'tech.password_complexity_types',
          collectorName: 'aws_iam',
          targetResource: 'iam://account-password-policy',
          value: 3,
          valueKind: 'int',
          rawSnapshotForHash: { complexityClasses: ['upper', 'lower', 'number', 'symbol'] },
        },
        {
          factKey: 'tech.cloud_public_storage_blocked',
          collectorName: 'aws_s3',
          targetResource: 's3://account-public-access-block',
          value: publicBlocked,
          valueKind: 'bool',
          rawSnapshotForHash: {
            blockPublicAcls: publicBlocked,
            ignorePublicAcls: publicBlocked,
            blockPublicPolicy: publicBlocked,
            restrictPublicBuckets: publicBlocked,
          },
        },
        {
          factKey: 'tech.access_log_retention_days',
          collectorName: 'aws_cloudtrail',
          targetResource: 'cloudtrail://org-audit-trail',
          value: retentionDays,
          valueKind: 'int',
          rawSnapshotForHash: { trailName: 'org-audit-trail', s3ObjectLockDays: retentionDays },
        },
        {
          factKey: 'tech.access_log_monthly_audit_enabled',
          collectorName: 'aws_cloudtrail',
          targetResource: 'cloudtrail://monthly-review-rule',
          value: true,
          valueKind: 'bool',
          rawSnapshotForHash: { eventBridgeSchedule: 'cron(0 9 1 * ? *)' },
        },
        {
          factKey: 'tech.tls_min_version',
          collectorName: 'aws_alb_tls',
          targetResource: 'alb://prod-ingress-https',
          value: tlsVersion,
          valueKind: 'enum',
          rawSnapshotForHash: { sslPolicy: 'ELBSecurityPolicy-TLS13-1-2-2021-06' },
        },
        {
          factKey: 'tech.encrypted_fields',
          collectorName: 'aws_kms_rds',
          targetResource: 'kms://prod-pii-key',
          value: encryptedFields,
          valueKind: 'list',
          rawSnapshotForHash: { kmsKeyRotation: true, encryptedFields },
        },
      ];
    },
  };
}

const isMain = import.meta.url === `file://${process.argv[1]}`;
if (isMain) {
  const drift = process.argv.includes('--drift') || process.env.AGENT_DRIFT === 'true';
  runCollectorAgent(createCloudAgentDefinition(drift)).catch((err) => {
    console.error('[Cloud Agent] 실행 실패:', err);
    process.exit(1);
  });
}

import yaml from 'js-yaml';
import { validatePosturePatch } from './schema.js';
import type { FactEntry, InputSource } from '../types.js';

export interface ParsedConfigResult {
  companyName?: string;
  updates: Record<string, FactEntry>;
  mappedCount: number;
  warnings: string[];
  errors: Array<{ key: string; message: string }>;
}

/**
 * 두 가지 포맷을 모두 지원:
 * 1) 표준 AuditPulse JSON/YAML 포맷: { companyName?, facts: { "tech.admin_mfa_enabled": true, ... } }
 * 2) AWS/인프라 스냅샷 포맷: { aws: { iam: { mfaEnforced, passwordMinLength, ... }, cloudtrail: { retentionDays }, s3: { blockPublicAccess }, tls: { minVersion }, encryption: [...] } }
 */
export function parseStructuredConfig(
  rawText: string,
  format: 'json' | 'yaml',
  source: InputSource = 'CONFIG_FILE_UPLOAD',
): ParsedConfigResult {
  let doc: unknown;
  try {
    doc = format === 'yaml' ? yaml.load(rawText) : JSON.parse(rawText);
  } catch (err) {
    return {
      updates: {},
      mappedCount: 0,
      warnings: [],
      errors: [{ key: '_file', message: `파일 파싱 실패: ${(err as Error).message}` }],
    };
  }

  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    return {
      updates: {},
      mappedCount: 0,
      warnings: [],
      errors: [{ key: '_file', message: '최상위 구조는 JSON/YAML 객체여야 합니다.' }],
    };
  }

  const record = doc as Record<string, unknown>;
  const patch: Record<string, unknown> = {};
  const warnings: string[] = [];
  let companyName: string | undefined;

  if (typeof record.companyName === 'string' && record.companyName.trim().length > 0) {
    companyName = record.companyName.trim();
  }

  // 1) 표준 facts 블록 직접 매핑
  if (record.facts && typeof record.facts === 'object' && !Array.isArray(record.facts)) {
    Object.assign(patch, record.facts as Record<string, unknown>);
  }

  // 2) AWS/인프라 구조화 스냅샷 자동 매핑
  if (record.aws && typeof record.aws === 'object' && !Array.isArray(record.aws)) {
    const aws = record.aws as Record<string, unknown>;
    patch['company.uses_cloud'] = true;

    const iam = aws.iam as Record<string, unknown> | undefined;
    if (iam && typeof iam === 'object') {
      if (typeof iam.adminMfaEnforced === 'boolean') patch['tech.admin_mfa_enabled'] = iam.adminMfaEnforced;
      if (typeof iam.passwordMinLength === 'number') patch['tech.password_min_length'] = iam.passwordMinLength;
      if (typeof iam.passwordComplexityTypes === 'number') {
        patch['tech.password_complexity_types'] = iam.passwordComplexityTypes;
      }
      if (typeof iam.accessReviewIntervalDays === 'number') {
        patch['tech.access_rights_review_interval_days'] = iam.accessReviewIntervalDays;
      }
      if (typeof iam.terminatedRevokeHours === 'number') {
        patch['tech.terminated_account_revoked_within_hours'] = iam.terminatedRevokeHours;
      }
    }

    const cloudtrail = aws.cloudtrail as Record<string, unknown> | undefined;
    if (cloudtrail && typeof cloudtrail === 'object') {
      if (typeof cloudtrail.retentionDays === 'number') {
        patch['tech.access_log_retention_days'] = cloudtrail.retentionDays;
      }
      if (typeof cloudtrail.monthlyAuditEnabled === 'boolean') {
        patch['tech.access_log_monthly_audit_enabled'] = cloudtrail.monthlyAuditEnabled;
      }
    }

    const s3 = aws.s3 as Record<string, unknown> | undefined;
    if (s3 && typeof s3 === 'object') {
      if (typeof s3.blockPublicAccess === 'boolean') {
        patch['tech.cloud_public_storage_blocked'] = s3.blockPublicAccess;
      }
    }

    const security = aws.security as Record<string, unknown> | undefined;
    if (security && typeof security === 'object') {
      if (typeof security.tlsMinVersion === 'string') patch['tech.tls_min_version'] = security.tlsMinVersion;
      if (Array.isArray(security.encryptedFields)) patch['tech.encrypted_fields'] = security.encryptedFields;
      if (typeof security.vulnerabilityScanIntervalDays === 'number') {
        patch['tech.vulnerability_scan_interval_days'] = security.vulnerabilityScanIntervalDays;
      }
      if (typeof security.backupRecoveryTestedWithinDays === 'number') {
        patch['tech.backup_recovery_tested_within_days'] = security.backupRecoveryTestedWithinDays;
      }
      if (typeof security.antimalwareAutoUpdate === 'boolean') {
        patch['tech.antimalware_auto_update'] = security.antimalwareAutoUpdate;
      }
    }
  }

  // 최상위 평면 키도 직접 허용 (예: { "tech.access_log_retention_days": 730 })
  for (const [k, v] of Object.entries(record)) {
    if (k.includes('.') && !(k in patch)) {
      patch[k] = v;
    }
  }

  if (Object.keys(patch).length === 0) {
    warnings.push('매핑 가능한 표준 스키마 키를 찾지 못했습니다. facts 또는 aws 블록을 확인하세요.');
  }

  const { updates, errors } = validatePosturePatch(patch, source);
  return {
    companyName,
    updates,
    mappedCount: Object.keys(updates).length,
    warnings,
    errors,
  };
}

/**
 * 읽기 전용 클라우드 커넥터 수집 시뮬레이션 (AWS IAM/CloudTrail/S3/KMS 기준)
 */
export function runCloudConnectorMock(): ParsedConfigResult {
  const sampleAwsSnapshot = {
    aws: {
      iam: {
        adminMfaEnforced: true,
        passwordMinLength: 12,
        passwordComplexityTypes: 3,
        accessReviewIntervalDays: 90,
        terminatedRevokeHours: 4,
      },
      cloudtrail: {
        retentionDays: 730,
        monthlyAuditEnabled: true,
      },
      s3: {
        blockPublicAccess: true,
      },
      security: {
        tlsMinVersion: 'TLS_1_3',
        encryptedFields: ['PASSWORD_HASH', 'UNIQUE_ID', 'BANK_ACCOUNT'],
        vulnerabilityScanIntervalDays: 90,
        backupRecoveryTestedWithinDays: 60,
        antimalwareAutoUpdate: true,
      },
    },
  };

  return parseStructuredConfig(JSON.stringify(sampleAwsSnapshot), 'json', 'CONNECTOR_CLOUD_MOCK');
}

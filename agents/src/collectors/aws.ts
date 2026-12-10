import {
  GenerateCredentialReportCommand,
  GetAccountPasswordPolicyCommand,
  GetAccountSummaryCommand,
  GetCredentialReportCommand,
  IAMClient,
} from '@aws-sdk/client-iam';
import { GetCallerIdentityCommand, STSClient } from '@aws-sdk/client-sts';
import { GetPublicAccessBlockCommand, S3ControlClient } from '@aws-sdk/client-s3-control';
import { GetBucketLifecycleConfigurationCommand, S3Client } from '@aws-sdk/client-s3';
import { CloudTrailClient, DescribeTrailsCommand, GetTrailStatusCommand } from '@aws-sdk/client-cloudtrail';
import {
  DescribeListenersCommand,
  DescribeLoadBalancersCommand,
  ElasticLoadBalancingV2Client,
} from '@aws-sdk/client-elastic-load-balancing-v2';
import {
  DescribeNetworkInterfacesCommand,
  DescribeSecurityGroupsCommand,
  DescribeVolumesCommand,
  EC2Client,
  GetEbsEncryptionByDefaultCommand,
} from '@aws-sdk/client-ec2';
import { DescribeDBInstancesCommand, RDSClient } from '@aws-sdk/client-rds';
import { DescribeKeyCommand, GetKeyRotationStatusCommand, KMSClient, ListKeysCommand } from '@aws-sdk/client-kms';
import { GetDetectorCommand, GuardDutyClient, ListDetectorsCommand } from '@aws-sdk/client-guardduty';
import { clampInt, CollectorSkip, type AgentObservationInput, type Collector } from '../collect.js';

/** 테스트에서 가짜 클라이언트를 주입할 수 있도록 send()만 요구한다. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export interface AwsSender {
  send(command: any): Promise<any>;
}

export interface AwsClients {
  iam: AwsSender;
  sts: AwsSender;
  s3control: AwsSender;
  s3: AwsSender;
  cloudtrail: AwsSender;
  elbv2: AwsSender;
  ec2: AwsSender;
  rds: AwsSender;
  kms: AwsSender;
  guardduty: AwsSender;
}

/** 자격증명은 기본 AWS 자격증명 체인(환경변수/프로파일/IAM Role)을 사용한다. 읽기 전용 권한만 필요하다. */
export function createAwsClients(region = process.env.AWS_REGION ?? 'ap-northeast-2'): AwsClients {
  return {
    iam: new IAMClient({ region }),
    sts: new STSClient({ region }),
    s3control: new S3ControlClient({ region }),
    s3: new S3Client({ region }),
    cloudtrail: new CloudTrailClient({ region }),
    elbv2: new ElasticLoadBalancingV2Client({ region }),
    ec2: new EC2Client({ region }),
    rds: new RDSClient({ region }),
    kms: new KMSClient({ region }),
    guardduty: new GuardDutyClient({ region }),
  };
}

const sleepReal = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function errName(err: unknown): string {
  return (err as { name?: string; Code?: string })?.name ?? (err as { Code?: string })?.Code ?? '';
}

// ---------------------------------------------------------------------------
// IAM: 비밀번호 정책 / MFA
// ---------------------------------------------------------------------------

/**
 * 계정 비밀번호 정책. 사용자 정의 정책이 없으면 AWS 기본 정책(최소 8자, 4종 중 3종 이상)이 적용된다.
 */
export async function collectPasswordPolicy(iam: AwsSender): Promise<AgentObservationInput[]> {
  let minLength = 8;
  let classes = 3;
  let source = 'AWS_DEFAULT_POLICY';
  try {
    const res = await iam.send(new GetAccountPasswordPolicyCommand({}));
    const p = res.PasswordPolicy ?? {};
    minLength = Number(p.MinimumPasswordLength ?? 8);
    classes = [p.RequireUppercaseCharacters, p.RequireLowercaseCharacters, p.RequireNumbers, p.RequireSymbols].filter(
      Boolean,
    ).length;
    source = 'CUSTOM_POLICY';
  } catch (err) {
    if (errName(err) !== 'NoSuchEntityException') throw err;
  }
  const snapshot = { source, minimumPasswordLength: minLength, requiredClassCount: classes };
  return [
    {
      factKey: 'tech.password_min_length',
      collectorName: 'aws_iam',
      targetResource: 'iam://account-password-policy',
      // 스키마 허용 범위(4~64)로 보정. 4 미만 값은 어차피 기준(8) 미달이다.
      value: clampInt(minLength, 4, 64),
      valueKind: 'int',
      rawSnapshotForHash: snapshot,
    },
    {
      factKey: 'tech.password_complexity_types',
      collectorName: 'aws_iam',
      targetResource: 'iam://account-password-policy',
      // 요구 문자 종류가 0이어도 스키마 최소값은 1
      value: clampInt(classes, 1, 4),
      valueKind: 'int',
      rawSnapshotForHash: snapshot,
    },
  ];
}

export function parseCsv(text: string): Array<Record<string, string>> {
  const lines = text.split(/\r?\n/).filter((l) => l.length > 0);
  if (lines.length === 0) return [];
  const header = lines[0].split(',');
  return lines.slice(1).map((line) => {
    const cols = line.split(',');
    return Object.fromEntries(header.map((h, i) => [h, cols[i] ?? '']));
  });
}

/**
 * MFA 적용 여부: 루트 계정 + 콘솔 로그인이 가능한 모든 IAM 사용자가 MFA를 사용해야 true.
 * (IAM Identity Center/외부 IdP 사용자는 대상 외 - IdP 수집기에서 다뤄야 한다.)
 */
async function fetchCredentialReport(
  iam: AwsSender,
  sleep: (ms: number) => Promise<void>,
): Promise<Array<Record<string, string>>> {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const gen = await iam.send(new GenerateCredentialReportCommand({}));
    if (gen.State === 'COMPLETE') {
      const got = await iam.send(new GetCredentialReportCommand({}));
      return parseCsv(Buffer.from(got.Content).toString('utf-8'));
    }
    await sleep(1000);
  }
  throw new CollectorSkip('CREDENTIAL_REPORT_TIMEOUT');
}

export async function collectMfa(
  iam: AwsSender,
  sleep: (ms: number) => Promise<void> = sleepReal,
): Promise<AgentObservationInput[]> {
  const rows = await fetchCredentialReport(iam, sleep);
  const root = rows.find((r) => r.user === '<root_account>');
  const consoleUsers = rows.filter((r) => r.user !== '<root_account>' && r.password_enabled === 'true');
  const withoutMfa = consoleUsers.filter((r) => r.mfa_active !== 'true').length;
  const rootMfa = root?.mfa_active === 'true';

  const summary = await iam.send(new GetAccountSummaryCommand({}));
  const rootMfaFromSummary = Number(summary.SummaryMap?.AccountMFAEnabled ?? 0) === 1;

  const enabled = (root ? rootMfa : rootMfaFromSummary) && withoutMfa === 0;
  return [
    {
      factKey: 'tech.admin_mfa_enabled',
      collectorName: 'aws_iam',
      targetResource: 'iam://root-and-console-users',
      value: enabled,
      valueKind: 'bool',
      // 사용자명 등 식별자는 담지 않고 건수만 기록
      rawSnapshotForHash: {
        rootMfa: root ? rootMfa : rootMfaFromSummary,
        consoleUserCount: consoleUsers.length,
        consoleUsersWithoutMfa: withoutMfa,
      },
    },
  ];
}

const DAY_MS = 86400000;
const parseTs = (v: string | undefined): number | null => {
  if (!v || v === 'N/A' || v === 'no_information' || v === 'not_supported') return null;
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : t;
};

/**
 * 활성 자격증명(콘솔 비밀번호·액세스 키)별 미사용 경과일과 액세스 키 사용 기간의 최댓값.
 * - 사용 이력이 없으면 생성(교체) 시각을 기준으로 한다.
 * - 루트 계정은 제외한다. 비활성 자격증명은 대상이 아니다.
 */
export async function collectCredentialAges(
  iam: AwsSender,
  sleep: (ms: number) => Promise<void> = sleepReal,
  now = new Date(),
): Promise<AgentObservationInput[]> {
  const rows = (await fetchCredentialReport(iam, sleep)).filter((r) => r.user !== '<root_account>');
  let maxUnused = 0;
  let maxKeyAge = 0;
  let credentials = 0;
  const days = (t: number) => Math.max(0, Math.floor((now.getTime() - t) / DAY_MS));

  for (const r of rows) {
    if (r.password_enabled === 'true') {
      const last = parseTs(r.password_last_used) ?? parseTs(r.user_creation_time);
      if (last !== null) {
        credentials += 1;
        maxUnused = Math.max(maxUnused, days(last));
      }
    }
    for (const n of ['1', '2']) {
      if (r[`access_key_${n}_active`] !== 'true') continue;
      const rotated = parseTs(r[`access_key_${n}_last_rotated`]);
      const last = parseTs(r[`access_key_${n}_last_used_date`]) ?? rotated;
      if (last !== null) {
        credentials += 1;
        maxUnused = Math.max(maxUnused, days(last));
      }
      if (rotated !== null) maxKeyAge = Math.max(maxKeyAge, days(rotated));
    }
  }
  const snapshot = { activeCredentialCount: credentials, maxUnusedDays: maxUnused, maxAccessKeyAgeDays: maxKeyAge };
  return [
    {
      factKey: 'tech.unused_credential_max_days',
      collectorName: 'aws_iam_credentials',
      targetResource: 'iam://credential-report',
      value: clampInt(maxUnused, 0, 3650),
      valueKind: 'int',
      rawSnapshotForHash: snapshot,
    },
    {
      factKey: 'tech.iam_access_key_max_age_days',
      collectorName: 'aws_iam_credentials',
      targetResource: 'iam://credential-report',
      value: clampInt(maxKeyAge, 0, 3650),
      valueKind: 'int',
      rawSnapshotForHash: snapshot,
    },
  ];
}

export async function collectAccountPresence(sts: AwsSender): Promise<AgentObservationInput[]> {
  const id = await sts.send(new GetCallerIdentityCommand({}));
  return [
    {
      factKey: 'company.uses_cloud',
      collectorName: 'aws_iam',
      targetResource: 'aws://account',
      value: true,
      valueKind: 'bool',
      rawSnapshotForHash: { accountIdSuffix: String(id.Account ?? '').slice(-4) },
    },
  ];
}

// ---------------------------------------------------------------------------
// S3: 계정 수준 퍼블릭 액세스 차단
// ---------------------------------------------------------------------------

export async function collectS3PublicAccess(sts: AwsSender, s3control: AwsSender): Promise<AgentObservationInput[]> {
  const id = await sts.send(new GetCallerIdentityCommand({}));
  const accountId = String(id.Account ?? '');
  let cfg: Record<string, boolean | undefined> = {};
  try {
    const res = await s3control.send(new GetPublicAccessBlockCommand({ AccountId: accountId }));
    cfg = res.PublicAccessBlockConfiguration ?? {};
  } catch (err) {
    if (errName(err) !== 'NoSuchPublicAccessBlockConfiguration') throw err;
  }
  const flags = {
    BlockPublicAcls: cfg.BlockPublicAcls === true,
    IgnorePublicAcls: cfg.IgnorePublicAcls === true,
    BlockPublicPolicy: cfg.BlockPublicPolicy === true,
    RestrictPublicBuckets: cfg.RestrictPublicBuckets === true,
  };
  return [
    {
      factKey: 'tech.cloud_public_storage_blocked',
      collectorName: 'aws_s3',
      targetResource: 's3://account-public-access-block',
      value: Object.values(flags).every(Boolean),
      valueKind: 'bool',
      rawSnapshotForHash: flags,
    },
  ];
}

// ---------------------------------------------------------------------------
// CloudTrail: 로그 보관기간 (대상 S3 버킷의 수명주기 규칙 기준)
// ---------------------------------------------------------------------------

interface LifecycleRule {
  Status?: string;
  Prefix?: string;
  Filter?: { Prefix?: string; And?: { Prefix?: string } };
  Expiration?: { Days?: number };
}

const MAX_RETENTION_DAYS = 3650; // 스키마 상한. 만료 규칙이 없으면 무기한으로 보고 상한값을 보고한다.

/** 트레일 로그 경로에 적용되는 활성 만료 규칙 중 가장 짧은 일수. 없으면 null(무기한). */
export function retentionFromLifecycle(rules: LifecycleRule[], logPrefix: string): number | null {
  const days: number[] = [];
  for (const rule of rules) {
    if (rule.Status !== 'Enabled' || rule.Expiration?.Days === undefined) continue;
    const prefix = rule.Filter?.Prefix ?? rule.Filter?.And?.Prefix ?? rule.Prefix ?? '';
    // 규칙 접두사가 로그 경로의 상위(또는 동일)일 때 적용. 태그/크기 필터는 보수적으로 적용 대상으로 본다.
    if (logPrefix.startsWith(prefix)) days.push(rule.Expiration.Days);
  }
  return days.length > 0 ? Math.min(...days) : null;
}

export async function collectCloudTrailRetention(
  cloudtrail: AwsSender,
  s3: AwsSender,
): Promise<AgentObservationInput[]> {
  const described = await cloudtrail.send(new DescribeTrailsCommand({ includeShadowTrails: false }));
  const trails = (described.trailList ?? []) as Array<{
    Name?: string;
    TrailARN?: string;
    S3BucketName?: string;
    S3KeyPrefix?: string;
  }>;

  const perTrail: Array<{ retentionDays: number; unlimited: boolean }> = [];
  for (const t of trails) {
    if (!t.S3BucketName) continue;
    const status = await cloudtrail.send(new GetTrailStatusCommand({ Name: t.TrailARN ?? t.Name }));
    if (!status.IsLogging) continue;

    let rules: LifecycleRule[] = [];
    try {
      const lc = await s3.send(new GetBucketLifecycleConfigurationCommand({ Bucket: t.S3BucketName }));
      rules = lc.Rules ?? [];
    } catch (err) {
      if (errName(err) !== 'NoSuchLifecycleConfiguration') throw err;
    }
    const logPrefix = `${t.S3KeyPrefix ? `${t.S3KeyPrefix}/` : ''}AWSLogs/`;
    const days = retentionFromLifecycle(rules, logPrefix);
    perTrail.push({ retentionDays: days ?? MAX_RETENTION_DAYS, unlimited: days === null });
  }

  // 로깅 중인 트레일이 없으면 값을 만들어내지 않는다 (접속기록 보관 여부는 다른 수집원이 판단).
  if (perTrail.length === 0) throw new CollectorSkip('NO_ACTIVE_TRAIL');

  // 로깅 중인 트레일마다 로그 사본이 있으므로 가장 오래 보관하는 트레일 기준
  const best = Math.max(...perTrail.map((p) => p.retentionDays));
  return [
    {
      factKey: 'tech.access_log_retention_days',
      collectorName: 'aws_cloudtrail',
      targetResource: 'cloudtrail://active-trails',
      value: clampInt(best, 0, MAX_RETENTION_DAYS),
      valueKind: 'int',
      rawSnapshotForHash: { activeTrailCount: perTrail.length, perTrail },
    },
  ];
}

// ---------------------------------------------------------------------------
// ELBv2: 외부 노출 리스너의 최소 TLS 버전
// ---------------------------------------------------------------------------

export type TlsTier = 'NONE' | 'TLS_1_0' | 'TLS_1_2' | 'TLS_1_3';
const TIER_RANK: Record<TlsTier, number> = { NONE: 0, TLS_1_0: 1, TLS_1_2: 2, TLS_1_3: 3 };

/** ELB 보안 정책 이름 → 허용하는 최소 TLS 버전. 알 수 없는 정책은 null (추측하지 않음). */
export function tlsTierForElbPolicy(policy: string): TlsTier | null {
  if (/TLS13-1-3/.test(policy)) return 'TLS_1_3';
  if (/TLS13-1-2/.test(policy)) return 'TLS_1_2';
  if (/^ELBSecurityPolicy-TLS-1-2/.test(policy) || /^ELBSecurityPolicy-FS-1-2/.test(policy)) return 'TLS_1_2';
  if (/^ELBSecurityPolicy-TLS-1-1/.test(policy) || /^ELBSecurityPolicy-FS-1-1/.test(policy)) return 'TLS_1_0';
  if (/^ELBSecurityPolicy-TLS-1-0/.test(policy)) return 'TLS_1_0';
  if (/^ELBSecurityPolicy-(FS-)?\d{4}-\d{2}$/.test(policy)) return 'TLS_1_0';
  return null;
}

export async function collectElbTls(elbv2: AwsSender): Promise<AgentObservationInput[]> {
  const lbs: Array<{ LoadBalancerArn?: string; Scheme?: string }> = [];
  let marker: string | undefined;
  do {
    const res = await elbv2.send(new DescribeLoadBalancersCommand({ Marker: marker }));
    lbs.push(...(res.LoadBalancers ?? []));
    marker = res.NextMarker;
  } while (marker);

  const external = lbs.filter((lb) => lb.Scheme === 'internet-facing' && lb.LoadBalancerArn);
  if (external.length === 0) throw new CollectorSkip('NO_PUBLIC_LISTENER');

  let weakest: TlsTier | null = null;
  let unknownPolicies = 0;
  const seen: Array<{ protocol: string; policy: string; tier: TlsTier | 'UNKNOWN' }> = [];

  for (const lb of external) {
    const res = await elbv2.send(new DescribeListenersCommand({ LoadBalancerArn: lb.LoadBalancerArn }));
    for (const l of (res.Listeners ?? []) as Array<{
      Protocol?: string;
      SslPolicy?: string;
      DefaultActions?: Array<{ Type?: string; RedirectConfig?: { Protocol?: string } }>;
    }>) {
      let tier: TlsTier | null | undefined;
      if (l.Protocol === 'HTTPS' || l.Protocol === 'TLS') {
        tier = tlsTierForElbPolicy(l.SslPolicy ?? '');
        if (tier === null) unknownPolicies += 1;
      } else if (l.Protocol === 'HTTP') {
        const redirectsToHttps = (l.DefaultActions ?? []).some(
          (a) => a.Type === 'redirect' && a.RedirectConfig?.Protocol === 'HTTPS',
        );
        if (redirectsToHttps) continue; // HTTPS로 강제 리다이렉트하는 80 포트는 평문 서비스가 아님
        tier = 'NONE';
      } else {
        continue; // TCP/UDP 등은 TLS 판단 대상 아님
      }
      seen.push({ protocol: l.Protocol ?? '', policy: l.SslPolicy ?? '', tier: tier ?? 'UNKNOWN' });
      if (tier && (weakest === null || TIER_RANK[tier] < TIER_RANK[weakest])) weakest = tier;
    }
  }

  // 알 수 없는 정책이 있으면, 이미 확정된 최약 등급이 NONE일 때만 보고 (그 외에는 더 약할 수 있음)
  if (unknownPolicies > 0 && weakest !== 'NONE') throw new CollectorSkip('UNKNOWN_SSL_POLICY');
  if (weakest === null) throw new CollectorSkip('NO_TLS_LISTENER');

  return [
    {
      factKey: 'tech.tls_min_version',
      collectorName: 'aws_alb_tls',
      targetResource: 'elbv2://internet-facing-listeners',
      value: weakest,
      valueKind: 'enum',
      rawSnapshotForHash: { listeners: seen },
    },
  ];
}


// ---------------------------------------------------------------------------
// EC2: 사용 중인 보안그룹의 관리·DB 포트 인터넷 전체 개방
// ---------------------------------------------------------------------------

/** 인터넷 전체 개방 여부를 점검하는 관리·DB 포트 */
export const SENSITIVE_PORTS = [22, 3389, 3306, 5432, 1433, 1521, 6379, 27017, 11211];

interface IpPermission {
  IpProtocol?: string;
  FromPort?: number;
  ToPort?: number;
  IpRanges?: Array<{ CidrIp?: string }>;
  Ipv6Ranges?: Array<{ CidrIpv6?: string }>;
}

/** 인바운드 규칙이 0.0.0.0/0 또는 ::/0 에 민감 포트를 여는지 판정한다. 열린 민감 포트 목록을 반환. */
export function exposedSensitivePorts(perms: IpPermission[]): number[] {
  const exposed = new Set<number>();
  for (const p of perms) {
    const world =
      (p.IpRanges ?? []).some((r) => r.CidrIp === '0.0.0.0/0') ||
      (p.Ipv6Ranges ?? []).some((r) => r.CidrIpv6 === '::/0');
    if (!world) continue;
    const proto = p.IpProtocol;
    if (proto === '-1') {
      SENSITIVE_PORTS.forEach((x) => exposed.add(x)); // 모든 프로토콜·포트 허용
    } else if (proto === 'tcp' || proto === '6') {
      const from = p.FromPort ?? 0;
      const to = p.ToPort ?? 65535;
      SENSITIVE_PORTS.filter((x) => x >= from && x <= to).forEach((x) => exposed.add(x));
    }
  }
  return Array.from(exposed).sort((a, b) => a - b);
}

export async function collectOpenAdminPorts(ec2: AwsSender): Promise<AgentObservationInput[]> {
  // 네트워크 인터페이스에 실제로 연결된 보안그룹만 점검 (미사용 보안그룹으로 인한 오탐 방지)
  const attached = new Set<string>();
  let token: string | undefined;
  do {
    const res = await ec2.send(new DescribeNetworkInterfacesCommand({ NextToken: token }));
    for (const ni of res.NetworkInterfaces ?? []) for (const g of ni.Groups ?? []) if (g.GroupId) attached.add(g.GroupId);
    token = res.NextToken;
  } while (token);

  let exposedGroups = 0;
  const exposedPorts = new Set<number>();
  token = undefined;
  do {
    const res = await ec2.send(new DescribeSecurityGroupsCommand({ NextToken: token }));
    for (const sg of res.SecurityGroups ?? []) {
      if (!sg.GroupId || !attached.has(sg.GroupId)) continue;
      const ports = exposedSensitivePorts(sg.IpPermissions ?? []);
      if (ports.length > 0) {
        exposedGroups += 1;
        ports.forEach((p) => exposedPorts.add(p));
      }
    }
    token = res.NextToken;
  } while (token);

  return [
    {
      factKey: 'tech.admin_ports_restricted',
      collectorName: 'aws_network',
      targetResource: 'ec2://attached-security-groups',
      value: exposedGroups === 0,
      valueKind: 'bool',
      rawSnapshotForHash: {
        attachedSecurityGroups: attached.size,
        exposedSecurityGroups: exposedGroups,
        exposedPorts: Array.from(exposedPorts).sort((a, b) => a - b),
      },
    },
  ];
}

// ---------------------------------------------------------------------------
// EBS / RDS 저장 암호화
// ---------------------------------------------------------------------------

export async function collectStorageEncryption(ec2: AwsSender, rds: AwsSender): Promise<AgentObservationInput[]> {
  const defaultRes = await ec2.send(new GetEbsEncryptionByDefaultCommand({}));
  let volumes = 0;
  let unencryptedVolumes = 0;
  let token: string | undefined;
  do {
    const res = await ec2.send(new DescribeVolumesCommand({ NextToken: token }));
    for (const v of res.Volumes ?? []) {
      volumes += 1;
      if (!v.Encrypted) unencryptedVolumes += 1;
    }
    token = res.NextToken;
  } while (token);

  let dbs = 0;
  let unencryptedDbs = 0;
  let marker: string | undefined;
  do {
    const res = await rds.send(new DescribeDBInstancesCommand({ Marker: marker }));
    for (const d of res.DBInstances ?? []) {
      dbs += 1;
      if (!d.StorageEncrypted) unencryptedDbs += 1;
    }
    marker = res.Marker;
  } while (marker);

  return [
    {
      factKey: 'tech.cloud_volumes_encrypted',
      collectorName: 'aws_storage_encryption',
      targetResource: 'ec2-rds://storage-encryption',
      value: unencryptedVolumes === 0 && unencryptedDbs === 0,
      valueKind: 'bool',
      rawSnapshotForHash: {
        ebsEncryptionByDefault: Boolean(defaultRes.EbsEncryptionByDefault),
        volumes,
        unencryptedVolumes,
        dbInstances: dbs,
        unencryptedDbInstances: unencryptedDbs,
      },
    },
  ];
}

// ---------------------------------------------------------------------------
// KMS 고객관리형 키 자동 교체
// ---------------------------------------------------------------------------

export async function collectKmsRotation(kms: AwsSender): Promise<AgentObservationInput[]> {
  const keyIds: string[] = [];
  let marker: string | undefined;
  do {
    const res = await kms.send(new ListKeysCommand({ Marker: marker }));
    for (const k of res.Keys ?? []) if (k.KeyId) keyIds.push(k.KeyId);
    marker = res.Truncated ? res.NextMarker : undefined;
  } while (marker);

  let eligible = 0;
  let notRotating = 0;
  for (const keyId of keyIds) {
    const { KeyMetadata: m } = await kms.send(new DescribeKeyCommand({ KeyId: keyId }));
    // 자동 교체 대상: 활성 상태의 고객관리형 대칭 암복호화 키 (AWS 생성 키 머티리얼)
    if (
      m?.KeyManager !== 'CUSTOMER' ||
      m?.KeyState !== 'Enabled' ||
      m?.KeySpec !== 'SYMMETRIC_DEFAULT' ||
      m?.KeyUsage !== 'ENCRYPT_DECRYPT' ||
      (m?.Origin ?? 'AWS_KMS') !== 'AWS_KMS'
    ) {
      continue;
    }
    eligible += 1;
    const rot = await kms.send(new GetKeyRotationStatusCommand({ KeyId: keyId }));
    if (!rot.KeyRotationEnabled) notRotating += 1;
  }

  return [
    {
      factKey: 'tech.kms_key_rotation_enabled',
      collectorName: 'aws_kms',
      targetResource: 'kms://customer-managed-keys',
      // 대상 키가 없으면 위반이 없으므로 true
      value: notRotating === 0,
      valueKind: 'bool',
      rawSnapshotForHash: { eligibleKeys: eligible, keysWithoutRotation: notRotating },
    },
  ];
}

// ---------------------------------------------------------------------------
// GuardDuty 위협 탐지
// ---------------------------------------------------------------------------

export async function collectThreatDetection(guardduty: AwsSender): Promise<AgentObservationInput[]> {
  const ids = ((await guardduty.send(new ListDetectorsCommand({}))).DetectorIds ?? []) as string[];
  let enabled = 0;
  for (const id of ids) {
    const d = await guardduty.send(new GetDetectorCommand({ DetectorId: id }));
    if (d.Status === 'ENABLED') enabled += 1;
  }
  return [
    {
      factKey: 'tech.threat_detection_enabled',
      collectorName: 'aws_guardduty',
      targetResource: 'guardduty://detectors',
      value: enabled > 0,
      valueKind: 'bool',
      rawSnapshotForHash: { detectors: ids.length, enabledDetectors: enabled, product: 'AWS_GUARDDUTY' },
    },
  ];
}

// ---------------------------------------------------------------------------

export const AWS_COLLECTOR_NAMES = [
  'aws_account',
  'aws_iam_password',
  'aws_iam_mfa',
  'aws_iam_credentials',
  'aws_network',
  'aws_storage_encryption',
  'aws_kms',
  'aws_guardduty',
  'aws_s3',
  'aws_cloudtrail',
  'aws_alb_tls',
] as const;

/** 수집기를 항목별로 분리해 하나가 실패해도 나머지 팩트는 정상 보고되고, 상태는 개별로 Heartbeat에 실린다. */
export function awsCollectors(c: AwsClients, sleep?: (ms: number) => Promise<void>): Collector[] {
  return [
    { name: 'aws_account', run: () => collectAccountPresence(c.sts) },
    { name: 'aws_iam_password', run: () => collectPasswordPolicy(c.iam) },
    { name: 'aws_iam_mfa', run: () => collectMfa(c.iam, sleep) },
    { name: 'aws_iam_credentials', run: () => collectCredentialAges(c.iam, sleep) },
    { name: 'aws_network', run: () => collectOpenAdminPorts(c.ec2) },
    { name: 'aws_storage_encryption', run: () => collectStorageEncryption(c.ec2, c.rds) },
    { name: 'aws_kms', run: () => collectKmsRotation(c.kms) },
    { name: 'aws_guardduty', run: () => collectThreatDetection(c.guardduty) },
    { name: 'aws_s3', run: () => collectS3PublicAccess(c.sts, c.s3control) },
    { name: 'aws_cloudtrail', run: () => collectCloudTrailRetention(c.cloudtrail, c.s3) },
    { name: 'aws_alb_tls', run: () => collectElbTls(c.elbv2) },
  ];
}

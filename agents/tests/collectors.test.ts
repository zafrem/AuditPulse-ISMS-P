import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  collectCloudTrailRetention,
  collectCredentialAges,
  collectKmsRotation,
  collectOpenAdminPorts,
  collectStorageEncryption,
  collectThreatDetection,
  exposedSensitivePorts,
  collectElbTls,
  collectMfa,
  collectPasswordPolicy,
  collectS3PublicAccess,
  retentionFromLifecycle,
  tlsTierForElbPolicy,
  type AwsSender,
} from '../src/collectors/aws.js';
import {
  collectAntimalware,
  collectFirewall,
  collectSshRootLogin,
  sshdOption,
  collectWebTls,
  daysSinceReport,
  minTlsFromApache,
  minTlsFromNginx,
  parsePwQuality,
} from '../src/collectors/host.js';
import { CollectorSkip, runCollectors } from '../src/collect.js';

/** SDK Command 클래스 이름으로 응답을 돌려주는 가짜 AWS 클라이언트 */
function fake(handlers: Record<string, (input: any) => any>): AwsSender {
  return {
    async send(cmd: { constructor: { name: string }; input: unknown }) {
      const h = handlers[cmd.constructor.name];
      if (!h) throw new Error(`unexpected command ${cmd.constructor.name}`);
      const out = h(cmd.input);
      if (out instanceof Error) throw out;
      return out;
    },
  };
}
const awsErr = (name: string) => Object.assign(new Error(name), { name });
const val = (obs: Array<{ factKey: string; value: unknown }>, key: string) => obs.find((o) => o.factKey === key)?.value;

test('AWS IAM: 사용자 정의 비밀번호 정책 / 정책 없음(AWS 기본값) / 범위 보정', async () => {
  const custom = await collectPasswordPolicy(
    fake({
      GetAccountPasswordPolicyCommand: () => ({
        PasswordPolicy: {
          MinimumPasswordLength: 14,
          RequireUppercaseCharacters: true,
          RequireLowercaseCharacters: true,
          RequireNumbers: true,
          RequireSymbols: false,
        },
      }),
    }),
  );
  assert.equal(val(custom, 'tech.password_min_length'), 14);
  assert.equal(val(custom, 'tech.password_complexity_types'), 3);

  const none = await collectPasswordPolicy(fake({ GetAccountPasswordPolicyCommand: () => awsErr('NoSuchEntityException') }));
  assert.equal(val(none, 'tech.password_min_length'), 8);
  assert.equal(val(none, 'tech.password_complexity_types'), 3);

  // 요구 종류 0 → 스키마 최소값 1, 길이 6 → 그대로
  const weak = await collectPasswordPolicy(
    fake({ GetAccountPasswordPolicyCommand: () => ({ PasswordPolicy: { MinimumPasswordLength: 6 } }) }),
  );
  assert.equal(val(weak, 'tech.password_complexity_types'), 1);
  assert.equal(val(weak, 'tech.password_min_length'), 6);

  // 권한 오류 등은 삼키지 않고 오류로 전파
  await assert.rejects(collectPasswordPolicy(fake({ GetAccountPasswordPolicyCommand: () => awsErr('AccessDenied') })));
});

test('AWS IAM: 자격증명 보고서로 루트+콘솔 사용자 MFA 판정 (보고서 생성 대기 포함)', async () => {
  const csv = (rows: string[]) =>
    Buffer.from(['user,arn,password_enabled,mfa_active', ...rows].join('\n'), 'utf-8');
  let polls = 0;
  const make = (rows: string[]) =>
    fake({
      GenerateCredentialReportCommand: () => ({ State: ++polls < 2 ? 'INPROGRESS' : 'COMPLETE' }),
      GetCredentialReportCommand: () => ({ Content: csv(rows) }),
      GetAccountSummaryCommand: () => ({ SummaryMap: { AccountMFAEnabled: 1 } }),
    });
  const noSleep = async () => {};

  const ok = await collectMfa(make(['<root_account>,arn,not_supported,true', 'a,arn,true,true', 'svc,arn,false,false']), noSleep);
  assert.equal(val(ok, 'tech.admin_mfa_enabled'), true);
  assert.ok(polls >= 2, '보고서 생성 완료까지 재시도해야 함');

  polls = 5;
  const bad = await collectMfa(make(['<root_account>,arn,not_supported,true', 'a,arn,true,false']), noSleep);
  assert.equal(val(bad, 'tech.admin_mfa_enabled'), false);

  polls = 5;
  const rootNo = await collectMfa(make(['<root_account>,arn,not_supported,false', 'a,arn,true,true']), noSleep);
  assert.equal(val(rootNo, 'tech.admin_mfa_enabled'), false);

  // 끝내 완료되지 않으면 값을 만들지 않고 Skip
  const never = fake({ GenerateCredentialReportCommand: () => ({ State: 'INPROGRESS' }) });
  await assert.rejects(collectMfa(never, noSleep), (e) => e instanceof CollectorSkip && e.code === 'CREDENTIAL_REPORT_TIMEOUT');
});

test('AWS S3: 계정 퍼블릭 액세스 차단 4개 플래그 모두 true일 때만 true', async () => {
  const sts = fake({ GetCallerIdentityCommand: () => ({ Account: '123456789012' }) });
  const all = { BlockPublicAcls: true, IgnorePublicAcls: true, BlockPublicPolicy: true, RestrictPublicBuckets: true };
  const mk = (cfg: unknown) =>
    fake({ GetPublicAccessBlockCommand: (i) => (i.AccountId === '123456789012' ? { PublicAccessBlockConfiguration: cfg } : awsErr('bad')) });

  assert.equal(val(await collectS3PublicAccess(sts, mk(all)), 'tech.cloud_public_storage_blocked'), true);
  assert.equal(val(await collectS3PublicAccess(sts, mk({ ...all, RestrictPublicBuckets: false })), 'tech.cloud_public_storage_blocked'), false);
  const missing = fake({ GetPublicAccessBlockCommand: () => awsErr('NoSuchPublicAccessBlockConfiguration') });
  assert.equal(val(await collectS3PublicAccess(sts, missing), 'tech.cloud_public_storage_blocked'), false);
});

test('AWS CloudTrail: S3 수명주기 기반 보관기간 / 무기한 / 활성 트레일 없음', async () => {
  assert.equal(retentionFromLifecycle([{ Status: 'Enabled', Expiration: { Days: 400 }, Filter: { Prefix: '' } }], 'AWSLogs/'), 400);
  // 다른 접두사 규칙·비활성 규칙은 무시, 여러 규칙이면 최소값
  assert.equal(
    retentionFromLifecycle(
      [
        { Status: 'Enabled', Expiration: { Days: 90 }, Filter: { Prefix: 'tmp/' } },
        { Status: 'Disabled', Expiration: { Days: 30 }, Filter: { Prefix: '' } },
        { Status: 'Enabled', Expiration: { Days: 800 }, Filter: { Prefix: 'AWSLogs/' } },
        { Status: 'Enabled', Expiration: { Days: 900 } },
      ],
      'AWSLogs/',
    ),
    800,
  );
  assert.equal(retentionFromLifecycle([], 'AWSLogs/'), null);

  const trail = { Name: 't', TrailARN: 'arn:t', S3BucketName: 'b' };
  const ct = (logging: boolean) =>
    fake({ DescribeTrailsCommand: () => ({ trailList: [trail] }), GetTrailStatusCommand: () => ({ IsLogging: logging }) });

  const withRule = await collectCloudTrailRetention(
    ct(true),
    fake({ GetBucketLifecycleConfigurationCommand: () => ({ Rules: [{ Status: 'Enabled', Expiration: { Days: 730 }, Filter: { Prefix: '' } }] }) }),
  );
  assert.equal(val(withRule, 'tech.access_log_retention_days'), 730);

  const unlimited = await collectCloudTrailRetention(
    ct(true),
    fake({ GetBucketLifecycleConfigurationCommand: () => awsErr('NoSuchLifecycleConfiguration') }),
  );
  assert.equal(val(unlimited, 'tech.access_log_retention_days'), 3650);

  await assert.rejects(
    collectCloudTrailRetention(ct(false), fake({})),
    (e) => e instanceof CollectorSkip && e.code === 'NO_ACTIVE_TRAIL',
  );
});

test('AWS ELB: 보안 정책→최소 TLS 매핑, 평문 리스너·미지의 정책 처리', async () => {
  assert.equal(tlsTierForElbPolicy('ELBSecurityPolicy-TLS13-1-3-2021-06'), 'TLS_1_3');
  assert.equal(tlsTierForElbPolicy('ELBSecurityPolicy-TLS13-1-2-2021-06'), 'TLS_1_2');
  assert.equal(tlsTierForElbPolicy('ELBSecurityPolicy-TLS-1-2-Ext-2018-06'), 'TLS_1_2');
  assert.equal(tlsTierForElbPolicy('ELBSecurityPolicy-TLS-1-1-2017-01'), 'TLS_1_0');
  assert.equal(tlsTierForElbPolicy('ELBSecurityPolicy-2016-08'), 'TLS_1_0');
  assert.equal(tlsTierForElbPolicy('Some-Custom-Policy'), null);

  const lb = (scheme: string, arn: string) => ({ LoadBalancerArn: arn, Scheme: scheme });
  const mk = (listeners: unknown[], lbs = [lb('internet-facing', 'a')]) =>
    fake({ DescribeLoadBalancersCommand: () => ({ LoadBalancers: lbs }), DescribeListenersCommand: () => ({ Listeners: listeners }) });
  const https = (policy: string) => ({ Protocol: 'HTTPS', SslPolicy: policy });
  const redirect = { Protocol: 'HTTP', DefaultActions: [{ Type: 'redirect', RedirectConfig: { Protocol: 'HTTPS' } }] };

  // HTTPS 1.3 + HTTP→HTTPS 리다이렉트 → 1.3
  assert.equal(val(await collectElbTls(mk([https('ELBSecurityPolicy-TLS13-1-3-2021-06'), redirect])), 'tech.tls_min_version'), 'TLS_1_3');
  // 리다이렉트 없는 평문 HTTP → NONE
  assert.equal(val(await collectElbTls(mk([https('ELBSecurityPolicy-TLS13-1-2-2021-06'), { Protocol: 'HTTP', DefaultActions: [{ Type: 'forward' }] }])), 'tech.tls_min_version'), 'NONE');
  // 미지의 정책만 있으면 추측하지 않고 Skip
  await assert.rejects(collectElbTls(mk([https('Custom')])), (e) => e instanceof CollectorSkip && e.code === 'UNKNOWN_SSL_POLICY');
  // 미지의 정책 + 확정된 NONE → NONE 보고 (더 나빠질 수 없음)
  assert.equal(val(await collectElbTls(mk([https('Custom'), { Protocol: 'HTTP', DefaultActions: [] }])), 'tech.tls_min_version'), 'NONE');
  // 내부 LB만 있으면 외부 구간 없음
  await assert.rejects(collectElbTls(mk([https('ELBSecurityPolicy-TLS13-1-3-2021-06')], [lb('internal', 'x')])), (e) => e instanceof CollectorSkip);
});

test('Host: pwquality / nginx / apache 파서', () => {
  assert.deepEqual(parsePwQuality('minlen = 12\ndcredit = -1\nucredit=-1\nlcredit = 0\n# ocredit = -1\n'), { minLength: 12, requiredClasses: 2 });
  assert.deepEqual(parsePwQuality('minlen=10\nminclass = 3'), { minLength: 10, requiredClasses: 3 });
  assert.deepEqual(parsePwQuality('# nothing'), { minLength: 8, requiredClasses: 0 });

  assert.equal(minTlsFromNginx(['server { ssl_protocols TLSv1.2 TLSv1.3; }']), 'TLS_1_2');
  assert.equal(minTlsFromNginx(['ssl_protocols TLSv1 TLSv1.2;', 'ssl_protocols TLSv1.3;']), 'TLS_1_0');
  assert.equal(minTlsFromNginx(['# ssl_protocols TLSv1;\nlisten 443;']), null);

  assert.equal(minTlsFromApache(['SSLProtocol all -SSLv3 -TLSv1 -TLSv1.1']), 'TLS_1_2');
  assert.equal(minTlsFromApache(['SSLProtocol all -SSLv3']), 'TLS_1_0');
  assert.equal(minTlsFromApache(['SSLProtocol TLSv1.3']), 'TLS_1_3');
});

test('Host: 웹서버 설정 탐색, 백신 점검, 점검 결과 파일 경과일', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ap-host-'));
  try {
    // nginx 설정 트리 (include 디렉터리 포함)
    fs.mkdirSync(path.join(dir, 'nginx', 'conf.d'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'nginx', 'conf.d', 'ssl.conf'), 'ssl_protocols TLSv1.2 TLSv1.3;');
    const tls = collectWebTls({ nginx: path.join(dir, 'nginx'), apache: [path.join(dir, 'none')] });
    assert.equal(tls[0].value, 'TLS_1_2');

    // 설정이 없으면 Skip, 지시어가 없으면(기본값 의존) Skip
    assert.throws(() => collectWebTls({ nginx: path.join(dir, 'x'), apache: [] }), (e) => e instanceof CollectorSkip);
    fs.mkdirSync(path.join(dir, 'nginx2'));
    fs.writeFileSync(path.join(dir, 'nginx2', 'a.conf'), 'listen 443 ssl;');
    assert.throws(() => collectWebTls({ nginx: path.join(dir, 'nginx2'), apache: [] }), (e) => e instanceof CollectorSkip && e.code === 'TLS_PROTOCOLS_UNSPECIFIED');

    // 운영자 지정 점검 명령
    assert.equal((await collectAntimalware({ command: 'exit 0' }))[0].value, true);
    assert.equal((await collectAntimalware({ command: 'exit 1' }))[0].value, false);

    // ClamAV 시그니처 최신성
    const clam = path.join(dir, 'clam');
    fs.mkdirSync(clam);
    const db = path.join(clam, 'daily.cvd');
    fs.writeFileSync(db, 'x');
    const now = new Date();
    assert.equal((await collectAntimalware({ clamDirs: [clam], now }))[0].value, true);
    const old = new Date(now.getTime() - 10 * 86400000);
    fs.utimesSync(db, old, old);
    assert.equal((await collectAntimalware({ clamDirs: [clam], now }))[0].value, false);
    await assert.rejects(collectAntimalware({ clamDirs: [path.join(dir, 'nope')] }), (e) => e instanceof CollectorSkip);

    // 점검 결과 파일: JSON 필드 우선, 없으면 mtime
    const rep = path.join(dir, 'scan.json');
    fs.writeFileSync(rep, JSON.stringify({ scannedAt: new Date(now.getTime() - 42 * 86400000).toISOString() }));
    assert.equal(daysSinceReport(rep, 'scannedAt', now), 42);
    const plain = path.join(dir, 'plain.txt');
    fs.writeFileSync(plain, 'ok');
    fs.utimesSync(plain, old, old);
    assert.equal(daysSinceReport(plain, 'x', now), 10);
    assert.throws(() => daysSinceReport(path.join(dir, 'missing'), 'x', now), (e) => e instanceof CollectorSkip);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('runCollectors: 수집기 실패가 다른 수집기에 영향을 주지 않고 상태가 구분됨', async () => {
  const res = await runCollectors([
    { name: 'ok', run: () => [{ factKey: 'tech.admin_mfa_enabled', collectorName: 'ok', targetResource: 't', value: true, valueKind: 'bool', rawSnapshotForHash: {} }] },
    { name: 'skipped', run: () => { throw new CollectorSkip('NOT_CONFIGURED'); } },
    { name: 'broken', run: async () => { throw awsErr('AccessDenied'); } },
  ]);
  assert.equal(res.observations.length, 1);
  const by = Object.fromEntries(res.health.map((h) => [h.collectorName, h]));
  assert.equal(by.ok.state, 'COLLECTOR_STATE_OK');
  assert.equal(by.skipped.state, 'COLLECTOR_STATE_WARNING');
  assert.equal(by.skipped.errorCode, 'NOT_CONFIGURED');
  assert.equal(by.broken.state, 'COLLECTOR_STATE_ERROR');
  assert.equal(by.broken.errorCode, 'AccessDenied');
});

test('AWS IAM: 자격증명 미사용 경과일·액세스 키 사용 기간(활성 자격증명만, 루트 제외)', async () => {
  const now = new Date('2026-12-11T00:00:00Z');
  const ago = (d: number) => new Date(now.getTime() - d * 86400000).toISOString();
  const header = 'user,user_creation_time,password_enabled,password_last_used,access_key_1_active,access_key_1_last_rotated,access_key_1_last_used_date,access_key_2_active,access_key_2_last_rotated,access_key_2_last_used_date';
  const rows = [
    `<root_account>,${ago(900)},not_supported,${ago(800)},false,N/A,N/A,false,N/A,N/A`, // 루트 제외
    `alice,${ago(500)},true,${ago(5)},true,${ago(200)},${ago(3)},false,N/A,N/A`, // 키 사용 기간 200일
    `bob,${ago(300)},true,no_information,false,N/A,N/A,false,N/A,N/A`, // 콘솔 미사용 → 생성 후 300일
    `carol,${ago(100)},false,N/A,true,${ago(120)},N/A,false,N/A,N/A`, // 키 사용 이력 없음 → 교체 후 120일
    `dave,${ago(900)},false,N/A,false,${ago(900)},${ago(900)},false,N/A,N/A`, // 비활성 키는 제외
  ];
  const iam = fake({
    GenerateCredentialReportCommand: () => ({ State: 'COMPLETE' }),
    GetCredentialReportCommand: () => ({ Content: Buffer.from([header, ...rows].join('\n')) }),
  });
  const obs = await collectCredentialAges(iam, async () => {}, now);
  assert.equal(val(obs, 'tech.unused_credential_max_days'), 300);
  assert.equal(val(obs, 'tech.iam_access_key_max_age_days'), 200);
});

test('AWS EC2: 민감 포트 인터넷 개방 판정 및 사용 중인 보안그룹만 점검', async () => {
  const world = { IpRanges: [{ CidrIp: '0.0.0.0/0' }] };
  assert.deepEqual(exposedSensitivePorts([{ IpProtocol: 'tcp', FromPort: 443, ToPort: 443, ...world }]), []);
  assert.deepEqual(exposedSensitivePorts([{ IpProtocol: 'tcp', FromPort: 22, ToPort: 22, ...world }]), [22]);
  assert.deepEqual(exposedSensitivePorts([{ IpProtocol: 'tcp', FromPort: 0, ToPort: 65535, Ipv6Ranges: [{ CidrIpv6: '::/0' }] }]).includes(3306), true);
  assert.equal(exposedSensitivePorts([{ IpProtocol: '-1', ...world }]).length > 5, true);
  assert.deepEqual(exposedSensitivePorts([{ IpProtocol: 'tcp', FromPort: 22, ToPort: 22, IpRanges: [{ CidrIp: '10.0.0.0/8' }] }]), []);
  assert.deepEqual(exposedSensitivePorts([{ IpProtocol: 'udp', FromPort: 22, ToPort: 22, ...world }]), []);

  const mk = (groups: unknown[]) =>
    fake({
      DescribeNetworkInterfacesCommand: () => ({ NetworkInterfaces: [{ Groups: [{ GroupId: 'sg-used' }] }] }),
      DescribeSecurityGroupsCommand: () => ({ SecurityGroups: groups }),
    });
  const open22 = [{ IpProtocol: 'tcp', FromPort: 22, ToPort: 22, ...world }];
  // 미사용 보안그룹(sg-unused)의 개방은 무시
  assert.equal(val(await collectOpenAdminPorts(mk([{ GroupId: 'sg-unused', IpPermissions: open22 }])), 'tech.admin_ports_restricted'), true);
  assert.equal(val(await collectOpenAdminPorts(mk([{ GroupId: 'sg-used', IpPermissions: open22 }])), 'tech.admin_ports_restricted'), false);
});

test('AWS 저장 암호화 / KMS 키 교체 / GuardDuty', async () => {
  const mkEnc = (vols: unknown[], dbs: unknown[]) => [
    fake({ GetEbsEncryptionByDefaultCommand: () => ({ EbsEncryptionByDefault: true }), DescribeVolumesCommand: () => ({ Volumes: vols }) }),
    fake({ DescribeDBInstancesCommand: () => ({ DBInstances: dbs }) }),
  ] as const;
  assert.equal(val(await collectStorageEncryption(...mkEnc([{ Encrypted: true }], [{ StorageEncrypted: true }])), 'tech.cloud_volumes_encrypted'), true);
  assert.equal(val(await collectStorageEncryption(...mkEnc([{ Encrypted: true }, { Encrypted: false }], [])), 'tech.cloud_volumes_encrypted'), false);
  assert.equal(val(await collectStorageEncryption(...mkEnc([], [{ StorageEncrypted: false }])), 'tech.cloud_volumes_encrypted'), false);

  const meta: Record<string, unknown> = {
    a: { KeyManager: 'CUSTOMER', KeyState: 'Enabled', KeySpec: 'SYMMETRIC_DEFAULT', KeyUsage: 'ENCRYPT_DECRYPT', Origin: 'AWS_KMS' },
    b: { KeyManager: 'AWS', KeyState: 'Enabled', KeySpec: 'SYMMETRIC_DEFAULT', KeyUsage: 'ENCRYPT_DECRYPT' }, // AWS 관리형 제외
    c: { KeyManager: 'CUSTOMER', KeyState: 'Disabled', KeySpec: 'SYMMETRIC_DEFAULT', KeyUsage: 'ENCRYPT_DECRYPT' }, // 비활성 제외
    d: { KeyManager: 'CUSTOMER', KeyState: 'Enabled', KeySpec: 'RSA_2048', KeyUsage: 'SIGN_VERIFY' }, // 교체 불가 키 제외
  };
  const kms = (rotating: boolean) =>
    fake({
      ListKeysCommand: () => ({ Keys: Object.keys(meta).map((KeyId) => ({ KeyId })), Truncated: false }),
      DescribeKeyCommand: (i) => ({ KeyMetadata: meta[i.KeyId] }),
      GetKeyRotationStatusCommand: () => ({ KeyRotationEnabled: rotating }),
    });
  assert.equal(val(await collectKmsRotation(kms(true)), 'tech.kms_key_rotation_enabled'), true);
  assert.equal(val(await collectKmsRotation(kms(false)), 'tech.kms_key_rotation_enabled'), false);
  const none = fake({ ListKeysCommand: () => ({ Keys: [], Truncated: false }) });
  assert.equal(val(await collectKmsRotation(none), 'tech.kms_key_rotation_enabled'), true);

  const gd = (status: string | null) =>
    fake({
      ListDetectorsCommand: () => ({ DetectorIds: status ? ['d1'] : [] }),
      GetDetectorCommand: () => ({ Status: status }),
    });
  assert.equal(val(await collectThreatDetection(gd('ENABLED')), 'tech.threat_detection_enabled'), true);
  assert.equal(val(await collectThreatDetection(gd('DISABLED')), 'tech.threat_detection_enabled'), false);
  assert.equal(val(await collectThreatDetection(gd(null)), 'tech.threat_detection_enabled'), false);
});

test('Host: sshd_config(Include·Match 처리) 와 ufw 방화벽', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ap-ssh-'));
  try {
    fs.mkdirSync(path.join(dir, 'sshd_config.d'));
    const main = path.join(dir, 'sshd_config');
    // Include 가 먼저 오면 conf.d 의 값이 우선 (OpenSSH는 처음 만난 값 사용)
    fs.writeFileSync(main, 'Include sshd_config.d/*.conf\nPermitRootLogin yes\nMatch User bob\n  PermitRootLogin no\n');
    fs.writeFileSync(path.join(dir, 'sshd_config.d', '10-harden.conf'), 'PermitRootLogin no\n');
    assert.equal(sshdOption(main, 'PermitRootLogin'), 'no');

    // 첫 지시어가 우선, Match 블록 안의 값은 무시
    fs.writeFileSync(main, 'PermitRootLogin yes\nPermitRootLogin no\n');
    assert.equal(sshdOption(main, 'PermitRootLogin'), 'yes');
    fs.writeFileSync(main, 'Port 22\nMatch Address 10.0.0.0/8\n  PermitRootLogin no\n');
    assert.equal(sshdOption(main, 'PermitRootLogin'), undefined);
    fs.writeFileSync(main, 'PermitRootLogin   NO  # comment\n');
    assert.equal(sshdOption(main, 'PermitRootLogin'), 'no');

    if (os.platform() === 'linux') {
      assert.equal(collectSshRootLogin(main)[0].value, true);
      fs.writeFileSync(main, 'Port 22\n');
      assert.equal(collectSshRootLogin(main)[0].value, false); // 지시어 없음 = 기본값(prohibit-password) ≠ no
    }

    if (os.platform() === 'linux') {
      const ufw = path.join(dir, 'ufw.conf');
      fs.writeFileSync(ufw, 'ENABLED=yes\n');
      assert.equal((await collectFirewall(ufw))[0].value, true);
      fs.writeFileSync(ufw, 'ENABLED=no\n');
      // firewall-cmd 가 없는 환경에서는 ufw 설정만으로 판정 (firewalld 가 실행 중이면 true 일 수 있음)
      const r = (await collectFirewall(ufw))[0].value;
      assert.equal(typeof r, 'boolean');
    } else {
      assert.throws(() => collectSshRootLogin(main), (e) => e instanceof CollectorSkip && e.code === 'UNSUPPORTED_PLATFORM');
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---- DB·IdP 팩트 파일 수집기 ----
import { collectFromFactsFile, DBIDP_COLLECTOR_SPECS } from '../src/collectors/factsFile.js';
import fsSync from 'node:fs';
import osSync from 'node:os';
import pathSync from 'node:path';

test('DB·IdP 팩트 파일: 허용 키만 보고, 오래된/잘못된 파일은 추측 없이 건너뜀', () => {
  const dir = fsSync.mkdtempSync(pathSync.join(osSync.tmpdir(), 'ap-facts-'));
  const spec = DBIDP_COLLECTOR_SPECS.find((s) => s.name === 'db_audit_log')!;
  const file = pathSync.join(dir, 'audit.json');
  const now = new Date('2026-06-10T00:00:00Z');
  const write = (o: unknown) => fsSync.writeFileSync(file, JSON.stringify(o));
  const prev = process.env[spec.envVar];
  process.env[spec.envVar] = file;
  try {
    write({ observedAt: '2026-06-09T12:00:00Z', target: 'postgres://db1', facts: {
      'tech.access_log_retention_days': 730, 'tech.access_log_monthly_audit_enabled': true, 'tech.admin_mfa_enabled': true } });
    const obs = collectFromFactsFile(spec, now);
    assert.deepEqual(obs.map((o) => o.factKey).sort(), ['tech.access_log_monthly_audit_enabled', 'tech.access_log_retention_days']);

    write({ observedAt: '2026-05-01T00:00:00Z', facts: { 'tech.access_log_retention_days': 730 } });
    assert.throws(() => collectFromFactsFile(spec, now), { code: 'FACTS_FILE_STALE' });
    write({ facts: { 'tech.access_log_retention_days': 730 } });
    assert.throws(() => collectFromFactsFile(spec, now), { code: 'FACTS_FILE_NO_OBSERVED_AT' });
    write({ observedAt: '2026-06-09T12:00:00Z', facts: { 'tech.access_log_retention_days': '730' } });
    assert.throws(() => collectFromFactsFile(spec, now), { code: 'FACT_TYPE_INVALID' });
    write({ observedAt: '2026-06-09T12:00:00Z', facts: { 'tech.unknown': 1 } });
    assert.throws(() => collectFromFactsFile(spec, now), { code: 'FACTS_FILE_EMPTY' });
    fsSync.rmSync(file);
    assert.throws(() => collectFromFactsFile(spec, now), { code: 'FACTS_FILE_MISSING' });
    delete process.env[spec.envVar];
    assert.throws(() => collectFromFactsFile(spec, now), { code: 'FACTS_FILE_NOT_CONFIGURED' });
  } finally {
    if (prev === undefined) delete process.env[spec.envVar]; else process.env[spec.envVar] = prev;
    fsSync.rmSync(dir, { recursive: true, force: true });
  }
});

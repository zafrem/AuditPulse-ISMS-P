import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { clampInt, CollectorSkip, type AgentObservationInput, type Collector } from '../collect.js';

const execFileAsync = promisify(execFile);
const DAY_MS = 86400000;

function readIfExists(file: string): string | null {
  try {
    return fs.readFileSync(file, 'utf-8');
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return null;
    throw err;
  }
}

// ---------------------------------------------------------------------------
// 비밀번호 정책 (Linux PAM pwquality)
// ---------------------------------------------------------------------------

export interface PwQuality {
  minLength: number;
  requiredClasses: number;
}

/**
 * pwquality.conf 파싱.
 * - 필수 문자 종류: minclass 가 있으면 그 값, 없으면 dcredit/ucredit/lcredit/ocredit 중 음수(필수 의미)인 개수
 * - minlen 미지정 시 pwquality 기본값(8)
 */
export function parsePwQuality(content: string): PwQuality {
  const kv = new Map<string, number>();
  for (const line of content.split(/\r?\n/)) {
    const m = /^\s*([a-z]+)\s*=\s*(-?\d+)\s*(?:#.*)?$/.exec(line);
    if (m) kv.set(m[1], Number(m[2]));
  }
  const minLength = kv.get('minlen') ?? 8;
  const minclass = kv.get('minclass');
  const negatives = ['dcredit', 'ucredit', 'lcredit', 'ocredit'].filter((k) => (kv.get(k) ?? 0) < 0).length;
  return { minLength, requiredClasses: minclass !== undefined && minclass > 0 ? minclass : negatives };
}

export function collectPasswordPolicy(file = '/etc/security/pwquality.conf'): AgentObservationInput[] {
  if (os.platform() !== 'linux') throw new CollectorSkip('UNSUPPORTED_PLATFORM');
  const content = readIfExists(file);
  if (content === null) throw new CollectorSkip('PWQUALITY_NOT_FOUND');
  const pw = parsePwQuality(content);
  const snapshot = { file, minlen: pw.minLength, requiredClasses: pw.requiredClasses };
  return [
    {
      factKey: 'tech.password_min_length',
      collectorName: 'host_pam',
      targetResource: file,
      value: clampInt(pw.minLength, 4, 64),
      valueKind: 'int',
      rawSnapshotForHash: snapshot,
    },
    {
      factKey: 'tech.password_complexity_types',
      collectorName: 'host_pam',
      targetResource: file,
      value: clampInt(pw.requiredClasses, 1, 4),
      valueKind: 'int',
      rawSnapshotForHash: snapshot,
    },
  ];
}

// ---------------------------------------------------------------------------
// 웹서버 TLS 최소 버전 (nginx / Apache)
// ---------------------------------------------------------------------------

type Tier = 'TLS_1_0' | 'TLS_1_2' | 'TLS_1_3';
const RANK: Record<Tier, number> = { TLS_1_0: 1, TLS_1_2: 2, TLS_1_3: 3 };

function tierOfProtocol(proto: string): Tier | null {
  switch (proto.toLowerCase()) {
    case 'sslv2':
    case 'sslv3':
    case 'tlsv1':
    case 'tlsv1.0':
    case 'tlsv1.1':
      return 'TLS_1_0'; // 스키마상 TLS 1.0/1.1은 동일 등급(취약)
    case 'tlsv1.2':
      return 'TLS_1_2';
    case 'tlsv1.3':
      return 'TLS_1_3';
    default:
      return null;
  }
}

function weakest(tiers: Tier[]): Tier | null {
  return tiers.length === 0 ? null : tiers.reduce((a, b) => (RANK[a] <= RANK[b] ? a : b));
}

/** nginx: 모든 `ssl_protocols a b c;` 지시어에서 활성화된 가장 낮은 프로토콜 */
export function minTlsFromNginx(configs: string[]): Tier | null {
  const tiers: Tier[] = [];
  for (const conf of configs) {
    for (const m of conf.replace(/#.*$/gm, '').matchAll(/\bssl_protocols\s+([^;]+);/g)) {
      const lowest = weakest(m[1].trim().split(/\s+/).map(tierOfProtocol).filter((t): t is Tier => t !== null));
      if (lowest) tiers.push(lowest);
    }
  }
  return weakest(tiers);
}

/** Apache: `SSLProtocol all -SSLv3 -TLSv1 ...` 의 가감 규칙을 적용한 뒤 가장 낮은 활성 프로토콜 */
export function minTlsFromApache(configs: string[]): Tier | null {
  const ALL = ['SSLv3', 'TLSv1', 'TLSv1.1', 'TLSv1.2', 'TLSv1.3'];
  const tiers: Tier[] = [];
  for (const conf of configs) {
    for (const m of conf.replace(/#.*$/gm, '').matchAll(/^\s*SSLProtocol\s+(.+)$/gim)) {
      let enabled = new Set<string>();
      for (const tok of m[1].trim().split(/\s+/)) {
        const sign = tok[0] === '-' || tok[0] === '+' ? tok[0] : '';
        const name = sign ? tok.slice(1) : tok;
        const targets = name.toLowerCase() === 'all' ? ALL : ALL.filter((p) => p.toLowerCase() === name.toLowerCase());
        if (sign === '-') targets.forEach((t) => enabled.delete(t));
        else {
          if (!sign) enabled = new Set(); // 부호 없는 토큰은 목록을 처음부터 지정
          targets.forEach((t) => enabled.add(t));
        }
      }
      const lowest = weakest(Array.from(enabled).map(tierOfProtocol).filter((t): t is Tier => t !== null));
      if (lowest) tiers.push(lowest);
    }
  }
  return weakest(tiers);
}

function readConfTree(dir: string, depth = 0): string[] {
  if (depth > 3 || !fs.existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...readConfTree(full, depth + 1));
    else if (/\.conf$/i.test(entry.name)) {
      try {
        out.push(fs.readFileSync(full, 'utf-8'));
      } catch {
        // 읽기 권한 없는 파일은 건너뜀 (모두 못 읽으면 아래에서 판단 불가 처리)
      }
    }
  }
  return out;
}

export function collectWebTls(roots = { nginx: '/etc/nginx', apache: ['/etc/apache2', '/etc/httpd'] }): AgentObservationInput[] {
  const nginx = readConfTree(roots.nginx);
  const apache = roots.apache.flatMap((d) => readConfTree(d));
  if (nginx.length === 0 && apache.length === 0) throw new CollectorSkip('WEBSERVER_CONFIG_NOT_FOUND');

  const found = [minTlsFromNginx(nginx), minTlsFromApache(apache)].filter((t): t is Tier => t !== null);
  // 지시어가 없으면 서버 기본값에 의존하므로 추측하지 않는다.
  if (found.length === 0) throw new CollectorSkip('TLS_PROTOCOLS_UNSPECIFIED');
  const value = weakest(found)!;
  return [
    {
      factKey: 'tech.tls_min_version',
      collectorName: 'host_tls',
      targetResource: nginx.length > 0 ? `nginx://${roots.nginx}` : `apache://${roots.apache.join(',')}`,
      value,
      valueKind: 'enum',
      rawSnapshotForHash: { nginxFiles: nginx.length, apacheFiles: apache.length, minTls: value },
    },
  ];
}

// ---------------------------------------------------------------------------
// 악성코드 방지 (ClamAV 시그니처 갱신 또는 운영자 지정 점검 명령)
// ---------------------------------------------------------------------------

const CLAMAV_DB_DIRS = ['/var/lib/clamav', '/var/db/clamav'];
const CLAMAV_MAX_SIGNATURE_AGE_DAYS = 3;

export async function collectAntimalware(
  opts: { command?: string; clamDirs?: string[]; now?: Date } = {},
): Promise<AgentObservationInput[]> {
  const now = opts.now ?? new Date();
  const host = os.hostname();

  // 1) 운영자 지정 명령: 종료 코드 0이면 "최신 상태+실시간 감시 정상" (EDR 제품별 점검 스크립트 연동용)
  const command = opts.command ?? process.env.AGENT_ANTIMALWARE_CHECK_CMD;
  if (command) {
    let ok = true;
    try {
      await execFileAsync('/bin/sh', ['-c', command], { timeout: 30_000 });
    } catch {
      ok = false;
    }
    return [
      {
        factKey: 'tech.antimalware_auto_update',
        collectorName: 'host_edr',
        targetResource: `edr://${host}/custom-check`,
        value: ok,
        valueKind: 'bool',
        rawSnapshotForHash: { host, mode: 'custom-command', ok },
      },
    ];
  }

  // 2) ClamAV 시그니처 DB의 최신성
  const dirs = opts.clamDirs ?? CLAMAV_DB_DIRS;
  for (const dir of dirs) {
    if (!fs.existsSync(dir)) continue;
    const dbs = fs.readdirSync(dir).filter((f) => /\.(cvd|cld)$/i.test(f));
    if (dbs.length === 0) continue;
    const newest = Math.max(...dbs.map((f) => fs.statSync(path.join(dir, f)).mtimeMs));
    const ageDays = Math.floor((now.getTime() - newest) / DAY_MS);
    const ok = ageDays <= CLAMAV_MAX_SIGNATURE_AGE_DAYS;
    return [
      {
        factKey: 'tech.antimalware_auto_update',
        collectorName: 'host_edr',
        targetResource: `clamav://${host}`,
        value: ok,
        valueKind: 'bool',
        rawSnapshotForHash: { host, engine: 'clamav', signatureAgeDays: ageDays, maxAllowedDays: CLAMAV_MAX_SIGNATURE_AGE_DAYS },
      },
    ];
  }
  throw new CollectorSkip('NO_ANTIMALWARE_DETECTED');
}

// ---------------------------------------------------------------------------
// 취약점 점검 / 백업 복구 테스트: 스캐너·백업 도구가 남기는 결과 파일의 시각 기준
// ---------------------------------------------------------------------------

/** JSON 파일의 시각 필드(ISO) 또는, 없으면 파일 수정 시각으로부터 경과 일수를 계산한다. */
export function daysSinceReport(file: string, field: string, now = new Date()): number {
  const content = readIfExists(file);
  if (content === null) throw new CollectorSkip('REPORT_FILE_NOT_FOUND');
  let ts: number | null = null;
  try {
    const parsed = JSON.parse(content) as Record<string, unknown>;
    const raw = parsed[field];
    if (typeof raw === 'string' && !Number.isNaN(Date.parse(raw))) ts = Date.parse(raw);
  } catch {
    // JSON이 아니면 파일 mtime 사용
  }
  if (ts === null) ts = fs.statSync(file).mtimeMs;
  return Math.max(0, Math.floor((now.getTime() - ts) / DAY_MS));
}

export function collectVulnScan(now = new Date()): AgentObservationInput[] {
  const file = process.env.AGENT_VULN_SCAN_REPORT_PATH;
  if (!file) throw new CollectorSkip('VULN_SCAN_REPORT_NOT_CONFIGURED');
  const days = daysSinceReport(file, 'scannedAt', now);
  return [
    {
      factKey: 'tech.vulnerability_scan_interval_days',
      collectorName: 'host_vuln_scan',
      targetResource: `scanner-report://${os.hostname()}`,
      // 마지막 점검 이후 경과 일수(최소 1): 실제 점검 주기의 상한 추정치
      value: clampInt(days, 1, 1095),
      valueKind: 'int',
      rawSnapshotForHash: { daysSinceLastScan: days },
    },
  ];
}

export function collectBackupRestore(now = new Date()): AgentObservationInput[] {
  const file = process.env.AGENT_BACKUP_RESTORE_REPORT_PATH;
  if (!file) throw new CollectorSkip('BACKUP_REPORT_NOT_CONFIGURED');
  const days = daysSinceReport(file, 'restoredAt', now);
  return [
    {
      factKey: 'tech.backup_recovery_tested_within_days',
      collectorName: 'host_backup',
      targetResource: `backup-report://${os.hostname()}`,
      value: clampInt(days, 0, 1095),
      valueKind: 'int',
      rawSnapshotForHash: { daysSinceLastRestoreTest: days },
    },
  ];
}


// ---------------------------------------------------------------------------
// SSH root 직접 로그인 (sshd_config)
// ---------------------------------------------------------------------------

/** 간단한 glob: 마지막 경로 요소의 `*`, `?` 만 지원 (sshd_config.d/*.conf 용도) */
function expandIncludeGlob(pattern: string, baseDir: string): string[] {
  const full = path.isAbsolute(pattern) ? pattern : path.join(baseDir, pattern);
  const dir = path.dirname(full);
  const base = path.basename(full);
  if (!/[*?]/.test(base)) return fs.existsSync(full) ? [full] : [];
  if (!fs.existsSync(dir)) return [];
  const re = new RegExp(`^${base.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`);
  return fs
    .readdirSync(dir)
    .filter((f) => re.test(f))
    .sort()
    .map((f) => path.join(dir, f));
}

/**
 * sshd 옵션의 유효값. OpenSSH는 처음 만난 값을 사용하며 Include 는 해당 위치에서 확장된다.
 * Match 블록 이후는 조건부 설정이므로 전역 값 판단에서 제외한다. 지시어가 없으면 undefined.
 */
export function sshdOption(mainFile: string, option: string, depth = 0): string | undefined {
  if (depth > 5) return undefined;
  const content = readIfExists(mainFile);
  if (content === null) return undefined;
  const baseDir = path.dirname(mainFile);
  const want = option.toLowerCase();
  for (const raw of content.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, '').trim();
    if (!line) continue;
    const [key, ...rest] = line.split(/\s+/);
    const k = key.toLowerCase();
    if (k === 'match') return undefined;
    if (k === 'include') {
      for (const pattern of rest) {
        for (const file of expandIncludeGlob(pattern, baseDir)) {
          const hit = sshdOption(file, option, depth + 1);
          if (hit !== undefined) return hit;
        }
      }
      continue;
    }
    if (k === want) return rest.join(' ').replace(/^=\s*/, '').toLowerCase();
  }
  return undefined;
}

export function collectSshRootLogin(file = '/etc/ssh/sshd_config'): AgentObservationInput[] {
  if (os.platform() !== 'linux') throw new CollectorSkip('UNSUPPORTED_PLATFORM');
  if (!fs.existsSync(file)) throw new CollectorSkip('SSHD_CONFIG_NOT_FOUND');
  const value = sshdOption(file, 'PermitRootLogin');
  return [
    {
      factKey: 'tech.ssh_root_login_disabled',
      collectorName: 'host_ssh',
      targetResource: file,
      // 지시어가 없으면 OpenSSH 기본값(prohibit-password: 키 인증 root 허용)이므로 "no"가 아니다.
      value: value === 'no',
      valueKind: 'bool',
      rawSnapshotForHash: { permitRootLogin: value ?? '(default)' },
    },
  ];
}

// ---------------------------------------------------------------------------
// 시각 동기화 / 호스트 방화벽
// ---------------------------------------------------------------------------

async function tryExec(cmd: string, args: string[]): Promise<{ found: boolean; ok: boolean; stdout: string }> {
  try {
    const { stdout } = await execFileAsync(cmd, args, { timeout: 10_000 });
    return { found: true, ok: true, stdout: stdout.trim() };
  } catch (err) {
    const e = err as NodeJS.ErrnoException & { stdout?: string };
    if (e.code === 'ENOENT') return { found: false, ok: false, stdout: '' };
    return { found: true, ok: false, stdout: String(e.stdout ?? '').trim() };
  }
}

export async function collectTimeSync(): Promise<AgentObservationInput[]> {
  if (os.platform() !== 'linux') throw new CollectorSkip('UNSUPPORTED_PLATFORM');
  const r = await tryExec('timedatectl', ['show', '-p', 'NTPSynchronized', '--value']);
  if (!r.found) throw new CollectorSkip('TIMEDATECTL_NOT_FOUND');
  if (!r.ok) throw new CollectorSkip('TIMEDATECTL_FAILED');
  return [
    {
      factKey: 'tech.time_sync_enabled',
      collectorName: 'host_time',
      targetResource: `time://${os.hostname()}`,
      value: r.stdout === 'yes',
      valueKind: 'bool',
      rawSnapshotForHash: { ntpSynchronized: r.stdout },
    },
  ];
}

export async function collectFirewall(ufwConf = '/etc/ufw/ufw.conf'): Promise<AgentObservationInput[]> {
  if (os.platform() !== 'linux') throw new CollectorSkip('UNSUPPORTED_PLATFORM');
  const fw = await tryExec('firewall-cmd', ['--state']);
  const ufwContent = readIfExists(ufwConf);
  if (!fw.found && ufwContent === null) throw new CollectorSkip('NO_FIREWALL_TOOL_DETECTED');

  const firewalld = fw.found && fw.ok && fw.stdout === 'running';
  const ufw = ufwContent !== null && /^\s*ENABLED\s*=\s*yes\s*$/im.test(ufwContent);
  return [
    {
      factKey: 'tech.host_firewall_enabled',
      collectorName: 'host_firewall',
      targetResource: `firewall://${os.hostname()}`,
      value: firewalld || ufw,
      valueKind: 'bool',
      rawSnapshotForHash: { firewalldRunning: firewalld, ufwEnabled: ufw },
    },
  ];
}

export function hostCollectors(): Collector[] {
  return [
    { name: 'host_pam', run: () => collectPasswordPolicy() },
    { name: 'host_tls', run: () => collectWebTls() },
    { name: 'host_edr', run: () => collectAntimalware() },
    { name: 'host_vuln_scan', run: () => collectVulnScan() },
    { name: 'host_backup', run: () => collectBackupRestore() },
    { name: 'host_ssh', run: () => collectSshRootLogin() },
    { name: 'host_time', run: () => collectTimeSync() },
    { name: 'host_firewall', run: () => collectFirewall() },
  ];
}

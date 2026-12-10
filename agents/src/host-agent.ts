import fs from 'node:fs';
import os from 'node:os';
import { runCollectorAgent, type AgentDefinition } from './baseAgent.js';
import { hostCollectors } from './collectors/host.js';
import { isDemoMode } from './collect.js';

function inspectLocalPasswordPolicy(): { minLength: number; complexityTypes: number; sourceFile: string } {
  try {
    if (fs.existsSync('/etc/security/pwquality.conf')) {
      const content = fs.readFileSync('/etc/security/pwquality.conf', 'utf-8');
      const m = content.match(/^\s*minlen\s*=\s*(\d+)/m);
      const minLength = m ? parseInt(m[1], 10) : 10;
      return { minLength, complexityTypes: 3, sourceFile: '/etc/security/pwquality.conf' };
    }
  } catch {
    // 읽기 권한이 없는 경우 안전한 기본 프로파일 사용
  }
  return { minLength: 10, complexityTypes: 3, sourceFile: `${os.platform()}-local-policy` };
}

/** 데모/시연 전용: 고정값(및 --drift 시 취약 상태)을 보고한다. 실제 환경 점검이 아니다. */
export function createHostDemoDefinition(drift = false): AgentDefinition {
  const host = os.hostname();
  const agentType = os.platform() === 'darwin' ? 'AGENT_TYPE_HOST_MACOS' : 'AGENT_TYPE_HOST_LINUX';

  return {
    hostIdentifier: `app-host-${host}`,
    displayName: `Host Agent (${host})`,
    agentType,
    networkZone: 'NETWORK_ZONE_INTERNAL_APP',
    capabilities: ['host_pam', 'host_tls', 'host_edr', 'host_vuln_scan', 'host_backup'],
    labels: {
      env: 'prod',
      role: 'was-server',
      platform: os.platform(),
    },
    collectors: [
      {
        name: 'demo',
        run: () => {
      const pw = inspectLocalPasswordPolicy();
      const tlsVersion = drift ? 'TLS_1_0' : 'TLS_1_2';
      const antimalwareUpToDate = !drift;

      return [
        {
          factKey: 'tech.password_min_length',
          collectorName: 'host_pam',
          targetResource: pw.sourceFile,
          value: pw.minLength,
          valueKind: 'int',
          rawSnapshotForHash: pw,
        },
        {
          factKey: 'tech.password_complexity_types',
          collectorName: 'host_pam',
          targetResource: pw.sourceFile,
          value: pw.complexityTypes,
          valueKind: 'int',
          rawSnapshotForHash: pw,
        },
        {
          factKey: 'tech.tls_min_version',
          collectorName: 'host_tls',
          targetResource: 'nginx:///etc/nginx/conf.d/ssl.conf',
          value: tlsVersion,
          valueKind: 'enum',
          rawSnapshotForHash: { host, sslProtocols: tlsVersion },
        },
        {
          factKey: 'tech.antimalware_auto_update',
          collectorName: 'host_edr',
          targetResource: `edr://${host}/realtime-guard`,
          value: antimalwareUpToDate,
          valueKind: 'bool',
          rawSnapshotForHash: { host, edrStatus: antimalwareUpToDate ? 'UP_TO_DATE' : 'OUTDATED' },
        },
        {
          factKey: 'tech.vulnerability_scan_interval_days',
          collectorName: 'host_vuln_scan',
          targetResource: `scanner://${host}/cve-schedule`,
          value: 180,
          valueKind: 'int',
          rawSnapshotForHash: { host, lastScanDaysAgo: 42, scheduleDays: 180 },
        },
        {
          factKey: 'tech.backup_recovery_tested_within_days',
          collectorName: 'host_backup',
          targetResource: `backup://${host}/restore-drill`,
          value: 60,
          valueKind: 'int',
          rawSnapshotForHash: { host, lastRestoreVerifiedDaysAgo: 60 },
        },
      ];
        },
      },
    ],
  };
}

/** 실수집 Host 에이전트: 로컬 PAM/웹서버 설정, 백신 상태, 점검 결과 파일을 읽는다. 판단 불가 항목은 보고하지 않는다. */
export function createHostAgentDefinition(): AgentDefinition {
  const host = os.hostname();
  const agentType = os.platform() === 'darwin' ? 'AGENT_TYPE_HOST_MACOS' : 'AGENT_TYPE_HOST_LINUX';
  return {
    hostIdentifier: process.env.AGENT_HOST_ID ?? `app-host-${host}`,
    displayName: `Host Agent (${host})`,
    agentType,
    networkZone: process.env.AGENT_NETWORK_ZONE ?? 'NETWORK_ZONE_INTERNAL_APP',
    capabilities: ['host_pam', 'host_tls', 'host_edr', 'host_vuln_scan', 'host_backup', 'host_ssh', 'host_time', 'host_firewall'],
    labels: { platform: os.platform(), mode: 'live' },
    collectors: hostCollectors(),
  };
}

const isMain = import.meta.url === `file://${process.argv[1]}`;
if (isMain) {
  const drift = process.argv.includes('--drift') || process.env.AGENT_DRIFT === 'true';
  runCollectorAgent(isDemoMode() ? createHostDemoDefinition(drift) : createHostAgentDefinition()).catch((err) => {
    console.error('[Host Agent] 실행 실패:', err);
    process.exit(1);
  });
}

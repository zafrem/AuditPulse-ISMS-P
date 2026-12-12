import os from 'node:os';
import { pathToFileURL } from 'node:url';
import { runCollectorAgent } from './baseAgent.js';
import {
  createLogReceiverCollectors,
  EventSummaryStore,
  startLogReceiverServer,
} from './collectors/logReceiver.js';

/**
 * 초경량 로그/이벤트 수신 에이전트 (Webhook Push Receiver)
 * - Splunk/Snowflake 같은 중앙 Data Lake가 없는 환경에서 EDR·MDM·VPN·패치·SCM 솔루션이
 *   HTTP `POST /events`로 보낸 JSON 이벤트를 받아 메모리에서 소스별 준수 여부만 요약하고
 *   gRPC `ReportFacts`로 중앙 Agent Manager에 보고한다.
 * - 원문 로그·개인정보는 저장·전송하지 않고 해시된 기기 키와 집계 요약만 유지한다.
 */
export async function startReceiverAgent(options?: {
  host?: string;
  port?: number;
  windowHours?: number;
  authToken?: string;
  once?: boolean;
  address?: string;
  enrollmentToken?: string;
}) {
  const windowHours = options?.windowHours ?? Number(process.env.AGENT_RECEIVER_WINDOW_HOURS ?? 24);
  const store = new EventSummaryStore({ windowHours });
  const bound = await startLogReceiverServer(store, {
    host: options?.host,
    port: options?.port,
    authToken: options?.authToken,
  });

  const hostId = process.env.AGENT_RECEIVER_HOST_ID?.trim() || `receiver-${os.hostname()}`;
  console.log(
    `[Log Receiver Agent] HTTP 수신 대기 중 → http://${bound.host}:${bound.port}/events (헬스체크: /health, 윈도우=${windowHours}h)`,
  );

  const collectors = createLogReceiverCollectors(store, hostId);
  try {
    return await runCollectorAgent(
      {
        hostIdentifier: hostId,
        displayName: `Log Receiver (${os.hostname()})`,
        agentType: 'AGENT_TYPE_HOST_LINUX',
        networkZone: 'NETWORK_ZONE_MANAGEMENT',
        capabilities: [
          'tech.antimalware_auto_update',
          'tech.endpoint_encryption_and_mdm_enforced',
          'tech.remote_access_vpn_mfa_enforced',
          'tech.security_patch_management_enforced',
          'dev.source_code_access_and_secrets_protected',
        ],
        labels: {
          mode: 'push-webhook-receiver',
          listen: `${bound.host}:${bound.port}`,
        },
        collectors,
      },
      {
        once: options?.once,
        address: options?.address,
        enrollmentToken: options?.enrollmentToken,
      },
    );
  } finally {
    if (options?.once || process.argv.includes('--once')) {
      bound.server.close();
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  startReceiverAgent().catch((err) => {
    console.error('[Log Receiver Agent] 실행 실패:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
}

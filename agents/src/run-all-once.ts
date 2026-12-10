import { runCollectorAgent } from './baseAgent.js';
import { createCloudDemoDefinition } from './cloud-agent.js';
import { createHostDemoDefinition } from './host-agent.js';
import { createDbIdpDemoDefinition } from './db-idp-agent.js';

async function main() {
  const driftDb = process.argv.includes('--drift-db');
  const driftHost = process.argv.includes('--drift-host');
  const driftCloud = process.argv.includes('--drift-cloud');

  console.log('[AuditPulse Agents] 3개 분산 에이전트 일괄 Protobuf 수집 시작 (데모 데이터: 실제 환경 점검 아님)...');

  const results = await Promise.all([
    runCollectorAgent(createCloudDemoDefinition(driftCloud), { once: true }),
    runCollectorAgent(createHostDemoDefinition(driftHost), { once: true }),
    runCollectorAgent(createDbIdpDemoDefinition(driftDb), { once: true }),
  ]);

  console.log('\n[AuditPulse Agents] 3개 에이전트 수집 완료 요약:');
  for (const r of results) {
    console.log(
      ` - agentId=${r.agentId} | 수용=${r.acceptedCount}건 | 거부=${r.rejectedCount}건 | 평가ID=${r.evaluationRunId}`,
    );
  }
}

main().catch((err) => {
  console.error('[AuditPulse Agents] 실행 오류:', err);
  process.exit(1);
});

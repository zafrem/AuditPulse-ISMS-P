import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ExcelJS from 'exceljs';
import { AuditPulseStore } from '../src/db.js';
import { ContinuousMonitor } from '../src/scheduler.js';
import { syncActionItemsFromEvaluation } from '../src/engine/actions.js';
import { buildProvenance } from '../src/engine/provenance.js';
import {
  buildContinuousOpsReport,
  generateContinuousOpsExcel,
  generateContinuousOpsMarkdown,
} from '../src/reports/continuous.js';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('상시 점검 운영 리포트: Drift(이탈·개선), 개선과제 지연, 증적 만료 캘린더, 에이전트 건강도 및 Excel/MD 생성', async () => {
  const dir = makeTempDir('auditpulse-cont-rpt-');
  const store = new AuditPulseStore(dir);
  const monitor = new ContinuousMonitor(store);

  // 기준 평가 1회차
  const baseline = monitor.executeEvaluation('INITIAL', 'tester');

  // 현황 변경: 관리자 MFA 끄기(PASS→FAIL 이탈), 내부감사 완료(FAIL→PASS 개선) + 만료 임박 증적 추가
  const posture = store.getCurrentPosture();
  const now = new Date('2026-12-12T12:00:00Z');
  store.savePostureSnapshot({
    ...posture,
    id: 'posture-after',
    updatedAt: now.toISOString(),
    facts: {
      ...posture.facts,
      'tech.admin_mfa_enabled': {
        ...posture.facts['tech.admin_mfa_enabled'],
        value: false,
        updatedAt: now.toISOString(),
      },
      'tech.access_log_retention_days': {
        ...posture.facts['tech.access_log_retention_days'],
        value: 730,
        updatedAt: now.toISOString(),
      },
    },
    evidences: {
      ...posture.evidences,
      'admin.ciso_cpo_designated': {
        id: 'ev-expiring',
        factKey: 'admin.ciso_cpo_designated',
        fileName: 'ciso-appointment.pdf',
        documentType: 'POLICY',
        approvedDate: '2026-01-01', // 365일 주기 → 2027-01-01 만료 (D-20)
        renewalCycleDays: 365,
        owner: '보안팀',
        sha256: 'abc123',
        uploadedAt: now.toISOString(),
      },
      'admin.risk_assessment_completed': {
        id: 'ev-expired',
        factKey: 'admin.risk_assessment_completed',
        fileName: 'risk-2025.pdf',
        documentType: 'REPORT',
        approvedDate: '2025-11-01', // 365일 주기 → 이미 만료
        renewalCycleDays: 365,
        owner: '보안팀',
        sha256: 'def456',
        uploadedAt: now.toISOString(),
      },
    },
  });

  const latest = monitor.executeEvaluation('POSTURE_UPDATE', 'tester');
  syncActionItemsFromEvaluation(store, latest);

  // 개선 과제 중 1건을 기한 초과(Overdue)로 설정
  const actions = store.listActionItems();
  assert.ok(actions.length > 0);
  store.upsertActionItem({ ...actions[0], dueDate: '2026-11-01', assignee: '홍길동' });

  // 에이전트 2대(1 ONLINE + 1 DEGRADED with warning collector)
  store.upsertAgent({
    agentId: 'agt-online',
    hostIdentifier: 'aws-prod',
    displayName: 'AWS Prod',
    agentType: 'CLOUD_AWS',
    networkZone: 'CLOUD_VPC',
    agentVersion: '0.1.0',
    osName: 'linux',
    osVersion: '6.1',
    capabilities: ['tech.admin_mfa_enabled'],
    labels: {},
    registeredAt: now.toISOString(),
    lastHeartbeatAt: now.toISOString(),
    healthState: 'ONLINE',
    activePolicyVersion: 'v1',
    collectors: [{ collectorName: 'aws_iam_mfa', state: 'OK', lastCollectedAt: now.toISOString(), errorCode: '' }],
  });
  store.upsertAgent({
    agentId: 'agt-degraded',
    hostIdentifier: 'datahub-sf',
    displayName: 'Snowflake DataHub',
    agentType: 'DB_INSPECTOR',
    networkZone: 'MANAGEMENT',
    agentVersion: '0.1.0',
    osName: 'linux',
    osVersion: '6.1',
    capabilities: ['tech.access_log_retention_days'],
    labels: {},
    registeredAt: now.toISOString(),
    lastHeartbeatAt: now.toISOString(),
    healthState: 'DEGRADED',
    activePolicyVersion: 'v1',
    collectors: [
      {
        collectorName: 'sf_access_log_retention',
        state: 'WARNING',
        lastCollectedAt: now.toISOString(),
        errorCode: 'UPSTREAM_STALE',
      },
    ],
  });

  const report = buildContinuousOpsReport({
    periodDays: 30,
    now,
    latestRun: latest,
    baselineRun: baseline,
    trend: store.listEvaluationRuns(50),
    posture: store.getCurrentPosture(),
    agents: store.listAgents(),
    agentReports: store.listAgentReports(50),
    actions: store.listActionItems(),
    lawChanges: store.listLawChangeSets(20),
    proposals: store.getProposals(),
    auditChainValid: true,
    provenance: buildProvenance(store, latest),
  });

  // 1. Drift 감지 검증
  assert.ok(report.drift.regressed.some((d) => d.ruleId === 'RULE-TECH-001'));
  assert.ok(report.drift.improved.some((d) => d.ruleId === 'RULE-TECH-004A'));

  // 2. 에이전트 건강도 검증
  assert.equal(report.agentHealth.totalAgents, 2);
  assert.equal(report.agentHealth.onlineCount, 1);
  assert.equal(report.agentHealth.degradedCount, 1);
  assert.equal(report.readinessKpi.onlineAgentRate, 50);

  // 3. 개선 과제 기한 초과 검증
  assert.ok(report.actionSummary.overdueCount >= 1);
  assert.equal(report.actionSummary.urgentItems[0].overdue, true);

  // 4. 증적 만료 캘린더 검증
  assert.ok(report.evidenceCalendar.expiredCount >= 1);
  assert.ok(report.evidenceCalendar.expiringSoonCount >= 1);
  assert.ok(
    report.evidenceCalendar.items.some((e) => e.factKey === 'admin.risk_assessment_completed' && e.state === 'EXPIRED'),
  );
  assert.ok(
    report.evidenceCalendar.items.some((e) => e.factKey === 'admin.ciso_cpo_designated' && e.state === 'EXPIRING_SOON'),
  );

  // 5. Markdown 출력 검증
  const md = generateContinuousOpsMarkdown(report);
  assert.ok(md.includes('상시 점검 운영 리포트'));
  assert.ok(md.includes('신규 이탈 / 악화'));
  assert.ok(md.includes('ciso-appointment.pdf'));
  assert.ok(md.includes('UPSTREAM_STALE'));

  // 6. Excel(4개 시트) 출력 검증
  const xlsxBuf = await generateContinuousOpsExcel(report);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(xlsxBuf as unknown as ArrayBuffer);
  assert.equal(wb.worksheets.length, 4);
  assert.equal(wb.worksheets[0].name, '상시점검 운영 요약');
  assert.equal(wb.worksheets[1].name, '상태 변화(Drift)');
  assert.equal(wb.worksheets[2].name, '개선과제·증적만료');
  assert.equal(wb.worksheets[3].name, '에이전트·평가추이');

  fs.rmSync(dir, { recursive: true, force: true });
});

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as protoLoader from '@grpc/proto-loader';
import { AuditPulseStore } from '../src/db.js';
import { ContinuousMonitor } from '../src/scheduler.js';
import { AgentManagerCore } from '../src/agentManager.js';
import { PROTO_PATH } from '../src/paths.js';
import { createInitialPostureSnapshot, validatePosturePatch } from '../src/engine/schema.js';
import { INITIAL_RULES } from '../src/engine/rules.js';
import { runDeterministicEvaluation } from '../src/engine/evaluator.js';
import { parseStructuredConfig, runCloudConnectorMock } from '../src/engine/configParser.js';
import { INITIAL_LAW_BASELINES, loadLocalMarkdownLaws, readLawMarkdownContent, syncLawsAndProposeDraft } from '../src/engine/lawSync.js';
import { generatePdfReport } from '../src/reports/pdf.js';
import { generateCsvReport, generateExcelReport } from '../src/reports/excel.js';
import { generateJsonReport, generateMarkdownReport } from '../src/reports/text.js';

test('결정론적 평가: 5만 명 경계값에 따른 접속기록 2년(730일) vs 1년(365일) 자동 분기', () => {
  const fixedDate = new Date('2026-12-10T00:00:00Z');

  // Case A: 50,000명 이상 + 보관기간 729일 -> RULE-TECH-004A FAIL, 004B N/A
  const postureLarge = createInitialPostureSnapshot();
  postureLarge.facts['company.personal_info_records_count'].value = 50000;
  postureLarge.facts['company.processes_unique_id'].value = false;
  postureLarge.facts['company.processes_sensitive_info'].value = false;
  postureLarge.facts['tech.access_log_retention_days'].value = 729;

  const runLarge = runDeterministicEvaluation({
    posture: postureLarge,
    rules: INITIAL_RULES,
    trigger: 'MANUAL',
    rulesetVersion: 'test',
    lawBaselineVersion: 'test',
    previousComplianceRate: null,
    referenceDate: fixedDate,
  });

  assert.equal(runLarge.results.find((r) => r.ruleId === 'RULE-TECH-004A')?.status, 'FAIL');
  assert.equal(runLarge.results.find((r) => r.ruleId === 'RULE-TECH-004B')?.status, 'N/A');

  // Case B: 49,999명 + 고유식별/민감정보 미처리 + 보관기간 365일 -> 004A N/A, 004B PASS
  const postureSmall = createInitialPostureSnapshot();
  postureSmall.facts['company.personal_info_records_count'].value = 49999;
  postureSmall.facts['company.processes_unique_id'].value = false;
  postureSmall.facts['company.processes_sensitive_info'].value = false;
  postureSmall.facts['tech.access_log_retention_days'].value = 365;

  const runSmall = runDeterministicEvaluation({
    posture: postureSmall,
    rules: INITIAL_RULES,
    trigger: 'MANUAL',
    rulesetVersion: 'test',
    lawBaselineVersion: 'test',
    previousComplianceRate: null,
    referenceDate: fixedDate,
  });

  assert.equal(runSmall.results.find((r) => r.ruleId === 'RULE-TECH-004A')?.status, 'N/A');
  assert.equal(runSmall.results.find((r) => r.ruleId === 'RULE-TECH-004B')?.status, 'PASS');
});

test('결정론적 재현성: 동일 입력 5회 반복 평가 시 모든 항목 결과 100% 일치', () => {
  const fixedDate = new Date('2026-12-10T00:00:00Z');
  const posture = createInitialPostureSnapshot();

  const runs = Array.from({ length: 5 }, () =>
    runDeterministicEvaluation({
      posture,
      rules: INITIAL_RULES,
      trigger: 'MANUAL',
      rulesetVersion: '2026.1.0',
      lawBaselineVersion: '2026-Q4',
      previousComplianceRate: null,
      referenceDate: fixedDate,
    }),
  );

  for (let i = 1; i < runs.length; i += 1) {
    assert.deepEqual(runs[i].summary, runs[0].summary);
    assert.deepEqual(
      runs[i].results.map((r) => [r.ruleId, r.status, r.reason]),
      runs[0].results.map((r) => [r.ruleId, r.status, r.reason]),
    );
  }
});

test('정형 스키마 검증: 허용되지 않은 타입·범위·자유 텍스트 차단', () => {
  const { errors } = validatePosturePatch(
    {
      'tech.access_log_retention_days': -10,
      'tech.tls_min_version': 'FREE_TEXT_NOT_ALLOWED',
      'unknown.free_text_field': 'hello',
    },
    'WEB_FORM',
  );
  assert.equal(errors.length, 3);
});

test('설정 파일(JSON/YAML) 파서 및 클라우드 커넥터 자동 매핑', () => {
  const yamlText = `
companyName: 테스트기업
facts:
  tech.access_log_retention_days: 730
  tech.admin_mfa_enabled: true
`;
  const parsedYaml = parseStructuredConfig(yamlText, 'yaml');
  assert.equal(parsedYaml.errors.length, 0);
  assert.equal(parsedYaml.mappedCount, 2);
  assert.equal(parsedYaml.updates['tech.access_log_retention_days'].value, 730);

  const cloudRes = runCloudConnectorMock();
  assert.equal(cloudRes.errors.length, 0);
  assert.ok(cloudRes.mappedCount >= 10);
});

test('멀티포맷 리포트 5종(PDF, Excel, CSV, JSON, Markdown) 정상 생성 및 상호 일관성', async () => {
  const posture = createInitialPostureSnapshot();
  const evaluation = runDeterministicEvaluation({
    posture,
    rules: INITIAL_RULES,
    trigger: 'MANUAL',
    rulesetVersion: '2026.1.0',
    lawBaselineVersion: '2026-Q4',
    previousComplianceRate: null,
  });

  const pdfBuf = await generatePdfReport(evaluation, INITIAL_LAW_BASELINES);
  assert.ok(pdfBuf.length > 1000, 'PDF 크기가 유효해야 함');
  assert.equal(pdfBuf.subarray(0, 5).toString('utf-8'), '%PDF-');

  const xlsxBuf = await generateExcelReport(evaluation, INITIAL_LAW_BASELINES);
  assert.ok(xlsxBuf.length > 2000, 'XLSX 크기가 유효해야 함');
  assert.equal(xlsxBuf.subarray(0, 2).toString('utf-8'), 'PK'); // ZIP header

  const csv = generateCsvReport(evaluation);
  assert.ok(csv.startsWith('\uFEFF규칙ID,'));
  assert.ok(csv.includes('RULE-TECH-004A'));

  const json = JSON.parse(generateJsonReport(evaluation, INITIAL_LAW_BASELINES)) as {
    evaluation: { summary: { complianceRate: number } };
  };
  assert.equal(json.evaluation.summary.complianceRate, evaluation.summary.complianceRate);

  const md = generateMarkdownReport(evaluation, INITIAL_LAW_BASELINES);
  assert.ok(md.includes(`${evaluation.summary.complianceRate}%`));
  assert.ok(md.includes('면책 고지'));
});

test('통합 흐름: SQLite 저장소 + 상시 모니터 + 법령 개정 시뮬레이션 및 HITL 승인 반영', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'auditpulse-int-'));
  try {
    const store = new AuditPulseStore(tmpDir);
    const monitor = new ContinuousMonitor(store, 60);
    monitor.start();

    const initial = store.getLatestEvaluationRun();
    assert.ok(initial, '초기 평가 스냅샷이 자동 생성되어야 함');
    assert.ok(initial.summary.totalRules >= 20);

    // 법령 개정 시뮬레이션 -> PENDING 초안 생성 확인
    const syncRes = await syncLawsAndProposeDraft({
      existingBaselines: store.getLawBaselines(),
      activeRules: store.getAllRules(),
      simulateAmendment: true,
    });
    assert.equal(syncRes.detectedChanges, 1);
    assert.ok(syncRes.generatedProposal);
    assert.equal(syncRes.generatedProposal.status, 'PENDING');
    store.saveProposal(syncRes.generatedProposal);

    // 미승인 상태에서는 기존 규칙이 변경되지 않아야 함 (HITL 불변성)
    const beforeRule = store.getAllRules().find((r) => r.ruleId === 'RULE-TECH-010');
    assert.equal(
      (beforeRule?.evaluation.all?.[0] as { value: number }).value,
      365,
    );

    // 감사 로그 기록 확인
    const logs = store.getAuditLogs(20);
    assert.ok(logs.length >= 1);

    monitor.configure({ enabled: false });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('로컬 Markdown 법령 저장소(laws/*.md) 로드 및 본문 조회', () => {
  const localLaws = loadLocalMarkdownLaws();
  assert.equal(localLaws.length, 4);
  assert.ok(localLaws.every((l) => l.sourceMode === 'LOCAL_MARKDOWN'));
  const pipa = localLaws.find((l) => l.lawId === 'LAW-PIPA');
  assert.equal(pipa?.effectiveDate, '2026-09-11');

  const md = readLawMarkdownContent('LAW-SAFE');
  assert.ok(md?.content.includes('제2026-9호'));
});

test('Protobuf 스키마(auditpulse_agent.proto) 정합성 및 5개 RPC 정의 검증', () => {
  const pkgDef = protoLoader.loadSync(PROTO_PATH, {
    keepCase: true,
    longs: Number,
    enums: String,
    defaults: true,
    oneofs: true,
  });
  const svc = pkgDef['auditpulse.agent.v1.AgentManager'] as Record<string, unknown>;
  assert.ok(svc, 'auditpulse.agent.v1.AgentManager 서비스가 정의되어야 함');
  for (const rpc of ['RegisterAgent', 'Heartbeat', 'GetCollectionPolicy', 'ReportFacts', 'ControlStream']) {
    assert.ok(rpc in svc, `RPC ${rpc}가 존재해야 함`);
  }
});

test('Agent Manager + 3개 분산 에이전트 Protobuf 보고, SQLite 저장 및 보수적 집계(Worst-Case) 검증', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'auditpulse-agents-'));
  try {
    const store = new AuditPulseStore(tmpDir);
    const monitor = new ContinuousMonitor(store, 300);
    monitor.start();
    const manager = new AgentManagerCore(store, monitor, 'test-secret-token');

    // 1. 잘못된 토큰 차단
    assert.throws(() => {
      manager.handleRegisterAgent({
        enrollment_token: 'wrong-token',
        host_identifier: 'bad-host',
        display_name: 'Bad',
        agent_type: 'AGENT_TYPE_HOST_LINUX',
        network_zone: 'NETWORK_ZONE_DMZ',
        agent_version: '0.1.0',
        os_name: 'linux',
        os_version: '6.8',
        capabilities: [],
        labels: {},
      });
    });

    // 2. 3개 분산 에이전트 등록 (Cloud, Host, DB·IdP)
    const cloud = manager.handleRegisterAgent({
      enrollment_token: 'test-secret-token',
      host_identifier: 'aws-prod-ap-northeast-2',
      display_name: 'Cloud Agent (AWS)',
      agent_type: 'AGENT_TYPE_CLOUD_AWS',
      network_zone: 'NETWORK_ZONE_CLOUD_VPC',
      agent_version: '0.1.0',
      os_name: 'linux',
      os_version: '6.8',
      capabilities: ['aws_iam', 'aws_cloudtrail', 'aws_alb_tls'],
      labels: { env: 'prod' },
    });

    const host = manager.handleRegisterAgent({
      enrollment_token: 'test-secret-token',
      host_identifier: 'app-host-01',
      display_name: 'Host Agent (app-01)',
      agent_type: 'AGENT_TYPE_HOST_LINUX',
      network_zone: 'NETWORK_ZONE_INTERNAL_APP',
      agent_version: '0.1.0',
      os_name: 'linux',
      os_version: '6.8',
      capabilities: ['host_pam', 'host_tls', 'host_edr'],
      labels: { env: 'prod' },
    });

    const dbIdp = manager.handleRegisterAgent({
      enrollment_token: 'test-secret-token',
      host_identifier: 'prod-db-idp-01',
      display_name: 'DB·IdP Agent',
      agent_type: 'AGENT_TYPE_DB_INSPECTOR',
      network_zone: 'NETWORK_ZONE_INTERNAL_DB',
      agent_version: '0.1.0',
      os_name: 'linux',
      os_version: '6.8',
      capabilities: ['db_audit_log', 'db_encryption_meta'],
      labels: { env: 'prod' },
    });

    assert.equal(store.listAgents().length, 3);
    const now = new Date().toISOString();

    // 3. Cloud Agent (모두 정상: TLS_1_3, 보관 730일, 고유식별정보 암호화 포함)
    const rep1 = manager.handleReportFacts(
      {
        report_id: 'rep-cloud-001',
        agent_id: cloud.agent_id,
        policy_version: 'policy-2026.1',
        reported_at: now,
        command_id: '',
        observations: [
          {
            fact_key: 'tech.tls_min_version',
            collector_name: 'aws_alb_tls',
            target_resource: 'alb://prod',
            collected_at: now,
            evidence_sha256: 'aaa',
            typed_value: 'enum_val',
            enum_val: 'TLS_1_3',
          },
          {
            fact_key: 'tech.access_log_retention_days',
            collector_name: 'aws_cloudtrail',
            target_resource: 'cloudtrail://org',
            collected_at: now,
            evidence_sha256: 'bbb',
            typed_value: 'int_val',
            int_val: 730,
          },
          {
            fact_key: 'tech.encrypted_fields',
            collector_name: 'aws_kms_rds',
            target_resource: 'kms://pii',
            collected_at: now,
            evidence_sha256: 'ccc',
            typed_value: 'list_val',
            list_val: { values: ['PASSWORD_HASH', 'UNIQUE_ID', 'BANK_ACCOUNT'] },
          },
        ],
      },
      cloud.agent_session_token,
    );
    assert.equal(rep1.accepted_count, 3);
    assert.equal(rep1.rejected_count, 0);

    // 4. Host Agent (TLS_1_0 취약 드리프트 + 미정의 키 거부 확인)
    const rep2 = manager.handleReportFacts(
      {
        report_id: 'rep-host-001',
        agent_id: host.agent_id,
        policy_version: 'policy-2026.1',
        reported_at: now,
        command_id: '',
        observations: [
          {
            fact_key: 'tech.tls_min_version',
            collector_name: 'host_tls',
            target_resource: 'nginx://app-01',
            collected_at: now,
            evidence_sha256: 'ddd',
            typed_value: 'enum_val',
            enum_val: 'TLS_1_0',
          },
          {
            fact_key: 'unknown.invalid_key',
            collector_name: 'host_tls',
            target_resource: 'nginx://app-01',
            collected_at: now,
            evidence_sha256: 'eee',
            typed_value: 'bool_val',
            bool_val: true,
          },
        ],
      },
      host.agent_session_token,
    );
    assert.equal(rep2.accepted_count, 1);
    assert.equal(rep2.rejected_count, 1);

    // 5. DB·IdP Agent (접속기록 365일 & UNIQUE_ID 암호화 누락 드리프트)
    const rep3 = manager.handleReportFacts(
      {
        report_id: 'rep-db-001',
        agent_id: dbIdp.agent_id,
        policy_version: 'policy-2026.1',
        reported_at: now,
        command_id: '',
        observations: [
          {
            fact_key: 'tech.access_log_retention_days',
            collector_name: 'db_audit_log',
            target_resource: 'postgres://pii-db-01',
            collected_at: now,
            evidence_sha256: 'fff',
            typed_value: 'int_val',
            int_val: 365,
          },
          {
            fact_key: 'tech.encrypted_fields',
            collector_name: 'db_encryption_meta',
            target_resource: 'postgres://pii-db-01',
            collected_at: now,
            evidence_sha256: 'ggg',
            typed_value: 'list_val',
            list_val: { values: ['PASSWORD_HASH', 'BANK_ACCOUNT'] },
          },
        ],
      },
      dbIdp.agent_session_token,
    );
    assert.equal(rep3.accepted_count, 2);

    // 멱등성: 동일 report_id 재전송 시 중복 처리 안 됨
    const dup = manager.handleReportFacts(
      {
        report_id: 'rep-db-001',
        agent_id: dbIdp.agent_id,
        policy_version: 'policy-2026.1',
        reported_at: now,
        command_id: '',
        observations: [],
      },
      dbIdp.agent_session_token,
    );
    assert.equal(dup.evaluation_triggered, false);

    // 6. 보수적 집계(Worst-Case Aggregation) 결과 및 원인 호스트 확인
    const aggregated = manager.getAggregatedFacts();
    const tlsAgg = aggregated.find((a) => a.factKey === 'tech.tls_min_version');
    assert.equal(tlsAgg?.aggregatedValue, 'TLS_1_0');
    assert.equal(tlsAgg?.weakestAgents[0]?.hostIdentifier, 'app-host-01');

    const logAgg = aggregated.find((a) => a.factKey === 'tech.access_log_retention_days');
    assert.equal(logAgg?.aggregatedValue, 365);
    assert.equal(logAgg?.weakestAgents[0]?.hostIdentifier, 'prod-db-idp-01');

    const encAgg = aggregated.find((a) => a.factKey === 'tech.encrypted_fields');
    assert.deepEqual(encAgg?.aggregatedValue, ['BANK_ACCOUNT', 'PASSWORD_HASH']);
    assert.equal(encAgg?.weakestAgents[0]?.hostIdentifier, 'prod-db-idp-01');

    // 중앙 평가 결과에 자동 반영되었는지 검증 (TLS FAIL, 로그 2년 FAIL, 고유식별정보 암호화 FAIL)
    const latestEval = store.getLatestEvaluationRun();
    assert.equal(latestEval?.results.find((r) => r.ruleId === 'RULE-TECH-008')?.status, 'FAIL');
    assert.equal(latestEval?.results.find((r) => r.ruleId === 'RULE-TECH-004A')?.status, 'FAIL');
    assert.equal(latestEval?.results.find((r) => r.ruleId === 'RULE-TECH-007')?.status, 'FAIL');

    // 7. 원격 명령(COLLECT_NOW) 큐잉 -> Heartbeat 수신 전달 검증
    manager.queueCollectNow(host.agent_id);
    const hbRes = manager.handleHeartbeat(
      {
        agent_id: host.agent_id,
        agent_version: '0.1.0',
        health_state: 'AGENT_HEALTH_STATE_ONLINE',
        active_policy_version: 'policy-2026.1',
        timestamp: now,
        collectors: [],
        uptime_seconds: 120,
      },
      host.agent_session_token,
    );
    assert.equal(hbRes.commands.length, 1);
    assert.equal(hbRes.commands[0].type, 'COMMAND_TYPE_COLLECT_NOW');

    // 8. 3주기 초과 미응답 시 OFFLINE 자동 전환 검증
    const future = new Date(Date.now() + 5 * 60 * 1000);
    const offlined = manager.markStaleAgentsOffline(future);
    assert.equal(offlined, 3);

    monitor.configure({ enabled: false });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

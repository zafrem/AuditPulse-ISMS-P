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
import { evaluateRule, runDeterministicEvaluation } from '../src/engine/evaluator.js';
import { mergeFacts } from '../src/engine/merge.js';
import { runCollectorAgent } from '../../agents/src/baseAgent.js';
import { CollectorSkip } from '../../agents/src/collect.js';
import { aggregateAgentFacts } from '../src/engine/aggregator.js';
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

test('보안: 에이전트 토큰 누락·불일치·만료 거부 및 기본 등록 토큰 운영 금지', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'auditpulse-authn-'));
  try {
    const store = new AuditPulseStore(tmpDir);
    const monitor = new ContinuousMonitor(store, 300);
    const manager = new AgentManagerCore(store, monitor, 'test-secret-token');
    const reg = manager.handleRegisterAgent({
      enrollment_token: 'test-secret-token',
      host_identifier: 'authn-host',
      display_name: 'Authn Host',
      agent_type: 'AGENT_TYPE_HOST_LINUX',
      network_zone: 'NETWORK_ZONE_INTERNAL_APP',
      agent_version: '0.1.0',
      os_name: 'linux',
      os_version: '6.8',
      capabilities: [],
      labels: {},
    });
    const report = {
      report_id: 'rep-authn-001',
      agent_id: reg.agent_id,
      policy_version: 'policy-2026.1',
      reported_at: new Date().toISOString(),
      command_id: '',
      observations: [],
    };

    // 토큰 없이 호출 → 거부 (과거에는 통과하던 우회 경로)
    assert.throws(() => manager.handleReportFacts(report), /토큰/);
    assert.throws(() => manager.handleReportFacts(report, 'wrong-token'), /토큰/);
    assert.doesNotThrow(() => manager.handleReportFacts(report, reg.agent_session_token));

    // 만료된 토큰 거부
    const agent = store.getAgentById(reg.agent_id)!;
    store.upsertAgent({ ...agent, tokenExpiresAt: new Date(Date.now() - 1000).toISOString() });
    assert.throws(() => manager.handleGetCollectionPolicy(reg.agent_id, reg.agent_session_token), /만료/);

    // 만료 정보가 없는 구형 레코드도 거부
    store.upsertAgent({ ...agent, tokenExpiresAt: undefined });
    assert.throws(() => manager.handleGetCollectionPolicy(reg.agent_id, reg.agent_session_token), /만료/);

    // 운영 환경에서 기본 등록 토큰 금지
    const prev = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      assert.throws(() => new AgentManagerCore(store, monitor, 'auditpulse-dev-token'), /AGENT_ENROLLMENT_TOKEN/);
      assert.doesNotThrow(() => new AgentManagerCore(store, monitor, 'a-long-random-enrollment-token'));
    } finally {
      if (prev === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prev;
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('보안: REST API 토큰 인증·역할 기반 권한(RBAC) 및 실제 행위자 감사 로그', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'auditpulse-rest-'));
  const prevTokens = process.env.AUDITPULSE_API_TOKENS;
  process.env.AUDITPULSE_API_TOKENS =
    'alice:COMPLIANCE_ADMIN:alice-token-0123456789,bob:AUDITOR:bob-token-0123456789abc';
  const { createApp } = await import('../src/index.js');
  const { app, store, monitor } = createApp(tmpDir);
  const server = app.listen(0);
  try {
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const call = (url: string, init: RequestInit = {}, token?: string) =>
      fetch(`${base}${url}`, {
        ...init,
        headers: { ...(init.headers ?? {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      });

    assert.equal((await call('/health')).status, 200); // 헬스체크는 공개
    assert.equal((await call('/api/v1/posture')).status, 401);
    assert.equal((await call('/api/v1/posture', {}, 'nope-nope-nope-nope')).status, 401);
    assert.equal((await call('/api/v1/posture', {}, 'bob-token-0123456789abc')).status, 200);

    // AUDITOR는 변경성 API 불가, 감사 로그는 열람 가능
    assert.equal((await call('/api/v1/evaluations/run', { method: 'POST' }, 'bob-token-0123456789abc')).status, 403);
    assert.equal((await call('/api/v1/audit-logs', {}, 'bob-token-0123456789abc')).status, 200);

    // COMPLIANCE_ADMIN은 평가 실행 가능, 감사 로그에는 실제 사용자명이 남음
    assert.equal((await call('/api/v1/evaluations/run', { method: 'POST' }, 'alice-token-0123456789')).status, 200);
    assert.ok(store.getAuditLogs(20).some((l) => l.actor === 'alice' && l.action === 'EVALUATION_EXECUTED'));
    // 스케줄러 설정은 SYSTEM_ADMIN 전용
    assert.equal(
      (await call('/api/v1/scheduler', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: '{}' }, 'alice-token-0123456789')).status,
      403,
    );
    monitor.configure({ enabled: false });
  } finally {
    server.close();
    if (prevTokens === undefined) delete process.env.AUDITPULSE_API_TOKENS;
    else process.env.AUDITPULSE_API_TOKENS = prevTokens;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

const ruleById = (id: string) => INITIAL_RULES.find((r) => r.ruleId === id)!;

test('UNKNOWN: 적용 여부·충족 여부를 알 수 없으면 N/A·FAIL이 아닌 UNKNOWN으로 분리하고 준수율 분모에 포함', () => {
  const ref = new Date();
  const posture = createInitialPostureSnapshot();

  // 적용 여부 판단에 필요한 프로필 값이 모두 미입력 → 004A/004B가 N/A로 빠지면 안 됨
  posture.facts['company.personal_info_records_count'].value = null;
  posture.facts['company.processes_unique_id'].value = null;
  posture.facts['company.processes_sensitive_info'].value = null;
  assert.equal(evaluateRule(ruleById('RULE-TECH-004A'), posture, ref).status, 'UNKNOWN');
  assert.equal(evaluateRule(ruleById('RULE-TECH-004B'), posture, ref).status, 'UNKNOWN');

  // 일부만 확정돼도 결과가 갈릴 수 있으면 UNKNOWN, 확정되면 정상 분기
  posture.facts['company.processes_unique_id'].value = true;
  // 고유식별정보 처리(true)로 004A 적용이 확정되면 접속기록 보관기간 값에 따라 PASS/FAIL로 확정된다.
  posture.facts['tech.access_log_retention_days'].value = 730;
  assert.equal(evaluateRule(ruleById('RULE-TECH-004A'), posture, ref).status, 'PASS');
  posture.facts['tech.access_log_retention_days'].value = 365;
  assert.equal(evaluateRule(ruleById('RULE-TECH-004A'), posture, ref).status, 'FAIL');
  assert.equal(evaluateRule(ruleById('RULE-TECH-004B'), posture, ref).status, 'N/A');

  // 평가 대상 값 미입력 → UNKNOWN (확정 FAIL 아님), 요약에서 별도 집계
  posture.facts['tech.admin_mfa_enabled'].value = null;
  const item = evaluateRule(ruleById('RULE-TECH-001'), posture, ref);
  assert.equal(item.status, 'UNKNOWN');
  assert.ok(item.dataQuality?.some((q) => q.factKey === 'tech.admin_mfa_enabled' && q.issue === 'MISSING'));

  // 한 항목이라도 확정 불충족이면 UNKNOWN이 아니라 FAIL
  posture.facts['tech.password_min_length'].value = 4;
  posture.facts['tech.password_complexity_types'].value = null;
  assert.equal(evaluateRule(ruleById('RULE-TECH-002'), posture, ref).status, 'FAIL');

  const run = runDeterministicEvaluation({
    posture,
    rules: INITIAL_RULES,
    trigger: 'MANUAL',
    rulesetVersion: 't',
    lawBaselineVersion: 't',
    previousComplianceRate: null,
    referenceDate: ref,
  });
  assert.ok(run.summary.unknownCount >= 1);
  assert.equal(run.summary.unknownCount, run.results.filter((r) => r.status === 'UNKNOWN').length);
  // UNKNOWN은 적용 대상(분모)에 포함되어 준수율을 올리지 않는다.
  assert.equal(run.summary.applicableRules, run.summary.totalRules - run.summary.naCount);
});

test('신선도: 오래된 자동 수집값은 판정에서 제외(UNKNOWN), 수동 입력은 1년까지 유효', () => {
  const ref = new Date('2026-12-11T00:00:00Z');
  const posture = createInitialPostureSnapshot();
  const threeDaysAgo = new Date(ref.getTime() - 3 * 86400000).toISOString();

  posture.facts['tech.admin_mfa_enabled'] = { value: true, source: 'AGENT_GRPC', collectedAt: threeDaysAgo };
  const stale = evaluateRule(ruleById('RULE-TECH-001'), posture, ref);
  assert.equal(stale.status, 'UNKNOWN');
  assert.ok(stale.dataQuality?.some((q) => q.issue === 'STALE'));

  posture.facts['tech.admin_mfa_enabled'] = { value: true, source: 'AGENT_GRPC', collectedAt: ref.toISOString() };
  assert.equal(evaluateRule(ruleById('RULE-TECH-001'), posture, ref).status, 'PASS');

  posture.facts['tech.admin_mfa_enabled'] = { value: true, source: 'WEB_FORM', collectedAt: threeDaysAgo };
  assert.equal(evaluateRule(ruleById('RULE-TECH-001'), posture, ref).status, 'PASS');

  // 기본값(DEFAULT) 사용은 품질 이슈로 표기
  posture.facts['tech.admin_mfa_enabled'] = { value: true, source: 'DEFAULT', collectedAt: threeDaysAgo };
  const def = evaluateRule(ruleById('RULE-TECH-001'), posture, ref);
  assert.equal(def.status, 'PASS');
  assert.ok(def.dataQuality?.some((q) => q.issue === 'DEFAULT_VALUE'));

  // 에이전트 집계에서도 오래된 관측값(오프라인 에이전트)은 제외
  const obs = (id: string, at: string, value: boolean) => ({
    agentId: id, displayName: id, hostIdentifier: id, networkZone: 'Z', factKey: 'tech.admin_mfa_enabled',
    collectorName: 'c', targetResource: 't', collectedAt: at, evidenceSha256: '', value,
  });
  const agg = aggregateAgentFacts([obs('dead', threeDaysAgo, false), obs('live', ref.toISOString(), true)], ref);
  assert.equal(agg.factUpdates['tech.admin_mfa_enabled'].value, true);
  assert.equal(agg.summaries[0].contributingCount, 1);
});

test('출처 우선순위: 자동 수집값은 사유 코드 없이 수동 덮어쓰기 불가, 오버라이드는 기록·만료', () => {
  const now = new Date('2026-12-11T00:00:00Z');
  const auto = { value: false, source: 'AGENT_GRPC' as const, collectedAt: now.toISOString() };
  const current = { 'tech.admin_mfa_enabled': auto, 'tech.tls_min_version': { value: 'TLS_1_2', source: 'DEFAULT' as const, collectedAt: now.toISOString() } };
  const manual = (value: boolean | string) => ({ value, source: 'WEB_FORM' as const, collectedAt: now.toISOString() });

  // 1) 사유 없이 → 충돌
  const c = mergeFacts(current, { 'tech.admin_mfa_enabled': manual(true) }, { actor: 'alice', now });
  assert.equal(c.conflicts.length, 1);
  assert.equal(c.facts['tech.admin_mfa_enabled'].value, false);

  // 2) 같은 값이면 충돌 아님(폼이 전체 필드를 재전송해도 안전)
  const same = mergeFacts(current, { 'tech.admin_mfa_enabled': manual(false) }, { actor: 'alice', now });
  assert.equal(same.conflicts.length, 0);
  assert.equal(same.facts['tech.admin_mfa_enabled'].source, 'AGENT_GRPC');

  // 3) 사유 코드와 함께 → 오버라이드 기록
  const o = mergeFacts(current, { 'tech.admin_mfa_enabled': manual(true) }, {
    actor: 'alice', now, overrides: { 'tech.admin_mfa_enabled': 'COMPENSATING_CONTROL_VERIFIED' },
  });
  const ov = o.facts['tech.admin_mfa_enabled'];
  assert.equal(ov.value, true);
  assert.equal(ov.override?.reasonCode, 'COMPENSATING_CONTROL_VERIFIED');
  assert.equal(ov.override?.actor, 'alice');
  assert.equal(ov.override?.previous.value, false);

  // 4) 오버라이드 유효 중 자동 수집값은 보류(latestAuto 기록만)
  const held = mergeFacts(o.facts, { 'tech.admin_mfa_enabled': auto }, { actor: 'AGENT', now });
  assert.equal(held.facts['tech.admin_mfa_enabled'].value, true);
  assert.equal(held.heldByOverride.length, 1);
  assert.equal(held.facts['tech.admin_mfa_enabled'].override?.latestAuto?.value, false);

  // 5) 만료 후에는 자동 수집값이 다시 우선
  const later = new Date(now.getTime() + 31 * 86400000);
  const expired = mergeFacts(o.facts, { 'tech.admin_mfa_enabled': { ...auto, collectedAt: later.toISOString() } }, { actor: 'AGENT', now: later });
  assert.equal(expired.facts['tech.admin_mfa_enabled'].value, false);
  assert.equal(expired.facts['tech.admin_mfa_enabled'].override, undefined);

  // 6) 기본값은 동일 값이라도 사람이 입력하면 실제 입력으로 승격
  const confirmed = mergeFacts(current, { 'tech.tls_min_version': manual('TLS_1_2') }, { actor: 'alice', now });
  assert.equal(confirmed.facts['tech.tls_min_version'].source, 'WEB_FORM');
});

test('실수집 에이전트 E2E: 수집기별 상태가 Heartbeat로 전달되고, 판단 불가·실패 항목은 보고되지 않아 UNKNOWN 처리', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'auditpulse-e2e-'));
  const store = new AuditPulseStore(tmpDir);
  const monitor = new ContinuousMonitor(store, 300);
  const manager = new AgentManagerCore(store, monitor, 'e2e-enrollment-token');
  const port = await manager.startGrpcServer(0);
  try {
    const result = await runCollectorAgent(
      {
        hostIdentifier: 'e2e-host',
        displayName: 'E2E Host',
        agentType: 'AGENT_TYPE_HOST_LINUX',
        networkZone: 'NETWORK_ZONE_INTERNAL_APP',
        capabilities: ['good', 'skipped', 'broken'],
        labels: {},
        collectors: [
          {
            name: 'good',
            run: () => [
              { factKey: 'tech.tls_min_version', collectorName: 'good', targetResource: 't', value: 'TLS_1_2', valueKind: 'enum', rawSnapshotForHash: {} },
            ],
          },
          { name: 'skipped', run: () => { throw new CollectorSkip('NOT_CONFIGURED'); } },
          { name: 'broken', run: () => { throw new Error('boom'); } },
        ],
      },
      { once: true, address: `127.0.0.1:${port}`, enrollmentToken: 'e2e-enrollment-token' },
    );
    assert.equal(result.acceptedCount, 1);

    const agent = store.listAgents().find((a) => a.hostIdentifier === 'e2e-host')!;
    const byName = Object.fromEntries(agent.collectors.map((c) => [c.collectorName, c]));
    assert.equal(byName.good.state, 'COLLECTOR_STATE_OK');
    assert.equal(byName.skipped.state, 'COLLECTOR_STATE_WARNING');
    assert.equal(byName.skipped.errorCode, 'NOT_CONFIGURED');
    assert.equal(byName.broken.state, 'COLLECTOR_STATE_ERROR');
    assert.equal(agent.healthState, 'AGENT_HEALTH_STATE_DEGRADED');

    // 보고된 팩트만 반영: 수집되지 않은 MFA는 에이전트 값이 없다
    const posture = store.getCurrentPosture();
    assert.equal(posture.facts['tech.tls_min_version'].source, 'AGENT_GRPC');
    assert.equal(posture.facts['tech.tls_min_version'].value, 'TLS_1_2');
    assert.notEqual(posture.facts['tech.admin_mfa_enabled'].source, 'AGENT_GRPC');
  } finally {
    manager.stopGrpcServer();
    monitor.configure({ enabled: false });
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('신규 자동수집 규칙: 수집 전에는 UNKNOWN, 값에 따라 PASS/FAIL, 기존 DB에는 누락 규칙만 보충', () => {
  const ref = new Date();
  const posture = createInitialPostureSnapshot();
  const newIds = ['RULE-TECH-013', 'RULE-TECH-014', 'RULE-TECH-015', 'RULE-TECH-016', 'RULE-TECH-017', 'RULE-TECH-018', 'RULE-TECH-019', 'RULE-TECH-020', 'RULE-TECH-021'];
  // 기본값이 없는 신규 항목은 수집·입력 전까지 판정 불가
  posture.facts['company.uses_cloud'].value = true;
  for (const id of newIds) assert.equal(evaluateRule(ruleById(id), posture, ref).status, 'UNKNOWN', id);

  // 클라우드를 쓰지 않으면 클라우드 전용 규칙은 N/A (호스트 규칙은 그대로)
  posture.facts['company.uses_cloud'].value = false;
  assert.equal(evaluateRule(ruleById('RULE-TECH-013'), posture, ref).status, 'N/A');
  assert.equal(evaluateRule(ruleById('RULE-TECH-019'), posture, ref).status, 'UNKNOWN');
  posture.facts['company.uses_cloud'].value = true;

  const set = (key: string, value: boolean | number) => {
    posture.facts[key] = { value, source: 'AGENT_GRPC', collectedAt: ref.toISOString() };
  };
  set('tech.admin_ports_restricted', false);
  assert.equal(evaluateRule(ruleById('RULE-TECH-013'), posture, ref).status, 'FAIL');
  set('tech.admin_ports_restricted', true);
  assert.equal(evaluateRule(ruleById('RULE-TECH-013'), posture, ref).status, 'PASS');
  set('tech.unused_credential_max_days', 91);
  assert.equal(evaluateRule(ruleById('RULE-TECH-016'), posture, ref).status, 'FAIL');
  set('tech.unused_credential_max_days', 90);
  assert.equal(evaluateRule(ruleById('RULE-TECH-016'), posture, ref).status, 'PASS');

  // 숫자 항목은 값이 클수록 취약: 여러 에이전트 중 최댓값으로 집계
  const obs = (id: string, v: number) => ({
    agentId: id, displayName: id, hostIdentifier: id, networkZone: 'Z', factKey: 'tech.unused_credential_max_days',
    collectorName: 'c', targetResource: 't', collectedAt: ref.toISOString(), evidenceSha256: '', value: v,
  });
  assert.equal(aggregateAgentFacts([obs('a', 10), obs('b', 200)], ref).factUpdates['tech.unused_credential_max_days'].value, 200);

  // 마이그레이션: 기존 DB에서 규칙이 빠져 있으면 재시작(재오픈) 시 보충, 이미 있는 규칙은 건드리지 않음
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'auditpulse-migrate-'));
  try {
    const store = new AuditPulseStore(tmpDir);
    const total = store.getAllRules().length;
    assert.equal(total, INITIAL_RULES.length);
    const rule = store.getAllRules().find((r) => r.ruleId === 'RULE-TECH-021')!;
    store.upsertRule({ ...ruleById('RULE-TECH-010'), version: 'custom-rev', status: 'ACTIVE' });
    (store as unknown as { db: { prepare: (s: string) => { run: (...a: unknown[]) => void } } }).db
      .prepare('DELETE FROM rules WHERE rule_id = ?')
      .run(rule.ruleId);
    assert.equal(store.getAllRules().length, total - 1);

    const reopened = new AuditPulseStore(tmpDir);
    assert.equal(reopened.getAllRules().length, total);
    assert.equal(reopened.getAllRules().find((r) => r.ruleId === 'RULE-TECH-010')?.version, 'custom-rev');
    assert.ok(reopened.getAuditLogs(10).some((l) => l.action === 'RULESET_MIGRATED'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

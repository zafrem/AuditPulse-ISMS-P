import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AuditPulseStore } from '../src/db.js';
import { ContinuousMonitor } from '../src/scheduler.js';
import { listFrameworkPacks } from '../src/engine/frameworks.js';
import {
  evaluateMappedPolicy,
  mapInternalPolicyClauses,
  publishInternalPolicyFrameworkPack,
  SAMPLE_INTERNAL_POLICY_NAME,
  SAMPLE_INTERNAL_POLICY_TEXT,
} from '../src/engine/policyMapper.js';

test('휴리스틱 정책 해석기가 사내 강화 기준(12시간 퇴사자 회수, 60일 키교체, TLS 1.3)을 추출하고 결정론적으로 대조한다', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'auditpulse-pm-'));
  const store = new AuditPulseStore(dir);
  const monitor = new ContinuousMonitor(store);
  const run = monitor.executeEvaluation('INITIAL', 'tester');
  const rules = store.getAllRules();

  const { clauses, interpreterMode } = await mapInternalPolicyClauses(SAMPLE_INTERNAL_POLICY_TEXT, rules, {
    useLlm: false,
  });
  assert.equal(interpreterMode, 'HEURISTIC');
  assert.equal(clauses.length, 11);

  // 퇴사자 회수 12시간(기본 24시간보다 강화) -> 초기 기본값은 24시간이므로 사내 정책 기준에서는 FAIL이어야 함
  const analysis = evaluateMappedPolicy({
    policyName: SAMPLE_INTERNAL_POLICY_NAME,
    policyText: SAMPLE_INTERNAL_POLICY_TEXT,
    interpreterMode,
    clauses,
    posture: store.getCurrentPosture(),
    latestRun: run,
    rules,
    frameworkPacks: listFrameworkPacks(),
  });

  const revokeClause = analysis.clauses.find((c) => c.condition?.fact === 'tech.terminated_account_revoked_within_hours');
  assert.ok(revokeClause);
  assert.equal(revokeClause.strictness, 'STRICTER');
  assert.equal(revokeClause.condition?.value, 12);
  assert.equal(revokeClause.status, 'FAIL'); // 현재값 24h > 사내 기준 12h

  const mfaClause = analysis.clauses.find((c) => c.condition?.fact === 'tech.admin_mfa_enabled');
  assert.equal(mfaClause?.status, 'PASS');

  assert.ok(analysis.summary.stricterCount >= 3);
  assert.ok(analysis.frameworkComparison.length >= 3);
  assert.ok(analysis.missingRecommendations.length > 0);

  // 프레임워크 팩으로 임시 디렉터리에 등록 및 재로드 확인
  const fwTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'auditpulse-fw-pub-'));
  const pub = publishInternalPolicyFrameworkPack(analysis, fwTmp);
  assert.equal(pub.controlCount, 11);
  assert.ok(pub.mappedRuleCount >= 10);

  const loaded = listFrameworkPacks(fwTmp);
  assert.equal(loaded.length, 1);
  assert.equal(loaded[0].manifest.id, 'internal-policy');
  assert.equal(loaded[0].controls.length, 11);

  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(fwTmp, { recursive: true, force: true });
});

test('Claude LLM 해석 결과에서 스키마·규칙에 없는 환각 키를 제거하고 유효한 매핑만 반영한다', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'auditpulse-pm-llm-'));
  const store = new AuditPulseStore(dir);
  const rules = store.getAllRules();

  const text = `
1. 관리자 계정은 MFA를 의무화한다.
2. 사내 특수 규정은 알 수 없는 키로 테스트한다.
`;

  const { clauses, interpreterMode } = await mapInternalPolicyClauses(text, rules, {
    useLlm: true,
    askJsonImpl: async () => ({
      mappings: [
        {
          clauseId: 'POL-01',
          condition: { fact: 'tech.admin_mfa_enabled', op: '==', value: true },
          matchedRuleIds: ['RULE-TECH-001', 'RULE-FAKE-999'],
          strictness: 'ALIGNED',
          rationale: 'LLM이 관리자 MFA로 해석',
        },
        {
          clauseId: 'POL-02',
          condition: { fact: 'nonexistent.hallucinated_fact', op: '==', value: true },
          matchedRuleIds: ['RULE-FAKE-888'],
          strictness: 'CUSTOM',
          rationale: '환각 테스트',
        },
      ],
    }),
  });

  assert.equal(interpreterMode, 'HYBRID');
  assert.equal(clauses[0].mappedBy, 'CLAUDE_LLM');
  assert.deepEqual(clauses[0].matchedRuleIds, ['RULE-TECH-001']); // RULE-FAKE-999 제거됨
  assert.equal(clauses[1].condition, null); // 환각 팩트 차단 → 휴리스틱 폴백(UNMAPPED)
  assert.equal(clauses[1].mappedBy, 'UNMAPPED');

  fs.rmSync(dir, { recursive: true, force: true });
});

import crypto from 'node:crypto';
import type {
  ConditionClause,
  ConditionGroup,
  DomainSummary,
  EvaluationRule,
  EvaluationRun,
  EvaluationStatus,
  IsmspDomain,
  InputSource,
  PostureSnapshot,
  RuleEvaluationItem,
} from '../types.js';

const ALL_DOMAINS: IsmspDomain[] = [
  '1. 관리체계 수립 및 운영',
  '2. 보호대책 요구사항',
  '3. 개인정보 처리단계별 요구사항',
];

function evaluateClause(
  clause: ConditionClause,
  facts: PostureSnapshot['facts'],
  referenceDate: Date,
): { passed: boolean; observed: unknown; source: InputSource; detail: string } {
  const entry = facts[clause.fact];
  const observed = entry?.value ?? null;
  const source: InputSource = entry?.source ?? 'DEFAULT';

  if (observed === null || observed === undefined) {
    return {
      passed: false,
      observed: null,
      source,
      detail: `${clause.fact} 미입력`,
    };
  }

  let passed = false;
  switch (clause.op) {
    case '==':
      passed = observed === clause.value;
      break;
    case '!=':
      passed = observed !== clause.value;
      break;
    case '>=':
      passed = typeof observed === 'number' && typeof clause.value === 'number' && observed >= clause.value;
      break;
    case '<=':
      passed = typeof observed === 'number' && typeof clause.value === 'number' && observed <= clause.value;
      break;
    case '>':
      passed = typeof observed === 'number' && typeof clause.value === 'number' && observed > clause.value;
      break;
    case '<':
      passed = typeof observed === 'number' && typeof clause.value === 'number' && observed < clause.value;
      break;
    case 'in':
      passed = Array.isArray(clause.value) && clause.value.includes(String(observed));
      break;
    case 'contains_all':
      passed =
        Array.isArray(observed) &&
        Array.isArray(clause.value) &&
        clause.value.every((req) => observed.includes(req));
      break;
    case 'contains_any':
      passed =
        Array.isArray(observed) &&
        Array.isArray(clause.value) &&
        clause.value.some((req) => observed.includes(req));
      break;
    case 'date_within_days': {
      if (typeof observed === 'string' && typeof clause.value === 'number') {
        const dt = new Date(`${observed}T00:00:00Z`);
        const diffDays = Math.floor((referenceDate.getTime() - dt.getTime()) / (1000 * 60 * 60 * 24));
        passed = !Number.isNaN(diffDays) && diffDays >= 0 && diffDays <= clause.value;
      }
      break;
    }
  }

  const detail = `${clause.fact}(${JSON.stringify(observed)}) ${clause.op} ${JSON.stringify(clause.value)} → ${passed ? '충족' : '미충족'}`;
  return { passed, observed, source, detail };
}

function evaluateGroup(
  group: ConditionGroup,
  facts: PostureSnapshot['facts'],
  referenceDate: Date,
): {
  passed: boolean;
  partial: boolean;
  observedFacts: Record<string, { value: unknown; source: InputSource }>;
  failedDetails: string[];
  allDetails: string[];
} {
  const observedFacts: Record<string, { value: unknown; source: InputSource }> = {};
  const failedDetails: string[] = [];
  const allDetails: string[] = [];

  let allPassed = true;
  let allCount = 0;
  let allSuccessCount = 0;

  if (group.all && group.all.length > 0) {
    allCount = group.all.length;
    for (const clause of group.all) {
      const r = evaluateClause(clause, facts, referenceDate);
      observedFacts[clause.fact] = { value: r.observed, source: r.source };
      allDetails.push(r.detail);
      if (r.passed) {
        allSuccessCount += 1;
      } else {
        allPassed = false;
        failedDetails.push(r.detail);
      }
    }
  }

  let anyPassed = true;
  if (group.any && group.any.length > 0) {
    anyPassed = false;
    const anyFailed: string[] = [];
    for (const clause of group.any) {
      const r = evaluateClause(clause, facts, referenceDate);
      observedFacts[clause.fact] = { value: r.observed, source: r.source };
      allDetails.push(r.detail);
      if (r.passed) {
        anyPassed = true;
      } else {
        anyFailed.push(r.detail);
      }
    }
    if (!anyPassed) {
      failedDetails.push(`(${anyFailed.join(' OR ')})`);
    }
  }

  const passed = allPassed && anyPassed;
  const partial = !passed && allCount > 1 && allSuccessCount > 0;
  return { passed, partial, observedFacts, failedDetails, allDetails };
}

function evaluateEvidence(
  rule: EvaluationRule,
  posture: PostureSnapshot,
  referenceDate: Date,
): {
  statusOverride: 'NONE' | 'WARN' | 'FAIL';
  reason?: string;
  evidenceStatus?: RuleEvaluationItem['evidenceStatus'];
} {
  if (!rule.evidenceRequirement) {
    return { statusOverride: 'NONE' };
  }

  const req = rule.evidenceRequirement;
  const ev = posture.evidences[req.factKey];

  if (!ev) {
    return {
      statusOverride: 'FAIL',
      reason: `필수 증적 누락 (${req.description})`,
      evidenceStatus: { attached: false },
    };
  }

  const approvedMs = Date.parse(`${ev.approvedDate}T00:00:00Z`);
  const cycleDays = ev.renewalCycleDays || req.maxAgeDays;
  const effectiveMaxDays = Math.min(cycleDays, req.maxAgeDays);
  const expiresMs = approvedMs + effectiveMaxDays * 24 * 60 * 60 * 1000;
  const expiresDate = new Date(expiresMs).toISOString().slice(0, 10);
  const daysRemaining = Math.floor((expiresMs - referenceDate.getTime()) / (1000 * 60 * 60 * 24));

  const evidenceStatus: RuleEvaluationItem['evidenceStatus'] = {
    attached: true,
    fileName: ev.fileName,
    approvedDate: ev.approvedDate,
    expiresDate,
    daysRemaining,
    sha256: ev.sha256,
  };

  if (daysRemaining < 0) {
    return {
      statusOverride: 'FAIL',
      reason: `증적 유효기간 만료 (${ev.fileName}, ${Math.abs(daysRemaining)}일 초과)`,
      evidenceStatus,
    };
  }

  if (daysRemaining <= req.warnBeforeDays) {
    return {
      statusOverride: 'WARN',
      reason: `증적 만료 임박 (${ev.fileName}, D-${daysRemaining})`,
      evidenceStatus,
    };
  }

  return { statusOverride: 'NONE', evidenceStatus };
}

export function evaluateRule(
  rule: EvaluationRule,
  posture: PostureSnapshot,
  referenceDate = new Date(),
): RuleEvaluationItem {
  if (rule.applicability) {
    const appRes = evaluateGroup(rule.applicability, posture.facts, referenceDate);
    if (!appRes.passed) {
      return {
        ruleId: rule.ruleId,
        ruleVersion: rule.version,
        domain: rule.domain,
        ismspControlCode: rule.ismspControlCode,
        ismspControlName: rule.ismspControlName,
        title: rule.title,
        severity: rule.severity,
        status: 'N/A',
        reason: `적용 대상 아님 (${appRes.failedDetails.join('; ')})`,
        observedFacts: appRes.observedFacts,
        lawReferences: rule.lawReferences,
        remediation: rule.remediation,
      };
    }
  }

  const evalRes = evaluateGroup(rule.evaluation, posture.facts, referenceDate);
  const evRes = evaluateEvidence(rule, posture, referenceDate);

  let status: EvaluationStatus;
  let reason: string;

  if (!evalRes.passed) {
    status = evalRes.partial ? 'PARTIAL' : 'FAIL';
    reason = `기준 미충족: ${evalRes.failedDetails.join('; ')}`;
    if (evRes.statusOverride === 'FAIL' && evRes.reason) {
      reason = `${reason} / ${evRes.reason}`;
    }
  } else if (evRes.statusOverride === 'FAIL') {
    status = 'FAIL';
    reason = evRes.reason ?? '필수 증적 요건 미충족';
  } else if (evRes.statusOverride === 'WARN') {
    status = 'WARN';
    reason = evRes.reason ?? '증적 만료 임박';
  } else {
    status = 'PASS';
    reason = `모든 정형 기준 충족 (${evalRes.allDetails.join(', ')})`;
  }

  return {
    ruleId: rule.ruleId,
    ruleVersion: rule.version,
    domain: rule.domain,
    ismspControlCode: rule.ismspControlCode,
    ismspControlName: rule.ismspControlName,
    title: rule.title,
    severity: rule.severity,
    status,
    reason,
    observedFacts: evalRes.observedFacts,
    evidenceStatus: evRes.evidenceStatus,
    lawReferences: rule.lawReferences,
    remediation: rule.remediation,
  };
}

export function runDeterministicEvaluation(params: {
  posture: PostureSnapshot;
  rules: EvaluationRule[];
  trigger: EvaluationRun['trigger'];
  rulesetVersion: string;
  lawBaselineVersion: string;
  previousComplianceRate: number | null;
  referenceDate?: Date;
}): EvaluationRun {
  const referenceDate = params.referenceDate ?? new Date();
  const activeRules = params.rules.filter((r) => r.status === 'ACTIVE');
  const results = activeRules.map((rule) => evaluateRule(rule, params.posture, referenceDate));

  const domainSummaries: DomainSummary[] = ALL_DOMAINS.map((domain) => {
    const items = results.filter((r) => r.domain === domain);
    const pass = items.filter((r) => r.status === 'PASS').length;
    const warn = items.filter((r) => r.status === 'WARN').length;
    const partial = items.filter((r) => r.status === 'PARTIAL').length;
    const fail = items.filter((r) => r.status === 'FAIL').length;
    const na = items.filter((r) => r.status === 'N/A').length;
    const applicable = items.length - na;
    // WARN은 현재 충족 상태(만료 임박 경고)로 간주하되 대시보드·리포트에 별도 경고 표시
    const complianceRate =
      applicable === 0 ? 100 : Math.round(((pass + warn) / applicable) * 1000) / 10;

    return {
      domain,
      total: items.length,
      applicable,
      pass,
      warn,
      partial,
      fail,
      na,
      complianceRate,
    };
  });

  const passCount = results.filter((r) => r.status === 'PASS').length;
  const warnCount = results.filter((r) => r.status === 'WARN').length;
  const partialCount = results.filter((r) => r.status === 'PARTIAL').length;
  const failCount = results.filter((r) => r.status === 'FAIL').length;
  const naCount = results.filter((r) => r.status === 'N/A').length;
  const applicableRules = results.length - naCount;
  const complianceRate =
    applicableRules === 0 ? 100 : Math.round(((passCount + warnCount) / applicableRules) * 1000) / 10;

  const deltaRate =
    params.previousComplianceRate === null
      ? null
      : Math.round((complianceRate - params.previousComplianceRate) * 10) / 10;

  const criticalFailCount = results.filter(
    (r) => (r.status === 'FAIL' || r.status === 'PARTIAL') && r.severity === 'CRITICAL',
  ).length;
  const highFailCount = results.filter(
    (r) => (r.status === 'FAIL' || r.status === 'PARTIAL') && r.severity === 'HIGH',
  ).length;

  return {
    id: `eval-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`,
    trigger: params.trigger,
    executedAt: referenceDate.toISOString(),
    companyName: params.posture.companyName,
    postureSnapshotId: params.posture.id,
    rulesetVersion: params.rulesetVersion,
    lawBaselineVersion: params.lawBaselineVersion,
    summary: {
      totalRules: results.length,
      applicableRules,
      passCount,
      warnCount,
      partialCount,
      failCount,
      naCount,
      complianceRate,
      previousComplianceRate: params.previousComplianceRate,
      deltaRate,
      criticalFailCount,
      highFailCount,
      domainSummaries,
    },
    results,
  };
}

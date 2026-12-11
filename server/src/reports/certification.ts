import ExcelJS from 'exceljs';
import type { ControlMaster } from '../engine/controls.js';
import { ruleAutomationLevel } from '../engine/controls.js';
import { FACT_SCHEMA } from '../engine/schema.js';
import { provenanceLines, type Provenance } from '../engine/provenance.js';
import type {
  AgentFactObservationRecord,
  AgentNodeRecord,
  EvaluationRun,
  EvaluationRule,
  EvaluationStatus,
  LawBaseline,
  RuleEvaluationItem,
} from '../types.js';

/** 심사 제출용 자료 3종: 관리체계 운영현황, 관리체계 명세서, 기준별 이행 증적표 */
export interface CertificationInput {
  run: EvaluationRun;
  rules: EvaluationRule[];
  master: ControlMaster[] | null;
  agents: Array<Omit<AgentNodeRecord, 'sessionToken'>>;
  observations: AgentFactObservationRecord[];
  baselines: LawBaseline[];
  generatedAt?: string;
  provenance?: Provenance;
}

export interface EvidenceItem {
  factKey: string;
  factLabel: string;
  value: unknown;
  source: string;
  collectedAt: string;
  target: string;
  sha256: string;
}

export interface CriterionRow {
  code: string;
  name: string;
  domain: string;
  /** 자동 판정 결과. 규칙이 없으면 null (수동 증적 필요) */
  status: EvaluationStatus | null;
  automation: 'AUTO' | 'PARTIAL' | 'MANUAL' | 'NO_RULE';
  ruleIds: string[];
  reasons: string[];
  evidence: EvidenceItem[];
  uploadedDocuments: Array<{ fileName: string; approvedDate?: string; expiresDate?: string; sha256?: string }>;
  laws: string[];
  gaps: string[];
  /** 담당자가 직접 채우는 항목 (자동으로 단정하지 않음) */
  manualSubmission: string;
}

export interface CertificationPackage {
  generatedAt: string;
  company: string;
  evaluationId: string;
  evaluatedAt: string;
  rulesetVersion: string;
  lawBaselineVersion: string;
  masterLoaded: boolean;
  provenance?: Provenance;
  notices: string[];
  operationStatus: {
    summary: EvaluationRun['summary'];
    dataQuality: { missing: number; stale: number; defaultValue: number; manualOverride: number };
    agents: Array<{ name: string; type: string; zone: string; health: string; lastReportAt: string | null; collectors: string }>;
  };
  specification: {
    networkZones: string[];
    rules: Array<{ ruleId: string; title: string; code: string; domain: string; severity: string; status: string; automation: string; facts: string[]; laws: string[] }>;
    facts: Array<{ key: string; label: string; section: string; type: string; collection: string }>;
    laws: Array<{ lawName: string; version: string; effectiveDate: string; articles: number; source: string }>;
  };
  criteria: CriterionRow[];
  coverage: { criteriaTotal: number; withAutoEvidence: number; manualOnly: number };
}

const SEVERITY_RANK: Record<EvaluationStatus, number> = { FAIL: 5, UNKNOWN: 4, PARTIAL: 3, WARN: 2, PASS: 1, 'N/A': 0 };

function worst(statuses: EvaluationStatus[]): EvaluationStatus | null {
  const active = statuses.filter((s) => s !== 'N/A');
  if (active.length === 0) return statuses.length > 0 ? 'N/A' : null;
  return active.reduce((a, b) => (SEVERITY_RANK[b] > SEVERITY_RANK[a] ? b : a));
}

const factLabel = (key: string) => FACT_SCHEMA.find((f) => f.key === key)?.label ?? key;

export function buildCertificationPackage(input: CertificationInput): CertificationPackage {
  const { run, rules, master, agents, observations, baselines } = input;
  const items = new Map<string, RuleEvaluationItem>(run.results.map((r) => [r.ruleId, r]));
  const activeRules = rules.filter((r) => r.status === 'ACTIVE');

  // 기준 목록: 공식 목록이 있으면 그것을, 없으면 규칙에 연결된 검증 가능한 코드만 사용한다 (목록을 지어내지 않음)
  const base: ControlMaster[] = master ?? uniqueRuleControls(activeRules);
  const codes = new Set(base.map((c) => c.code));

  const criteria: CriterionRow[] = base.map((c) => {
    const linked = activeRules.filter((r) => r.ismspControlCode === c.code);
    const results = linked.map((r) => items.get(r.ruleId)).filter((x): x is RuleEvaluationItem => !!x);
    const levels = linked.map(ruleAutomationLevel);
    const automation: CriterionRow['automation'] =
      linked.length === 0 ? 'NO_RULE' : levels.every((l) => l === 'AUTO') ? 'AUTO' : levels.some((l) => l !== 'MANUAL') ? 'PARTIAL' : 'MANUAL';

    const evidence: EvidenceItem[] = [];
    const docs: CriterionRow['uploadedDocuments'] = [];
    const seen = new Set<string>();
    for (const res of results) {
      for (const [factKey, obs] of Object.entries(res.observedFacts)) {
        if (seen.has(factKey)) continue;
        seen.add(factKey);
        const agentObs = observations.filter((o) => o.factKey === factKey);
        if (agentObs.length > 0) {
          for (const o of agentObs) {
            evidence.push({ factKey, factLabel: factLabel(factKey), value: o.value, source: `AGENT (${o.collectorName})`, collectedAt: o.collectedAt, target: `${o.hostIdentifier} ${o.targetResource}`, sha256: o.evidenceSha256 });
          }
        } else {
          evidence.push({ factKey, factLabel: factLabel(factKey), value: obs.value, source: obs.source, collectedAt: run.executedAt, target: '-', sha256: '' });
        }
      }
      if (res.evidenceStatus?.attached) {
        docs.push({ fileName: res.evidenceStatus.fileName ?? '', approvedDate: res.evidenceStatus.approvedDate, expiresDate: res.evidenceStatus.expiresDate, sha256: res.evidenceStatus.sha256 });
      }
    }

    const gaps: string[] = [];
    for (const res of results) {
      for (const q of res.dataQuality ?? []) gaps.push(`${res.ruleId}: ${q.factKey} ${q.issue} (${q.detail})`);
      if (res.status !== 'PASS' && res.status !== 'N/A') gaps.push(`${res.ruleId}: ${res.remediation.action}`);
    }
    if (linked.length === 0) gaps.push('자동 판정 규칙 없음 — 정책·절차·운영 기록 등 증적을 수동으로 제출해야 합니다.');

    return {
      code: c.code,
      name: c.name,
      domain: c.domain,
      status: worst(results.map((r) => r.status)),
      automation,
      ruleIds: linked.map((r) => r.ruleId),
      reasons: results.map((r) => `${r.ruleId}: ${r.reason}`),
      evidence,
      uploadedDocuments: docs,
      laws: Array.from(new Set(results.flatMap((r) => r.lawReferences.map((l) => `${l.lawName} ${l.article}`)))),
      gaps,
      manualSubmission: '',
    };
  });

  const unverified = activeRules.filter((r) => !codes.has(r.ismspControlCode));
  const notices = [
    '본 자료는 내부 자동 점검 결과를 심사 제출 형식으로 정리한 참고 자료이며, 공식 인증심사나 법률 자문을 대체하지 않습니다.',
    '자동 증적은 기술적 설정값에 한합니다. 정책·조직·교육·위험평가 등 문서·절차 기준은 담당자가 증적을 직접 제출해야 합니다(표의 "수동 제출" 열).',
  ];
  if (!master) {
    notices.push('공식 통제항목 목록(docs/ismsp-controls.csv)이 없어 101개 기준 전체표를 만들 수 없습니다. 규칙에 연결된 검증 가능한 코드만 표시했으며, 목록을 추가하면 101개 전체 행이 생성됩니다.');
  }
  if (unverified.length > 0) {
    notices.push(`통제코드 미검증 규칙 ${unverified.length}건(${unverified.map((r) => r.ruleId).join(', ')})은 기준별 표에 연결되지 않았습니다.`);
  }

  const dq = { missing: 0, stale: 0, defaultValue: 0, manualOverride: 0 };
  for (const r of run.results) {
    for (const q of r.dataQuality ?? []) {
      if (q.issue === 'MISSING') dq.missing += 1;
      else if (q.issue === 'STALE') dq.stale += 1;
      else if (q.issue === 'DEFAULT_VALUE') dq.defaultValue += 1;
      else dq.manualOverride += 1;
    }
  }

  return {
    generatedAt: input.generatedAt ?? new Date().toISOString(),
    company: run.companyName,
    evaluationId: run.id,
    evaluatedAt: run.executedAt,
    rulesetVersion: run.rulesetVersion,
    lawBaselineVersion: run.lawBaselineVersion,
    masterLoaded: master !== null,
    provenance: input.provenance,
    notices,
    operationStatus: {
      summary: run.summary,
      dataQuality: dq,
      agents: agents.map((a) => ({
        name: a.displayName,
        type: a.agentType,
        zone: a.networkZone,
        health: a.healthState,
        lastReportAt: a.lastReportAt,
        collectors: a.collectors.map((c) => `${c.collectorName}:${c.state.replace('COLLECTOR_STATE_', '')}`).join(', '),
      })),
    },
    specification: {
      networkZones: Array.from(new Set(agents.map((a) => a.networkZone))).sort(),
      rules: activeRules.map((r) => ({
        ruleId: r.ruleId,
        title: r.title,
        code: r.ismspControlCode,
        domain: r.domain,
        severity: r.severity,
        status: r.status,
        automation: ruleAutomationLevel(r),
        facts: Array.from(new Set([...(r.evaluation.all ?? []), ...(r.evaluation.any ?? [])].map((c) => c.fact))),
        laws: r.lawReferences.map((l) => `${l.lawName} ${l.article}`),
      })),
      facts: FACT_SCHEMA.map((f) => ({ key: f.key, label: f.label, section: f.section, type: f.type, collection: f.defaultValue === null && !f.required ? '자동 수집 우선' : '수동 입력' })),
      laws: baselines.map((l) => ({ lawName: l.lawName, version: l.currentVersion, effectiveDate: l.effectiveDate, articles: l.keyArticlesCount, source: l.sourceMode })),
    },
    criteria,
    coverage: {
      criteriaTotal: criteria.length,
      withAutoEvidence: criteria.filter((c) => c.evidence.length > 0).length,
      manualOnly: criteria.filter((c) => c.evidence.length === 0).length,
    },
  };
}

function uniqueRuleControls(rules: EvaluationRule[]): ControlMaster[] {
  const map = new Map<string, ControlMaster>();
  for (const r of rules) {
    if (/^\d+(\.\d+){1,2}$/.test(r.ismspControlCode) && !map.has(r.ismspControlCode)) {
      map.set(r.ismspControlCode, { code: r.ismspControlCode, name: r.ismspControlName, domain: r.domain });
    }
  }
  return Array.from(map.values()).sort((a, b) => a.code.localeCompare(b.code, undefined, { numeric: true }));
}

const HEADER_STYLE = { font: { bold: true, color: { argb: 'FFFFFFFF' } }, fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F172A' } } } as const;

function styled(sheet: ExcelJS.Worksheet): void {
  const row = sheet.getRow(1);
  row.font = HEADER_STYLE.font;
  row.fill = HEADER_STYLE.fill as ExcelJS.Fill;
  sheet.views = [{ state: 'frozen', ySplit: 1 }];
}

const fmt = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v));

export async function generateCertificationExcel(pkg: CertificationPackage): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'AuditPulse-ISMS-P';
  wb.created = new Date(pkg.generatedAt);

  const guide = wb.addWorksheet('안내');
  guide.columns = [{ header: '항목', key: 'k', width: 24 }, { header: '내용', key: 'v', width: 100 }];
  styled(guide);
  guide.addRows([
    { k: '대상 기업', v: pkg.company },
    { k: '생성 시각', v: pkg.generatedAt },
    { k: '기준 평가', v: `${pkg.evaluationId} (${pkg.evaluatedAt})` },
    { k: '규칙셋 / 법령 기준', v: `${pkg.rulesetVersion} / ${pkg.lawBaselineVersion}` },
    { k: '기준 목록', v: pkg.masterLoaded ? `공식 목록 ${pkg.coverage.criteriaTotal}개 기준` : '공식 목록 미적재 (부분 표)' },
    { k: '자동 증적 보유 / 수동 제출 필요', v: `${pkg.coverage.withAutoEvidence} / ${pkg.coverage.manualOnly}` },
    ...pkg.notices.map((n, i) => ({ k: `유의사항 ${i + 1}`, v: n })),
    ...(pkg.provenance ? provenanceLines(pkg.provenance).map((l, i) => ({ k: i === 0 ? '출처 요약' : '', v: l })) : []),
  ]);

  const op = wb.addWorksheet('1.관리체계 운영현황');
  op.columns = [{ header: '항목', key: 'k', width: 34 }, { header: '값', key: 'v', width: 70 }];
  styled(op);
  const s = pkg.operationStatus.summary;
  op.addRows([
    { k: '종합 준수율', v: `${s.complianceRate}%` },
    { k: '전체 / 적용 / N/A', v: `${s.totalRules} / ${s.applicableRules} / ${s.naCount}` },
    { k: '충족 / 임박 / 부분 / 미충족 / 판정불가', v: `${s.passCount} / ${s.warnCount} / ${s.partialCount} / ${s.failCount} / ${s.unknownCount ?? 0}` },
    { k: '데이터 품질 (누락/만료/기본값/수동재정)', v: `${pkg.operationStatus.dataQuality.missing} / ${pkg.operationStatus.dataQuality.stale} / ${pkg.operationStatus.dataQuality.defaultValue} / ${pkg.operationStatus.dataQuality.manualOverride}` },
    {},
    ...s.domainSummaries.map((d) => ({ k: d.domain, v: `${d.complianceRate}% (충족 ${d.pass}, 임박 ${d.warn}, 미충족 ${d.fail + d.partial}, 판정불가 ${d.unknown ?? 0}, N/A ${d.na})` })),
    {},
    { k: '[수집 에이전트]', v: '이름 | 유형 | 망 구간 | 상태 | 최근 보고 | 수집기' },
    ...pkg.operationStatus.agents.map((a) => ({ k: a.name, v: `${a.type} | ${a.zone} | ${a.health} | ${a.lastReportAt ?? '-'} | ${a.collectors}` })),
  ]);

  const spec = wb.addWorksheet('2.관리체계 명세서');
  spec.columns = [
    { header: '규칙 ID', key: 'id', width: 16 }, { header: '통제코드', key: 'code', width: 10 }, { header: '영역', key: 'domain', width: 26 },
    { header: '점검 항목', key: 'title', width: 40 }, { header: '심각도', key: 'sev', width: 10 }, { header: '자동화', key: 'auto', width: 10 },
    { header: '사용 팩트', key: 'facts', width: 50 }, { header: '근거 법령', key: 'laws', width: 40 },
  ];
  styled(spec);
  for (const r of pkg.specification.rules) {
    spec.addRow({ id: r.ruleId, code: r.code, domain: r.domain, title: r.title, sev: r.severity, auto: r.automation, facts: r.facts.join(', '), laws: r.laws.join('; ') });
  }
  spec.addRow({});
  spec.addRow({ id: '[적용 법령·고시]' });
  for (const l of pkg.specification.laws) spec.addRow({ id: l.lawName, title: `${l.version} (시행 ${l.effectiveDate}, 조문 ${l.articles}, ${l.source})` });
  spec.addRow({});
  spec.addRow({ id: '[망 구간]', title: pkg.specification.networkZones.join(', ') || '-' });

  const ev = wb.addWorksheet('3.기준별 이행 증적');
  ev.columns = [
    { header: '통제코드', key: 'code', width: 10 }, { header: '기준명', key: 'name', width: 26 }, { header: '영역', key: 'domain', width: 22 },
    { header: '자동 판정', key: 'status', width: 12 }, { header: '자동화 수준', key: 'auto', width: 11 }, { header: '연결 규칙', key: 'rules', width: 22 },
    { header: '판정 근거', key: 'reasons', width: 46 }, { header: '자동 증적 (값 / 출처 / 수집시각 / 대상 / SHA-256)', key: 'evidence', width: 70 },
    { header: '첨부 문서', key: 'docs', width: 36 }, { header: '근거 법령', key: 'laws', width: 30 }, { header: '미비·조치 사항', key: 'gaps', width: 50 },
    { header: '수동 제출 증적 (담당자 기입)', key: 'manual', width: 36 },
  ];
  styled(ev);
  for (const c of pkg.criteria) {
    ev.addRow({
      code: c.code, name: c.name, domain: c.domain, status: c.status ?? '수동 증적 필요', auto: c.automation, rules: c.ruleIds.join(', '),
      reasons: c.reasons.join('\n'),
      evidence: c.evidence.map((e) => `${e.factLabel}=${fmt(e.value)} / ${e.source} / ${e.collectedAt} / ${e.target} / ${e.sha256 || '-'}`).join('\n'),
      docs: c.uploadedDocuments.map((d) => `${d.fileName} (승인 ${d.approvedDate ?? '-'}, 만료 ${d.expiresDate ?? '-'})`).join('\n'),
      laws: c.laws.join('; '), gaps: c.gaps.join('\n'), manual: c.manualSubmission,
    }).alignment = { wrapText: true, vertical: 'top' };
  }

  return Buffer.from(await wb.xlsx.writeBuffer());
}

export function generateCertificationMarkdown(pkg: CertificationPackage): string {
  const s = pkg.operationStatus.summary;
  const out: string[] = [
    `# ISMS-P 심사 제출 자료 — ${pkg.company}`,
    '',
    `- 생성: ${pkg.generatedAt} / 기준 평가 ${pkg.evaluationId} (${pkg.evaluatedAt})`,
    `- 규칙셋 ${pkg.rulesetVersion} / 법령 기준 ${pkg.lawBaselineVersion}`,
    '',
    ...pkg.notices.map((n) => `> ${n}`),
    '',
    ...(pkg.provenance ? ['> **출처 요약**', ...provenanceLines(pkg.provenance).map((l) => `> - ${l}`), ''] : []),
    '## 1. 관리체계 운영현황',
    '',
    `- 종합 준수율 **${s.complianceRate}%** (충족 ${s.passCount}, 임박 ${s.warnCount}, 부분 ${s.partialCount}, 미충족 ${s.failCount}, 판정불가 ${s.unknownCount ?? 0}, N/A ${s.naCount})`,
    ...s.domainSummaries.map((d) => `- ${d.domain}: ${d.complianceRate}%`),
    '',
    '| 에이전트 | 유형 | 망 구간 | 상태 | 최근 보고 | 수집기 |',
    '| --- | --- | --- | --- | --- | --- |',
    ...pkg.operationStatus.agents.map((a) => `| ${a.name} | ${a.type} | ${a.zone} | ${a.health} | ${a.lastReportAt ?? '-'} | ${a.collectors} |`),
    '',
    '## 2. 관리체계 명세서',
    '',
    '| 규칙 | 통제코드 | 점검 항목 | 자동화 | 사용 팩트 |',
    '| --- | --- | --- | --- | --- |',
    ...pkg.specification.rules.map((r) => `| ${r.ruleId} | ${r.code} | ${r.title} | ${r.automation} | ${r.facts.join(', ')} |`),
    '',
    '적용 법령: ' + pkg.specification.laws.map((l) => `${l.lawName}(${l.version})`).join(', '),
    '',
    `## 3. 기준별 이행 증적 (${pkg.coverage.criteriaTotal}개 기준, 자동 증적 ${pkg.coverage.withAutoEvidence}개, 수동 제출 필요 ${pkg.coverage.manualOnly}개)`,
    '',
  ];
  for (const c of pkg.criteria) {
    out.push(`### ${c.code} ${c.name} — ${c.status ?? '수동 증적 필요'}`, '');
    if (c.ruleIds.length > 0) out.push(`- 규칙: ${c.ruleIds.join(', ')} (${c.automation})`);
    for (const r of c.reasons) out.push(`- 판정: ${r}`);
    for (const e of c.evidence) out.push(`- 증적: ${e.factLabel}=${fmt(e.value)} · ${e.source} · ${e.collectedAt}${e.sha256 ? ` · sha256 ${e.sha256}` : ''}`);
    for (const d of c.uploadedDocuments) out.push(`- 첨부: ${d.fileName} (만료 ${d.expiresDate ?? '-'})`);
    for (const g of c.gaps) out.push(`- 미비: ${g}`);
    out.push('');
  }
  return out.join('\n');
}

import type { EvaluationRun, LawBaseline } from '../types.js';
import { provenanceLines, type Provenance } from '../engine/provenance.js';

export function generateJsonReport(evaluation: EvaluationRun, lawBaselines: LawBaseline[], provenance?: Provenance): string {
  const payload = {
    reportSchemaVersion: '1.0.0',
    generatedAt: new Date().toISOString(),
    disclaimer:
      '본 리포트는 정형화된 현황 데이터와 등록된 법령 규칙을 기반으로 자동 산출된 내부 자체 점검 자료이며, 법률 자문 또는 공인 인증심사 결과를 대체하지 않습니다.',
    provenance,
    lawBaselines,
    evaluation,
  };
  return JSON.stringify(payload, null, 2);
}

export function generateMarkdownReport(evaluation: EvaluationRun, lawBaselines: LawBaseline[], provenance?: Provenance): string {
  const { summary } = evaluation;
  const lines: string[] = [];

  lines.push(`# AuditPulse ISMS-P 자동 진단 리포트`);
  lines.push('');
  lines.push(`- **대상 기업**: ${evaluation.companyName}`);
  lines.push(`- **평가 ID**: \`${evaluation.id}\``);
  lines.push(`- **실행 시각**: ${evaluation.executedAt}`);
  lines.push(`- **트리거**: ${evaluation.trigger}`);
  lines.push(`- **규칙셋 / 법령 기준**: \`${evaluation.rulesetVersion}\` / \`${evaluation.lawBaselineVersion}\``);
  lines.push('');
  if (provenance) {
    lines.push('> **출처 요약**');
    for (const l of provenanceLines(provenance)) lines.push(`> - ${l}`);
    lines.push('');
  }
  lines.push(`## 1. 종합 요약`);
  lines.push('');
  lines.push(`| 지표 | 결과 |`);
  lines.push(`| --- | --- |`);
  lines.push(`| 종합 준수율 | **${summary.complianceRate}%** |`);
  lines.push(`| 적용 대상 / 전체 규칙 | ${summary.applicableRules} / ${summary.totalRules} (N/A ${summary.naCount}) |`);
  lines.push(`| 충족 (PASS) | ${summary.passCount}건 |`);
  lines.push(`| 만료 임박 (WARN) | ${summary.warnCount}건 |`);
  lines.push(`| 부분충족 (PARTIAL) | ${summary.partialCount}건 |`);
  lines.push(`| 판정 불가 (UNKNOWN, 입력·수집 필요) | ${summary.unknownCount ?? 0}건 |`);
  lines.push(`| 미충족 (FAIL) | ${summary.failCount}건 (Critical ${summary.criticalFailCount}, High ${summary.highFailCount}) |`);
  lines.push('');
  lines.push(`## 2. 영역별 준수 현황`);
  lines.push('');
  lines.push(`| ISMS-P 영역 | 적용/전체 | 충족 | 임박 | 미충족 | 준수율 |`);
  lines.push(`| --- | --- | --- | --- | --- | --- |`);
  for (const d of summary.domainSummaries) {
    lines.push(
      `| ${d.domain} | ${d.applicable}/${d.total} | ${d.pass} | ${d.warn} | ${d.fail + d.partial} | **${d.complianceRate}%** |`,
    );
  }

  const gaps = evaluation.results.filter(
    (r) => r.status === 'FAIL' || r.status === 'PARTIAL' || r.status === 'WARN' || r.status === 'UNKNOWN',
  );
  lines.push('');
  lines.push(`## 3. 미충족·만료임박·판정불가 항목 상세 (${gaps.length}건)`);
  lines.push('');
  if (gaps.length === 0) {
    lines.push(`현재 적용 대상 모든 항목이 충족 상태입니다.`);
  } else {
    for (const item of gaps) {
      const laws = item.lawReferences.map((l) => `${l.lawName} ${l.article}`).join(', ');
      lines.push(`### [${item.status}] (${item.ismspControlCode}) ${item.title}`);
      lines.push(`- **심각도**: ${item.severity}`);
      lines.push(`- **판정 사유**: ${item.reason}`);
      lines.push(`- **법령 근거**: ${laws}`);
      lines.push(`- **보완 권고**: ${item.remediation.action}`);
      lines.push('');
    }
  }

  lines.push(`## 4. 전체 통제항목 판정 매트릭스`);
  lines.push('');
  lines.push(`| 코드 | 항목명 | 상태 | 심각도 | 법령 근거 |`);
  lines.push(`| --- | --- | --- | --- | --- |`);
  for (const item of evaluation.results) {
    const laws = item.lawReferences.map((l) => `${l.lawName} ${l.article}`).join(', ');
    lines.push(`| ${item.ismspControlCode} | ${item.title} | **${item.status}** | ${item.severity} | ${laws} |`);
  }

  lines.push('');
  lines.push(`## 5. 적용 법령 기준`);
  lines.push('');
  for (const law of lawBaselines) {
    lines.push(`- **${law.lawName}**: ${law.currentVersion} (시행일 ${law.effectiveDate}, 수집모드: ${law.sourceMode})`);
  }
  lines.push('');
  lines.push(
    `> **면책 고지**: 본 문서는 정형화된 현황 데이터와 등록된 법령 규칙을 기반으로 자동 생성된 자체 점검 참고 자료이며, 법률 자문 또는 공인 인증심사 결과를 대체하지 않습니다.`,
  );

  return lines.join('\n');
}

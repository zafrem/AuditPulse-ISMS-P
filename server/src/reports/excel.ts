import ExcelJS from 'exceljs';
import type { EvaluationRun, EvaluationStatus, LawBaseline } from '../types.js';
import { provenanceLines, type Provenance } from '../engine/provenance.js';

const STATUS_FILL: Record<EvaluationStatus, string> = {
  PASS: 'FFD1FAE5',
  WARN: 'FFFEF3C7',
  PARTIAL: 'FFFFEDD5',
  FAIL: 'FFFEE2E2',
  'N/A': 'FFF1F5F9',
  UNKNOWN: 'FFE0E7FF',
};

export async function generateExcelReport(
  evaluation: EvaluationRun,
  lawBaselines: LawBaseline[],
  provenance?: Provenance,
): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'AuditPulse-ISMS-P';
  wb.created = new Date();

  // Sheet 1: 경영진 요약
  const summarySheet = wb.addWorksheet('진단 요약');
  summarySheet.columns = [
    { header: '항목', key: 'metric', width: 32 },
    { header: '값', key: 'value', width: 42 },
  ];
  summarySheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  summarySheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F172A' } };

  const s = evaluation.summary;
  summarySheet.addRows([
    { metric: '대상 기업', value: evaluation.companyName },
    { metric: '평가 ID', value: evaluation.id },
    { metric: '실행 시각 (UTC)', value: evaluation.executedAt },
    { metric: '실행 트리거', value: evaluation.trigger },
    { metric: '규칙셋 버전', value: evaluation.rulesetVersion },
    { metric: '법령 기준 버전', value: evaluation.lawBaselineVersion },
    { metric: '종합 준수율 (%)', value: `${s.complianceRate}%` },
    { metric: '전체 / 적용 / 해당없음(N/A)', value: `${s.totalRules} / ${s.applicableRules} / ${s.naCount}` },
    { metric: '충족(PASS) / 만료임박(WARN)', value: `${s.passCount} / ${s.warnCount}` },
    { metric: '부분충족(PARTIAL) / 미충족(FAIL)', value: `${s.partialCount} / ${s.failCount}` },
    { metric: '판정 불가(UNKNOWN: 입력·수집 필요)', value: `${s.unknownCount ?? 0}` },
    {
      metric: '면책 고지',
      value: '본 자료는 내부 자체 점검용 자동 분석 결과이며 법률 자문이나 공식 인증심사를 대체하지 않습니다.',
    },
  ]);

  if (provenance) {
    summarySheet.addRow({});
    summarySheet.addRow({ metric: '[출처 요약]', value: '' }).font = { bold: true };
    for (const l of provenanceLines(provenance)) summarySheet.addRow({ metric: '', value: l });
  }

  summarySheet.addRow({});
  const domainHeader = summarySheet.addRow(['ISMS-P 영역', '준수율 / 세부 현황']);
  domainHeader.font = { bold: true };
  for (const d of s.domainSummaries) {
    summarySheet.addRow({
      metric: d.domain,
      value: `${d.complianceRate}% (충족 ${d.pass}, 임박 ${d.warn}, 미충족 ${d.fail + d.partial}, 판정불가 ${d.unknown ?? 0}, N/A ${d.na})`,
    });
  }

  // Sheet 2: ISMS-P 심사 매트릭스
  const matrixSheet = wb.addWorksheet('ISMS-P 심사 매트릭스');
  matrixSheet.columns = [
    { header: '규칙 ID', key: 'ruleId', width: 16 },
    { header: 'ISMS-P 영역', key: 'domain', width: 26 },
    { header: '통제코드', key: 'code', width: 10 },
    { header: '통제항목명', key: 'controlName', width: 22 },
    { header: '진단 항목', key: 'title', width: 38 },
    { header: '심각도', key: 'severity', width: 11 },
    { header: '판정 상태', key: 'status', width: 12 },
    { header: '관련 법령 조항', key: 'laws', width: 32 },
    { header: '현재 설정값 (출처)', key: 'observed', width: 34 },
    { header: '판정 사유', key: 'reason', width: 40 },
    { header: '증적 파일 / 만료일', key: 'evidence', width: 32 },
    { header: '보완 권고 조치', key: 'remediation', width: 46 },
  ];

  matrixSheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  matrixSheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F172A' } };
  matrixSheet.views = [{ state: 'frozen', ySplit: 1 }];

  for (const item of evaluation.results) {
    const observedText = Object.entries(item.observedFacts)
      .map(([k, v]) => `${k}=${JSON.stringify(v.value)} (${v.source})`)
      .join('; ');
    const lawsText = item.lawReferences.map((l) => `${l.lawName} ${l.article}`).join('; ');
    const evidenceText = item.evidenceStatus
      ? item.evidenceStatus.attached
        ? `${item.evidenceStatus.fileName} (만료: ${item.evidenceStatus.expiresDate}, D-${item.evidenceStatus.daysRemaining})`
        : '미첨부'
      : '-';

    const row = matrixSheet.addRow({
      ruleId: item.ruleId,
      domain: item.domain,
      code: item.ismspControlCode,
      controlName: item.ismspControlName,
      title: item.title,
      severity: item.severity,
      status: item.status,
      laws: lawsText,
      observed: observedText,
      reason: item.reason,
      evidence: evidenceText,
      remediation: item.status === 'PASS' || item.status === 'N/A' ? '-' : item.remediation.action,
    });

    const statusCell = row.getCell('status');
    statusCell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: STATUS_FILL[item.status] },
    };
    statusCell.font = { bold: true };
  }

  // Sheet 3: 적용 법령 기준
  const lawSheet = wb.addWorksheet('적용 법령 기준');
  lawSheet.columns = [
    { header: '법령 ID', key: 'lawId', width: 14 },
    { header: '법령 / 고시명', key: 'lawName', width: 42 },
    { header: '현재 버전', key: 'currentVersion', width: 34 },
    { header: '시행일', key: 'effectiveDate', width: 14 },
    { header: '최근 동기화 시각', key: 'lastSyncedAt', width: 26 },
    { header: '수집 모드', key: 'sourceMode', width: 18 },
  ];
  lawSheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  lawSheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F172A' } };
  for (const l of lawBaselines) {
    lawSheet.addRow(l);
  }

  const arrayBuffer = await wb.xlsx.writeBuffer();
  return Buffer.from(arrayBuffer);
}

function escapeCsvCell(value: string): string {
  if (/[",\n\r]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

export function generateCsvReport(evaluation: EvaluationRun): string {
  const headers = [
    '규칙ID',
    'ISMS-P영역',
    '통제코드',
    '통제항목명',
    '진단항목',
    '심각도',
    '판정상태',
    '관련법령조항',
    '판정사유',
    '증적파일',
    '증적만료일',
    '보완권고',
  ];

  const rows = evaluation.results.map((item) => [
    item.ruleId,
    item.domain,
    item.ismspControlCode,
    item.ismspControlName,
    item.title,
    item.severity,
    item.status,
    item.lawReferences.map((l) => `${l.lawName} ${l.article}`).join(' | '),
    item.reason,
    item.evidenceStatus?.fileName ?? '',
    item.evidenceStatus?.expiresDate ?? '',
    item.status === 'PASS' || item.status === 'N/A' ? '' : item.remediation.action,
  ]);

  const csvBody = [headers, ...rows].map((row) => row.map(escapeCsvCell).join(',')).join('\r\n');
  // UTF-8 BOM 포함 (Excel 한글 깨짐 방지)
  return `\uFEFF${csvBody}`;
}

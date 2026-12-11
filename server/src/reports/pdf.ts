import fs from 'node:fs';
import PDFDocument from 'pdfkit';
import type { EvaluationRun, LawBaseline, RuleEvaluationItem } from '../types.js';
import type { Provenance } from '../engine/provenance.js';

const CANDIDATE_KOREAN_FONTS = [
  process.env.PDF_FONT_PATH,
  '/System/Library/Fonts/Supplemental/AppleGothic.ttf',
  '/Library/Fonts/NanumGothic.ttf',
  '/usr/share/fonts/truetype/nanum/NanumGothic.ttf',
  '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc',
].filter((p): p is string => Boolean(p));

function resolveKoreanFont(): string | null {
  for (const fontPath of CANDIDATE_KOREAN_FONTS) {
    if (fs.existsSync(fontPath)) {
      return fontPath;
    }
  }
  return null;
}

const STATUS_LABEL: Record<RuleEvaluationItem['status'], string> = {
  PASS: '충족 (PASS)',
  WARN: '만료임박 (WARN)',
  PARTIAL: '부분충족 (PARTIAL)',
  FAIL: '미충족 (FAIL)',
  'N/A': '해당없음 (N/A)',
  UNKNOWN: '판정 불가 (UNKNOWN)',
};

const STATUS_COLOR: Record<RuleEvaluationItem['status'], string> = {
  PASS: '#0f766e',
  WARN: '#b45309',
  PARTIAL: '#c2410c',
  FAIL: '#b91c1c',
  'N/A': '#64748b',
  UNKNOWN: '#4338ca',
};

export async function generatePdfReport(
  evaluation: EvaluationRun,
  lawBaselines: LawBaseline[],
  provenance?: Provenance,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margin: 44,
      info: {
        Title: `AuditPulse ISMS-P 진단 리포트 - ${evaluation.companyName}`,
        Author: 'AuditPulse-ISMS-P',
      },
    });

    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const fontPath = resolveKoreanFont();
    if (fontPath) {
      doc.registerFont('Korean', fontPath);
      doc.font('Korean');
    }

    const { summary } = evaluation;

    // Header Banner
    doc.rect(0, 0, doc.page.width, 96).fill('#0f172a');
    doc.fillColor('#ffffff').fontSize(18).text('AuditPulse ISMS-P 법령·인증 자동 진단 리포트', 44, 28);
    doc
      .fillColor('#cbd5e1')
      .fontSize(9.5)
      .text(
        `대상 기업: ${evaluation.companyName}  |  평가 ID: ${evaluation.id}  |  실행 시각: ${evaluation.executedAt.slice(0, 19).replace('T', ' ')} UTC`,
        44,
        58,
      );
    doc.text(
      `규칙셋 버전: ${evaluation.rulesetVersion}  |  법령 기준 버전: ${evaluation.lawBaselineVersion}  |  트리거: ${evaluation.trigger}`,
      44,
      73,
    );

    if (provenance) {
      const e = provenance.evaluation;
      doc
        .fontSize(7.5)
        .fillColor('#94a3b8')
        .text(
          `출처: 스냅샷 ${e.postureSnapshotId} | 입력 해시 ${e.inputHash ? e.inputHash.slice(0, 16) : '기록 없음'} | 결과 해시 ${e.resultHash.slice(0, 16)} | 법령 스냅샷 ${provenance.laws.length}종 | 승인 템플릿 ${provenance.templates.length}종`,
          44,
          84,
          { lineBreak: false },
        );
    }

    doc.moveDown(2.8);
    doc.fillColor('#0f172a');

    // 1. 경영진 요약
    doc.fontSize(13).text('1. 경영진 요약 (Executive Summary)', 44, 114);
    doc.moveTo(44, 132).lineTo(doc.page.width - 44, 132).strokeColor('#cbd5e1').stroke();

    const kpiY = 144;
    const cardW = (doc.page.width - 88 - 32) / 5;
    const cards = [
      { label: '종합 준수율', value: `${summary.complianceRate}%`, color: summary.complianceRate >= 85 ? '#0f766e' : '#b91c1c' },
      { label: '적용 항목 (N/A 제외)', value: `${summary.applicableRules} / ${summary.totalRules}`, color: '#1e293b' },
      { label: '미충족 (FAIL/PARTIAL)', value: `${summary.failCount + summary.partialCount}건`, color: '#b91c1c' },
      { label: '만료 임박 (WARN)', value: `${summary.warnCount}건`, color: '#b45309' },
      { label: '판정 불가 (입력 필요)', value: `${summary.unknownCount ?? 0}건`, color: '#4338ca' },
    ];

    cards.forEach((card, i) => {
      const x = 44 + i * (cardW + 8);
      doc.roundedRect(x, kpiY, cardW, 56, 6).fillAndStroke('#f8fafc', '#e2e8f0');
      doc.fillColor('#475569').fontSize(8.5).text(card.label, x + 10, kpiY + 10, { width: cardW - 20 });
      doc.fillColor(card.color).fontSize(16).text(card.value, x + 10, kpiY + 28, { width: cardW - 20 });
    });

    // 영역별 준수 현황
    let y = 218;
    doc.fillColor('#0f172a').fontSize(12).text('2. ISMS-P 영역별 준수 현황', 44, y);
    y += 20;

    doc.rect(44, y, doc.page.width - 88, 22).fill('#e2e8f0');
    doc.fillColor('#0f172a').fontSize(9);
    doc.text('ISMS-P 영역', 52, y + 6);
    doc.text('적용/전체', 260, y + 6);
    doc.text('충족', 325, y + 6);
    doc.text('임박', 365, y + 6);
    doc.text('미충족', 405, y + 6);
    doc.text('준수율', 465, y + 6);
    y += 22;

    for (const d of summary.domainSummaries) {
      doc.rect(44, y, doc.page.width - 88, 22).fillAndStroke('#ffffff', '#e2e8f0');
      doc.fillColor('#1e293b').fontSize(9);
      doc.text(d.domain, 52, y + 6, { width: 200 });
      doc.text(`${d.applicable}/${d.total}`, 260, y + 6);
      doc.fillColor('#0f766e').text(`${d.pass}`, 325, y + 6);
      doc.fillColor('#b45309').text(`${d.warn}`, 365, y + 6);
      doc.fillColor('#b91c1c').text(`${d.fail + d.partial}`, 405, y + 6);
      doc.fillColor('#0f172a').text(`${d.complianceRate}%`, 465, y + 6);
      y += 22;
    }

    // 3. 우선 보완 과제 (FAIL / PARTIAL / WARN)
    y += 18;
    doc.fillColor('#0f172a').fontSize(12).text('3. 미충족 및 만료임박 항목 상세 (우선 보완 권고)', 44, y);
    y += 18;
    doc.moveTo(44, y).lineTo(doc.page.width - 44, y).strokeColor('#cbd5e1').stroke();
    y += 10;

    const actionItems = evaluation.results.filter(
      (r) => r.status === 'FAIL' || r.status === 'PARTIAL' || r.status === 'WARN' || r.status === 'UNKNOWN',
    );

    if (actionItems.length === 0) {
      doc.fillColor('#0f766e').fontSize(10).text('현재 적용 대상 모든 ISMS-P 통제항목이 충족 상태입니다.', 44, y);
      y += 24;
    } else {
      for (const item of actionItems) {
        if (y > doc.page.height - 130) {
          doc.addPage();
          if (fontPath) doc.font('Korean');
          y = 48;
        }

        const laws = item.lawReferences.map((l) => `${l.lawName} ${l.article}`).join(', ');
        doc.fillColor(STATUS_COLOR[item.status]).fontSize(9.5).text(
          `[${STATUS_LABEL[item.status]}] [${item.severity}] (${item.ismspControlCode}) ${item.title}`,
          44,
          y,
          { width: doc.page.width - 88 },
        );
        y = doc.y + 3;
        doc.fillColor('#334155').fontSize(8.5).text(`• 판정 사유: ${item.reason}`, 54, y, { width: doc.page.width - 98 });
        y = doc.y + 2;
        doc.text(`• 법령 근거: ${laws}`, 54, y, { width: doc.page.width - 98 });
        y = doc.y + 2;
        doc.fillColor('#0f172a').text(`• 보완 권고: ${item.remediation.action}`, 54, y, { width: doc.page.width - 98 });
        y = doc.y + 10;
      }
    }

    // 4. 전체 항목 진단 요약
    if (y > doc.page.height - 160) {
      doc.addPage();
      if (fontPath) doc.font('Korean');
      y = 48;
    } else {
      y += 8;
    }
    doc.fillColor('#0f172a').fontSize(12).text('4. 전체 통제항목 판정 목록', 44, y);
    y += 20;

    for (const item of evaluation.results) {
      if (y > doc.page.height - 65) {
        doc.addPage();
        if (fontPath) doc.font('Korean');
        y = 48;
      }
      doc.fillColor(STATUS_COLOR[item.status]).fontSize(8.5).text(STATUS_LABEL[item.status], 44, y, { width: 92 });
      doc.fillColor('#0f172a').text(`${item.ismspControlCode}`, 140, y, { width: 42 });
      doc.text(item.title, 184, y, { width: doc.page.width - 230 });
      y = Math.max(doc.y, y + 14) + 3;
    }

    // 5. 적용 법령 기준 및 면책 조항
    if (y > doc.page.height - 150) {
      doc.addPage();
      if (fontPath) doc.font('Korean');
      y = 48;
    } else {
      y += 14;
    }

    doc.fillColor('#0f172a').fontSize(11).text('5. 적용 법령 기준일 및 면책 고지', 44, y);
    y += 16;
    doc.fillColor('#475569').fontSize(8.5);
    for (const law of lawBaselines) {
      doc.text(`• ${law.lawName} — ${law.currentVersion} (시행일: ${law.effectiveDate}, 모드: ${law.sourceMode})`, 48, y);
      y = doc.y + 2;
    }
    y += 8;
    doc
      .fillColor('#64748b')
      .fontSize(8)
      .text(
        '※ 면책 고지: 본 리포트는 정형화된 내부 현황 데이터와 등록된 법령 규칙을 기반으로 자동 생성된 자체 점검 참고 자료이며, 법률 자문 또는 공인 인증심사기관(KISA 등)의 공식 심사 결과를 대체하지 않습니다.',
        44,
        y,
        { width: doc.page.width - 88 },
      );

    doc.end();
  });
}

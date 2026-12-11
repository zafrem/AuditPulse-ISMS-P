import React, { useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Download,
  FileSpreadsheet,
  FileText,
  Play,
  ShieldAlert,
  XCircle,
} from 'lucide-react';
import { api } from '../api';
import type { EvaluationHistoryItem, EvaluationRun, RuleEvaluationItem, SchedulerStatus } from '../types';

interface DashboardProps {
  evaluation: EvaluationRun | null;
  history: EvaluationHistoryItem[];
  scheduler: SchedulerStatus | null;
  onRunNow: () => Promise<void>;
  onSelectHistory: (id: string) => Promise<void>;
  onUpdateScheduler: (payload: { enabled?: boolean; intervalSeconds?: number }) => Promise<void>;
}

const STATUS_BADGE: Record<RuleEvaluationItem['status'], { label: string; cls: string }> = {
  PASS: { label: '충족 (PASS)', cls: 'badge-pass' },
  WARN: { label: '만료임박 (WARN)', cls: 'badge-warn' },
  PARTIAL: { label: '부분충족', cls: 'badge-partial' },
  FAIL: { label: '미충족 (FAIL)', cls: 'badge-fail' },
  'N/A': { label: '해당없음', cls: 'badge-na' },
  UNKNOWN: { label: '판정불가 (입력필요)', cls: 'badge-unknown' },
};

export const Dashboard: React.FC<DashboardProps> = ({
  evaluation,
  history,
  scheduler,
  onRunNow,
  onSelectHistory,
  onUpdateScheduler,
}) => {
  const [filterStatus, setFilterStatus] = useState<string>('ALL');
  const [selectedItem, setSelectedItem] = useState<RuleEvaluationItem | null>(null);
  const [busy, setBusy] = useState(false);

  const filteredResults = useMemo(() => {
    if (!evaluation) return [];
    if (filterStatus === 'ALL') return evaluation.results;
    if (filterStatus === 'ISSUES') {
      return evaluation.results.filter(
        (r) => r.status === 'FAIL' || r.status === 'PARTIAL' || r.status === 'WARN' || r.status === 'UNKNOWN',
      );
    }
    return evaluation.results.filter((r) => r.status === filterStatus);
  }, [evaluation, filterStatus]);

  if (!evaluation) {
    return <div className="card">평가 데이터를 불러오는 중입니다...</div>;
  }

  const { summary } = evaluation;

  const handleRun = async () => {
    setBusy(true);
    try {
      await onRunNow();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stack-lg">
      {/* 상단 상시 모니터링 & 원클릭 리포트 바 */}
      <div className="card control-bar">
        <div className="control-bar-left">
          <div className="monitor-pill">
            <Activity size={16} className={scheduler?.enabled ? 'pulse-green' : 'text-muted'} />
            <span>
              상시 자동 분석:{' '}
              <strong>{scheduler?.enabled ? `활성 (매 ${scheduler.intervalSeconds}초)` : '일시중지'}</strong>
            </span>
          </div>
          {scheduler && (
            <div className="monitor-controls">
              <button
                className="btn btn-sm btn-outline"
                onClick={() => onUpdateScheduler({ enabled: !scheduler.enabled })}
              >
                {scheduler.enabled ? '일시중지' : '상시 감시 시작'}
              </button>
              <select
                className="select-sm"
                value={scheduler.intervalSeconds}
                onChange={(e) => onUpdateScheduler({ intervalSeconds: Number(e.target.value) })}
              >
                <option value={30}>30초 (데모)</option>
                <option value={300}>5분 주기</option>
                <option value={3600}>1시간 주기</option>
                <option value={86400}>24시간 주기</option>
              </select>
              <button className="btn btn-sm btn-primary" onClick={handleRun} disabled={busy}>
                <Play size={14} /> {busy ? '분석 중...' : '지금 즉시 분석'}
              </button>
            </div>
          )}
        </div>

        <div className="report-bar">
          <span className="report-label">리포트 즉시 추출:</span>
          <button type="button" className="btn btn-sm btn-report" onClick={() => void api.downloadReport(evaluation.id, 'pdf')}>
            <FileText size={14} /> PDF
          </button>
          <button type="button" className="btn btn-sm btn-report" onClick={() => void api.downloadReport(evaluation.id, 'xlsx')}>
            <FileSpreadsheet size={14} /> Excel
          </button>
          <button type="button" className="btn btn-sm btn-outline" onClick={() => void api.downloadReport(evaluation.id, 'csv')}>
            <Download size={14} /> CSV
          </button>
          <button type="button" className="btn btn-sm btn-outline" onClick={() => void api.downloadReport(evaluation.id, 'md')}>
            <Download size={14} /> Markdown
          </button>
          <button type="button" className="btn btn-sm btn-outline" onClick={() => void api.downloadReport(evaluation.id, 'json')}>
            <Download size={14} /> JSON
          </button>
          <span className="report-label">심사 제출 자료:</span>
          <button type="button" className="btn btn-sm btn-report" onClick={() => void api.downloadCertification('xlsx')}>
            <FileSpreadsheet size={14} /> 운영현황·명세서·이행증적 (Excel)
          </button>
          <button type="button" className="btn btn-sm btn-outline" onClick={() => void api.downloadCertification('md')}>
            <Download size={14} /> Markdown
          </button>
        </div>
      </div>

      {/* KPI 카드 */}
      <div className="kpi-grid">
        <div className="card kpi-card">
          <div className="kpi-title">종합 준수율 ({evaluation.companyName})</div>
          <div className="kpi-value-row">
            <span className={`kpi-value ${summary.complianceRate >= 85 ? 'text-pass' : 'text-fail'}`}>
              {summary.complianceRate}%
            </span>
            {summary.deltaRate !== null && summary.deltaRate !== 0 && (
              <span className={`delta-chip ${summary.deltaRate > 0 ? 'badge-pass' : 'badge-fail'}`}>
                {summary.deltaRate > 0 ? `+${summary.deltaRate}%p` : `${summary.deltaRate}%p`}
              </span>
            )}
          </div>
          <div className="kpi-sub">
            적용 대상 {summary.applicableRules}건 / 전체 {summary.totalRules}건 (N/A {summary.naCount}건 자동 제외 · 판정불가 {summary.unknownCount ?? 0}건은 미충족과 동일하게 분모 포함)
          </div>
        </div>

        <div className="card kpi-card">
          <div className="kpi-title">충족 (PASS)</div>
          <div className="kpi-value-row">
            <CheckCircle2 size={24} className="text-pass" />
            <span className="kpi-value text-pass">{summary.passCount}건</span>
          </div>
          <div className="kpi-sub">정형 기준 및 증적 유효기간 충족</div>
        </div>

        <div className="card kpi-card">
          <div className="kpi-title">미충족 (FAIL / PARTIAL)</div>
          <div className="kpi-value-row">
            <XCircle size={24} className="text-fail" />
            <span className="kpi-value text-fail">{summary.failCount + summary.partialCount}건</span>
          </div>
          <div className="kpi-sub">
            Critical {summary.criticalFailCount}건 · High {summary.highFailCount}건
          </div>
        </div>

        <div className="card kpi-card">
          <div className="kpi-title">증적 만료 임박 (WARN)</div>
          <div className="kpi-value-row">
            <AlertTriangle size={24} className="text-warn" />
            <span className="kpi-value text-warn">{summary.warnCount}건</span>
          </div>
          <div className="kpi-sub">D-30 이내 갱신 필요 항목 자동 감지</div>
        </div>
      </div>

      {/* 영역별 준수율 & 실행 이력 */}
      <div className="two-col">
        <div className="card">
          <h3 className="card-title">ISMS-P 3대 영역별 준수 현황</h3>
          <div className="domain-list">
            {summary.domainSummaries.map((d) => (
              <div key={d.domain} className="domain-item">
                <div className="domain-head">
                  <strong>{d.domain}</strong>
                  <span>
                    <strong>{d.complianceRate}%</strong> (충족 {d.pass} · 임박 {d.warn} · 미충족 {d.fail + d.partial} ·
                    판정불가 {d.unknown ?? 0} · N/A {d.na})
                  </span>
                </div>
                <div className="progress-track">
                  <div
                    className={`progress-fill ${d.complianceRate >= 85 ? 'bg-pass' : d.complianceRate >= 65 ? 'bg-warn' : 'bg-fail'}`}
                    style={{ width: `${d.complianceRate}%` }}
                  />
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="card">
          <h3 className="card-title">
            <Clock size={16} /> 최근 진단 스냅샷 이력 (클릭하여 조회)
          </h3>
          <div className="history-list">
            {history.slice(0, 7).map((h) => (
              <button
                key={h.id}
                className={`history-row ${h.id === evaluation.id ? 'active' : ''}`}
                onClick={() => onSelectHistory(h.id)}
              >
                <div>
                  <div className="history-id">
                    <span className="trigger-tag">{h.trigger}</span> {h.executedAt.slice(0, 19).replace('T', ' ')}
                  </div>
                  <div className="history-meta">
                    미충족 {h.failCount} · 임박 {h.warnCount} · 충족 {h.passCount}
                  </div>
                </div>
                <strong className={h.complianceRate >= 85 ? 'text-pass' : 'text-fail'}>{h.complianceRate}%</strong>
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* 통제항목 진단 매트릭스 */}
      <div className="card">
        <div className="section-header">
          <div>
            <h3 className="card-title">통제항목별 법령 대조 결과 ({filteredResults.length}건)</h3>
            <p className="text-muted text-sm">
              평가 ID: <code>{evaluation.id}</code> · 규칙셋 <code>{evaluation.rulesetVersion}</code> · 항목을 클릭하면
              근거 법령과 입력값 출처를 확인할 수 있습니다.
            </p>
          </div>
          <div className="filter-pills">
            {[
              ['ALL', '전체'],
              ['ISSUES', '미충족+임박'],
              ['FAIL', '미충족'],
              ['WARN', '만료임박'],
              ['UNKNOWN', '판정불가'],
              ['PASS', '충족'],
              ['N/A', '해당없음'],
            ].map(([val, lbl]) => (
              <button
                key={val}
                className={`pill ${filterStatus === val ? 'active' : ''}`}
                onClick={() => setFilterStatus(val)}
              >
                {lbl}
              </button>
            ))}
          </div>
        </div>

        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>상태</th>
                <th>코드</th>
                <th>심각도</th>
                <th>진단 항목</th>
                <th>법령 근거</th>
                <th>판정 사유</th>
              </tr>
            </thead>
            <tbody>
              {filteredResults.map((item) => {
                const badge = STATUS_BADGE[item.status];
                return (
                  <tr
                    key={item.ruleId}
                    className={`clickable-row ${selectedItem?.ruleId === item.ruleId ? 'selected-row' : ''}`}
                    onClick={() => setSelectedItem(item)}
                  >
                    <td>
                      <span className={`badge ${badge.cls}`}>{badge.label}</span>
                    </td>
                    <td>
                      <code>{item.ismspControlCode}</code>
                    </td>
                    <td>
                      <span className={`sev-tag sev-${item.severity.toLowerCase()}`}>{item.severity}</span>
                    </td>
                    <td>
                      <strong>{item.title}</strong>
                      <div className="text-xs text-muted">{item.domain}</div>
                    </td>
                    <td className="text-sm">
                      {item.lawReferences.map((l, i) => (
                        <div key={i}>
                          {l.lawName} <strong>{l.article}</strong>
                        </div>
                      ))}
                    </td>
                    <td className="text-sm">{item.reason}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* 항목 상세 드릴다운 */}
      {selectedItem && (
        <div className="card detail-panel">
          <div className="section-header">
            <h3 className="card-title">
              <ShieldAlert size={18} /> [{selectedItem.ismspControlCode}] {selectedItem.title}
            </h3>
            <button className="btn btn-sm btn-outline" onClick={() => setSelectedItem(null)}>
              닫기
            </button>
          </div>

          <div className="detail-grid">
            <div>
              <h4>판정 근거 및 관찰된 정형 입력값</h4>
              <p className="text-sm">{selectedItem.reason}</p>
              {selectedItem.dataQuality && selectedItem.dataQuality.length > 0 && (
                <ul className="dq-list">
                  {selectedItem.dataQuality.map((q) => (
                    <li key={`${q.factKey}-${q.issue}`}>{q.detail}</li>
                  ))}
                </ul>
              )}
              <ul className="fact-list">
                {Object.entries(selectedItem.observedFacts).map(([k, v]) => (
                  <li key={k}>
                    <code>{k}</code> = <strong>{JSON.stringify(v.value)}</strong>{' '}
                    <span className="source-chip">{v.source}</span>
                  </li>
                ))}
              </ul>
              {selectedItem.evidenceStatus && (
                <div className="evidence-box">
                  <strong>증적 상태:</strong>{' '}
                  {selectedItem.evidenceStatus.attached ? (
                    <>
                      {selectedItem.evidenceStatus.fileName} (승인일: {selectedItem.evidenceStatus.approvedDate} / 만료일:{' '}
                      {selectedItem.evidenceStatus.expiresDate} / D-{selectedItem.evidenceStatus.daysRemaining})
                      <div className="text-xs text-muted">SHA-256: {selectedItem.evidenceStatus.sha256}</div>
                    </>
                  ) : (
                    <span className="text-fail">필수 증적 미첨부</span>
                  )}
                </div>
              )}
            </div>

            <div>
              <h4>관련 법령 원문 요약</h4>
              {selectedItem.lawReferences.map((l, idx) => (
                <div key={idx} className="law-quote">
                  <strong>
                    {l.lawName} {l.article}
                  </strong>{' '}
                  <span className="text-xs text-muted">(시행일 {l.effectiveDate})</span>
                  <p className="text-sm">{l.summary}</p>
                </div>
              ))}
              <h4>보완 권고 조치</h4>
              <div className="remediation-box">
                <strong>{selectedItem.remediation.title}</strong>
                <p className="text-sm">{selectedItem.remediation.action}</p>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

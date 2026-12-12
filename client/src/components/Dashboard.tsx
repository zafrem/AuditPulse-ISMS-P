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
  TrendingUp,
  XCircle,
} from 'lucide-react';
import { api } from '../api';
import type {
  EvaluationHistoryItem,
  EvaluationRun,
  FrameworkPackOverview,
  RuleEvaluationItem,
  SchedulerStatus,
} from '../types';

interface DashboardProps {
  evaluation: EvaluationRun | null;
  history: EvaluationHistoryItem[];
  scheduler: SchedulerStatus | null;
  frameworks?: FrameworkPackOverview[];
  onRunNow: () => Promise<void>;
  onSelectHistory: (id: string) => Promise<void>;
  onUpdateScheduler: (payload: { enabled?: boolean; intervalSeconds?: number }) => Promise<void>;
}

const STATUS_BADGE: Record<RuleEvaluationItem['status'], { label: string; cls: string }> = {
  PASS: { label: '충족', cls: 'badge-pass' },
  WARN: { label: '만료임박', cls: 'badge-warn' },
  PARTIAL: { label: '부분충족', cls: 'badge-partial' },
  FAIL: { label: '미충족', cls: 'badge-fail' },
  'N/A': { label: '해당없음', cls: 'badge-na' },
  UNKNOWN: { label: '판정불가', cls: 'badge-unknown' },
};

const ComplianceGauge: React.FC<{ rate: number }> = ({ rate }) => {
  const r = 70;
  const circ = 2 * Math.PI * r;
  const offset = circ - (Math.max(0, Math.min(100, rate)) / 100) * circ;
  const strokeColor = rate >= 85 ? '#10b981' : rate >= 65 ? '#f59e0b' : '#ef4444';

  return (
    <div className="gauge-ring-wrap">
      <svg width="176" height="176" viewBox="0 0 176 176">
        <circle cx="88" cy="88" r={r} fill="none" stroke="#e2e8f0" strokeWidth="14" />
        <circle
          cx="88"
          cy="88"
          r={r}
          fill="none"
          stroke={strokeColor}
          strokeWidth="14"
          strokeLinecap="round"
          strokeDasharray={circ}
          strokeDashoffset={offset}
          transform="rotate(-90 88 88)"
          style={{ transition: 'stroke-dashoffset 0.55s ease, stroke 0.3s ease' }}
        />
      </svg>
      <div className="gauge-center">
        <span className="gauge-pct tabular" style={{ color: strokeColor }}>
          {rate}%
        </span>
        <span className="gauge-label">기준 준수율</span>
      </div>
    </div>
  );
};

const TrendSparkline: React.FC<{ history: EvaluationHistoryItem[] }> = ({ history }) => {
  const ordered = [...history].slice(0, 12).reverse();
  if (ordered.length < 2) {
    return (
      <div className="text-xs text-muted" style={{ padding: '20px 0' }}>
        평가가 2회 이상 누적되면 준수율 변화 추이 그래프가 표시됩니다.
      </div>
    );
  }

  const w = 420;
  const h = 76;
  const padX = 12;
  const padY = 10;
  const points = ordered.map((item, idx) => {
    const x = padX + (idx / (ordered.length - 1)) * (w - padX * 2);
    const y = h - padY - (item.complianceRate / 100) * (h - padY * 2);
    return { x, y, rate: item.complianceRate };
  });

  const linePath = points.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ');
  const areaPath = `${linePath} L ${points[points.length - 1].x.toFixed(1)} ${h} L ${points[0].x.toFixed(1)} ${h} Z`;

  return (
    <svg className="sparkline-svg" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none">
      <defs>
        <linearGradient id="trendGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#2563eb" stopOpacity="0.28" />
          <stop offset="100%" stopColor="#2563eb" stopOpacity="0.02" />
        </linearGradient>
      </defs>
      <line x1={padX} y1={h * 0.25} x2={w - padX} y2={h * 0.25} stroke="#e2e8f0" strokeDasharray="3 3" />
      <line x1={padX} y1={h * 0.65} x2={w - padX} y2={h * 0.65} stroke="#e2e8f0" strokeDasharray="3 3" />
      <path d={areaPath} fill="url(#trendGrad)" />
      <path d={linePath} fill="none" stroke="#2563eb" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
      {points.map((p, i) => (
        <circle key={i} cx={p.x} cy={p.y} r="3.5" fill="#ffffff" stroke="#2563eb" strokeWidth="2" />
      ))}
    </svg>
  );
};

export const Dashboard: React.FC<DashboardProps> = ({
  evaluation,
  history,
  scheduler,
  frameworks = [],
  onRunNow,
  onSelectHistory,
  onUpdateScheduler,
}) => {
  const [filterStatus, setFilterStatus] = useState<string>('ALL');
  const [selectedItem, setSelectedItem] = useState<RuleEvaluationItem | null>(null);
  const [busy, setBusy] = useState(false);
  const [opsDays, setOpsDays] = useState<number>(30);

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
      {/* 상단 상시 모니터링 & 5종 리포트 툴바 */}
      <div className="control-bar">
        <div className="control-bar-left">
          <div className="monitor-pill">
            <span className={`live-dot ${scheduler?.enabled ? 'pulse' : 'off'}`} />
            <Activity size={14} className={scheduler?.enabled ? 'pulse-green' : 'text-muted'} />
            <span>
              상시 분석:{' '}
              <strong className="tabular">
                {scheduler?.enabled ? `활성 (매 ${scheduler.intervalSeconds}초)` : '일시중지'}
              </strong>
            </span>
          </div>
          {scheduler && (
            <div className="monitor-controls">
              <button
                className="btn btn-sm btn-outline"
                onClick={() => onUpdateScheduler({ enabled: !scheduler.enabled })}
              >
                {scheduler.enabled ? '일시중지' : '감시 시작'}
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
          <span className="report-label">리포트 추출:</span>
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
            <Download size={14} /> MD
          </button>
          <button type="button" className="btn btn-sm btn-outline" onClick={() => void api.downloadReport(evaluation.id, 'json')}>
            <Download size={14} /> JSON
          </button>
          <span className="report-label" style={{ marginLeft: 4 }}>
            심사 제출:
          </span>
          <button type="button" className="btn btn-sm btn-report" onClick={() => void api.downloadCertification('xlsx')}>
            <FileSpreadsheet size={14} /> 인증패키지 (Excel)
          </button>
          <button type="button" className="btn btn-sm btn-outline" onClick={() => void api.downloadCertification('md')}>
            <Download size={14} /> MD
          </button>
          <span className="report-label" style={{ marginLeft: 4 }}>
            상시 점검:
          </span>
          <select
            className="select-sm"
            aria-label="상시 점검 리포트 기간"
            value={opsDays}
            onChange={(e) => setOpsDays(Number(e.target.value))}
          >
            <option value={7}>최근 7일</option>
            <option value={30}>최근 30일</option>
            <option value={90}>최근 90일</option>
          </select>
          <button
            type="button"
            className="btn btn-sm btn-report"
            onClick={() => void api.downloadContinuousReport(opsDays, 'xlsx')}
          >
            <FileSpreadsheet size={14} /> 운영리포트 (Excel)
          </button>
          <button
            type="button"
            className="btn btn-sm btn-outline"
            onClick={() => void api.downloadContinuousReport(opsDays, 'md')}
          >
            <Download size={14} /> MD
          </button>
        </div>
      </div>

      {/* 멀티 프레임워크 동시 준수 현황 (Collect Once, Comply Many) */}
      {frameworks.length > 0 && (
        <div className="card">
          <div className="flex-between" style={{ marginBottom: 12 }}>
            <div>
              <h3 className="card-title" style={{ margin: 0 }}>
                멀티 프레임워크 동시 준수 현황 (Collect Once, Comply Many)
              </h3>
              <p className="text-xs text-muted" style={{ marginTop: 2 }}>
                한 번 수집한 공통 팩트를 내장 프레임워크 팩(<code>frameworks/*</code>)별 기준에 자동 매핑한 결과입니다.
              </p>
            </div>
          </div>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))',
              gap: 12,
            }}
          >
            {frameworks.map((fw) => {
              const s = fw.summary;
              return (
                <div
                  key={fw.id}
                  style={{
                    border: '1px solid #e2e8f0',
                    borderRadius: 10,
                    padding: 14,
                    background: fw.isDefault ? '#f8fafc' : '#ffffff',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                  }}
                >
                  <div className="flex-between">
                    <div>
                      <strong>{fw.shortName}</strong>{' '}
                      <span className="badge badge-na">{fw.jurisdiction}</span>
                    </div>
                    <strong className="tabular" style={{ fontSize: 18, color: '#0f172a' }}>
                      {s ? `${s.complianceRate}%` : '-'}
                    </strong>
                  </div>
                  <div className="text-xs text-muted">{fw.name}</div>
                  {s && (
                    <div className="btn-row" style={{ gap: 6, flexWrap: 'wrap' }}>
                      <span className="badge badge-pass tabular">충족 {s.passCount}</span>
                      <span className="badge badge-fail tabular">미충족 {s.failCount + s.partialCount}</span>
                      <span className="badge badge-unknown tabular">판정불가 {s.unknownCount}</span>
                      <span className="badge badge-na tabular">전체 {s.totalControls}</span>
                    </div>
                  )}
                  <div className="btn-row" style={{ marginTop: 4 }}>
                    <button
                      type="button"
                      className="btn btn-sm btn-outline"
                      onClick={() => void api.downloadFrameworkReport(fw.id, 'md')}
                    >
                      <Download size={13} /> 리포트 (MD)
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-outline"
                      onClick={() => void api.downloadFrameworkReport(fw.id, 'json')}
                    >
                      <Download size={13} /> JSON
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Executive Overview: 원형 게이지 + KPI 3카드 + 추이 스파크라인 */}
      <div className="exec-grid">
        <div className="card gauge-card">
          <ComplianceGauge rate={summary.complianceRate} />
          <div className="btn-row" style={{ justifyContent: 'center' }}>
            {summary.deltaRate !== null && summary.deltaRate !== 0 && (
              <span className={`delta-chip tabular ${summary.deltaRate > 0 ? 'badge-pass' : 'badge-fail'}`}>
                직전 대비 {summary.deltaRate > 0 ? `+${summary.deltaRate}%p` : `${summary.deltaRate}%p`}
              </span>
            )}
            <span className="badge badge-na tabular">
              적용 {summary.applicableRules} / 전체 {summary.totalRules} (N/A {summary.naCount} · 판정불가{' '}
              {summary.unknownCount ?? 0})
            </span>
          </div>
          <div className="text-xs text-muted">
            평가 시각: {evaluation.executedAt.slice(0, 19).replace('T', ' ')} UTC
          </div>
        </div>

        <div className="kpi-stack">
          <div className="kpi-grid">
            <div className="card kpi-card kpi-pass">
              <div className="kpi-top">
                <span className="kpi-title">충족 (PASS)</span>
                <span className="kpi-icon-badge kpi-icon-pass">
                  <CheckCircle2 size={18} />
                </span>
              </div>
              <div className="kpi-value text-pass tabular">{summary.passCount}건</div>
              <div className="kpi-sub">정형 기준 및 증적 유효</div>
            </div>

            <div className="card kpi-card kpi-fail">
              <div className="kpi-top">
                <span className="kpi-title">미충족 (FAIL / PARTIAL)</span>
                <span className="kpi-icon-badge kpi-icon-fail">
                  <XCircle size={18} />
                </span>
              </div>
              <div className="kpi-value text-fail tabular">{summary.failCount + summary.partialCount}건</div>
              <div className="kpi-sub tabular">
                Critical {summary.criticalFailCount} · High {summary.highFailCount}
              </div>
            </div>

            <div className="card kpi-card kpi-warn">
              <div className="kpi-top">
                <span className="kpi-title">증적 만료 임박 (WARN)</span>
                <span className="kpi-icon-badge kpi-icon-warn">
                  <AlertTriangle size={18} />
                </span>
              </div>
              <div className="kpi-value text-warn tabular">{summary.warnCount}건</div>
              <div className="kpi-sub">D-30 이내 갱신 필요</div>
            </div>
          </div>

          <div className="card trend-card">
            <div className="trend-header">
              <span className="card-title" style={{ margin: 0, fontSize: 13.5 }}>
                <TrendingUp size={15} className="text-pass" /> 최근 평가 회차별 준수율 추이 ({Math.min(history.length, 12)}회)
              </span>
              <span className="text-xs text-muted tabular">규칙셋 {evaluation.rulesetVersion}</span>
            </div>
            <TrendSparkline history={history} />
          </div>
        </div>
      </div>

      {/* 영역별 스택드 프로그레스 바 & 스냅샷 이력 */}
      <div className="two-col">
        <div className="card">
          <h3 className="card-title">ISMS-P 3대 영역별 준수 현황</h3>
          <div className="domain-list">
            {summary.domainSummaries.map((d) => {
              const denom = Math.max(1, d.applicable);
              const passPct = (d.pass / denom) * 100;
              const warnPct = (d.warn / denom) * 100;
              const failPct = ((d.fail + d.partial) / denom) * 100;
              const unknownPct = ((d.unknown ?? 0) / denom) * 100;
              return (
                <div key={d.domain} className="domain-item">
                  <div className="domain-head">
                    <strong>{d.domain}</strong>
                    <span
                      className={`domain-rate tabular ${
                        d.complianceRate >= 85 ? 'text-pass' : d.complianceRate >= 65 ? 'text-warn' : 'text-fail'
                      }`}
                    >
                      {d.complianceRate}%
                    </span>
                  </div>
                  <div className="stacked-track">
                    <div className="seg-pass" style={{ width: `${passPct}%` }} />
                    <div className="seg-warn" style={{ width: `${warnPct}%` }} />
                    <div className="seg-fail" style={{ width: `${failPct}%` }} />
                    <div className="seg-unknown" style={{ width: `${unknownPct}%` }} />
                  </div>
                  <div className="domain-legend tabular">
                    <span>충족 {d.pass}</span>
                    <span>만료임박 {d.warn}</span>
                    <span>미충족 {d.fail + d.partial}</span>
                    <span>판정불가 {d.unknown ?? 0}</span>
                    <span>해당없음 {d.na}</span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <div className="card">
          <h3 className="card-title">
            <Clock size={16} /> 진단 스냅샷 이력 (클릭하여 시점 복원)
          </h3>
          <div className="history-list">
            {history.slice(0, 6).map((h) => (
              <button
                key={h.id}
                className={`history-row ${h.id === evaluation.id ? 'active' : ''}`}
                onClick={() => onSelectHistory(h.id)}
              >
                <div>
                  <div className="history-id tabular">
                    <span className="trigger-tag">{h.trigger}</span> {h.executedAt.slice(0, 19).replace('T', ' ')}
                  </div>
                  <div className="history-meta tabular">
                    미충족 {h.failCount} · 임박 {h.warnCount} · 충족 {h.passCount}
                  </div>
                </div>
                <strong className={`tabular ${h.complianceRate >= 85 ? 'text-pass' : 'text-fail'}`}>
                  {h.complianceRate}%
                </strong>
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* 통제항목 판정 매트릭스 */}
      <div className="card">
        <div className="section-header">
          <div>
            <h3 className="card-title">통제항목별 법령 대조 결과 ({filteredResults.length}건)</h3>
            <p className="text-muted text-sm" style={{ margin: 0 }}>
              평가 ID <code>{evaluation.id}</code> · 행을 클릭하면 법령 근거 조항과 정형 입력 출처를 확인할 수 있습니다.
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
              <ShieldAlert size={18} className="text-fail" /> [{selectedItem.ismspControlCode}] {selectedItem.title}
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
                      {selectedItem.evidenceStatus.fileName} (승인일: {selectedItem.evidenceStatus.approvedDate} /
                      만료일: {selectedItem.evidenceStatus.expiresDate} / D-{selectedItem.evidenceStatus.daysRemaining})
                      <div className="text-xs text-muted" style={{ marginTop: 4 }}>
                        SHA-256: <code>{selectedItem.evidenceStatus.sha256}</code>
                      </div>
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
                  <p className="text-sm" style={{ margin: '4px 0 0' }}>
                    {l.summary}
                  </p>
                </div>
              ))}
              <h4>보완 권고 조치</h4>
              <div className="remediation-box">
                <strong>{selectedItem.remediation.title}</strong>
                <p className="text-sm" style={{ margin: '4px 0 0' }}>
                  {selectedItem.remediation.action}
                </p>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

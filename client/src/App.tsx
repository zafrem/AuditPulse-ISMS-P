import React, { useCallback, useEffect, useState } from 'react';
import {
  Building2,
  ClipboardList,
  Database,
  FileSpreadsheet,
  FileText,
  History,
  KeyRound,
  LayoutDashboard,
  ListChecks,
  Radio,
  Scale,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { api, clearApiToken, hasApiToken, setApiToken } from './api';
import { Dashboard } from './components/Dashboard';
import { PostureForm } from './components/PostureForm';
import { LawRulesPanel } from './components/LawRulesPanel';
import { AgentsPanel } from './components/AgentsPanel';
import { AuditLogPanel } from './components/AuditLogPanel';
import { InventoryPanel } from './components/InventoryPanel';
import { ActionsAlertsPanel } from './components/ActionsAlertsPanel';
import { PolicyMapperPanel } from './components/PolicyMapperPanel';
import type {
  AgentsOverviewResponse,
  AuditLogEntry,
  EvaluationHistoryItem,
  EvaluationRule,
  EvaluationRun,
  FactFieldDefinition,
  FrameworkPackOverview,
  LawBaseline,
  PostureSnapshot,
  RuleDraftProposal,
  SchedulerStatus,
} from './types';

type Tab = 'dashboard' | 'policy' | 'actions' | 'posture' | 'inventory' | 'agents' | 'laws' | 'audit';

const TAB_META: Record<Tab, { title: string; subtitle: string }> = {
  dashboard: {
    title: '컴플라이언스 대시보드 · 리포트',
    subtitle: '멀티 프레임워크(ISMS-P · ISO 27001 · SOC 2) 상시 자동 분석, 운영 리포트 및 심사 제출 자료 추출',
  },
  policy: {
    title: '사내 보안정책 매핑 · 비교분석 (AI)',
    subtitle: '사내 정책 문서를 LLM·휴리스틱으로 정형 팩트에 매핑해 현재 환경과 대조하고 외부 인증 대비 보강점을 찾습니다',
  },
  actions: {
    title: '개선 과제 · 외부 알림',
    subtitle: '미충족·만료임박 항목 개선 과제 추적 및 Slack/Webhook·정기 리포트 자동 발송 관리',
  },
  posture: {
    title: '정형 현황 입력 · 자동 수집',
    subtitle: '자유 서술 없이 JSON Schema 기반 정형 입력과 설정 파일 업로드로 모호함을 제거합니다',
  },
  inventory: {
    title: '데이터 인벤토리 · 연동 추천',
    subtitle: '운영 중인 시스템을 등록하고 자동 증적 수집을 위한 최적 수집기 연동을 추천받습니다',
  },
  agents: {
    title: '분산 에이전트 관리 (gRPC · Protobuf)',
    subtitle: '다중 Collector Agent 연결 상태, 보수적 집계(Worst-Case) 결과 및 원격 수집 제어',
  },
  laws: {
    title: '법령 저장소 · 규칙 승인 (HITL)',
    subtitle: '로컬 Markdown 법령 기준(laws/*.md), 법령 템플릿·대조 분석 및 관리자 승인 워크플로우',
  },
  audit: {
    title: '위변조 방지 감사 로그',
    subtitle: '모든 현황 변경, 에이전트 수집, 규칙 승인, 평가 실행 및 리포트 추출 이력 추적',
  },
};

export default function App() {
  const [tab, setTab] = useState<Tab>('dashboard');
  const [schema, setSchema] = useState<FactFieldDefinition[]>([]);
  const [posture, setPosture] = useState<PostureSnapshot | null>(null);
  const [evaluation, setEvaluation] = useState<EvaluationRun | null>(null);
  const [history, setHistory] = useState<EvaluationHistoryItem[]>([]);
  const [scheduler, setScheduler] = useState<SchedulerStatus | null>(null);
  const [rulesetVersion, setRulesetVersion] = useState('2026.1.0');
  const [baselines, setBaselines] = useState<LawBaseline[]>([]);
  const [rules, setRules] = useState<EvaluationRule[]>([]);
  const [proposals, setProposals] = useState<RuleDraftProposal[]>([]);
  const [agentsData, setAgentsData] = useState<AgentsOverviewResponse | null>(null);
  const [openActionCount, setOpenActionCount] = useState<number>(0);
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([]);
  const [frameworks, setFrameworks] = useState<FrameworkPackOverview[]>([]);
  const [authInfo, setAuthInfo] = useState<{ authEnabled: boolean; actor: { name: string; role: string } } | null>(null);
  const [showAuthModal, setShowAuthModal] = useState(false);
  const [tokenInput, setTokenInput] = useState('');

  const loadAll = useCallback(async () => {
    const [schemaRes, postureRes, evalRes, lawRes, schedRes, agentsRes, actionsRes, logRes, meRes, fwRes] =
      await Promise.all([
        api.getSchema(),
        api.getPosture(),
        api.getEvaluations(),
        api.getLaws(),
        api.getScheduler(),
        api.getAgents(),
        api.getActions(),
        api.getAuditLogs(),
        api.getAuthMe().catch(() => null),
        api.getFrameworks().catch(() => ({ frameworks: [] })),
      ]);
    setSchema(schemaRes.fields);
    setPosture(postureRes);
    setEvaluation(evalRes.latest);
    setHistory(evalRes.history);
    setRulesetVersion(lawRes.rulesetVersion);
    setBaselines(lawRes.baselines);
    setRules(lawRes.rules);
    setProposals(lawRes.proposals);
    setScheduler(schedRes);
    setAgentsData(agentsRes);
    setOpenActionCount(actionsRes.summary.open + actionsRes.summary.inProgress);
    setAuditLogs(logRes.logs);
    setFrameworks(fwRes.frameworks);
    if (meRes) setAuthInfo(meRes);
  }, []);

  useEffect(() => {
    loadAll();
    const id = setInterval(() => {
      loadAll().catch(() => {});
    }, 30000);
    return () => clearInterval(id);
  }, [loadAll]);

  const pendingCount = proposals.filter((p) => p.status === 'PENDING').length;
  const onlineAgents = (agentsData?.agents ?? []).filter(
    (a) => a.healthState !== 'AGENT_HEALTH_STATE_OFFLINE',
  ).length;
  const totalAgents = agentsData?.agents.length ?? 0;
  const meta = TAB_META[tab];

  return (
    <div className="app-shell">
      {/* 좌측 다크 사이드바 */}
      <aside className="sidebar">
        <div className="sidebar-top">
          <div className="brand">
            <div className="brand-mark">
              <ShieldCheck size={22} />
            </div>
            <div>
              <div className="brand-name">AuditPulse</div>
              <div className="brand-sub">Continuous Compliance Engine</div>
            </div>
          </div>

          <div>
            <div className="nav-section-label">Governance &amp; Audit</div>
            <nav className="nav-tabs">
              <button
                className={`nav-tab ${tab === 'dashboard' ? 'active' : ''}`}
                onClick={() => setTab('dashboard')}
              >
                <span className="nav-tab-left">
                  <LayoutDashboard size={17} /> 대시보드 · 리포트
                </span>
                {evaluation && (
                  <span className="nav-badge nav-badge-cyan tabular">{evaluation.summary.complianceRate}%</span>
                )}
              </button>

              <button className={`nav-tab ${tab === 'policy' ? 'active' : ''}`} onClick={() => setTab('policy')}>
                <span className="nav-tab-left">
                  <Sparkles size={17} /> 사내 정책 매핑 (AI)
                </span>
              </button>

              <button className={`nav-tab ${tab === 'actions' ? 'active' : ''}`} onClick={() => setTab('actions')}>
                <span className="nav-tab-left">
                  <ListChecks size={17} /> 개선 과제 · 알림
                </span>
                {openActionCount > 0 && <span className="nav-badge tabular">{openActionCount}</span>}
              </button>

              <button className={`nav-tab ${tab === 'posture' ? 'active' : ''}`} onClick={() => setTab('posture')}>
                <span className="nav-tab-left">
                  <ClipboardList size={17} /> 정형 현황 입력
                </span>
              </button>

              <button
                className={`nav-tab ${tab === 'inventory' ? 'active' : ''}`}
                onClick={() => setTab('inventory')}
              >
                <span className="nav-tab-left">
                  <Database size={17} /> 데이터 인벤토리
                </span>
              </button>

              <button className={`nav-tab ${tab === 'agents' ? 'active' : ''}`} onClick={() => setTab('agents')}>
                <span className="nav-tab-left">
                  <Radio size={17} /> 에이전트 (gRPC)
                </span>
                {totalAgents > 0 && (
                  <span className="nav-badge nav-badge-cyan tabular">
                    {onlineAgents}/{totalAgents}
                  </span>
                )}
              </button>

              <button className={`nav-tab ${tab === 'laws' ? 'active' : ''}`} onClick={() => setTab('laws')}>
                <span className="nav-tab-left">
                  <Scale size={17} /> 법령 · 규칙
                </span>
                {pendingCount > 0 && <span className="nav-badge tabular">{pendingCount}</span>}
              </button>

              <button className={`nav-tab ${tab === 'audit' ? 'active' : ''}`} onClick={() => setTab('audit')}>
                <span className="nav-tab-left">
                  <History size={17} /> 감사 로그
                </span>
              </button>
            </nav>
          </div>
        </div>

        {/* 사이드바 하단 실시간 엔진 상태 카드 */}
        <div className="sidebar-status-card">
          <div className="sidebar-status-title">System Pulse</div>
          <div className="status-row">
            <span className="status-dot-wrap">
              <span className={`live-dot ${scheduler?.enabled ? 'pulse' : 'off'}`} />
              상시 분석 엔진
            </span>
            <strong className="tabular">{scheduler?.enabled ? `${scheduler.intervalSeconds}s` : 'OFF'}</strong>
          </div>
          <div className="status-row">
            <span className="status-dot-wrap">
              <span className={`live-dot ${onlineAgents > 0 ? 'pulse' : 'off'}`} />
              gRPC Manager
            </span>
            <strong className="tabular">:{agentsData?.grpcPort ?? 50051}</strong>
          </div>
          <div className="status-row">
            <span>규칙셋 버전</span>
            <strong className="tabular">{rulesetVersion}</strong>
          </div>
        </div>
      </aside>

      {/* 우측 메인 워크스페이스 */}
      <div className="workspace">
        <header className="workspace-header">
          <div className="header-title-block">
            <h1>{meta.title}</h1>
            <p>{meta.subtitle}</p>
          </div>

          <div className="header-actions">
            {posture && (
              <span className="company-pill">
                <Building2 size={14} /> {posture.companyName}
              </span>
            )}
            <button
              type="button"
              className="btn btn-sm btn-outline"
              title="API 인증 토큰 설정 및 역할 확인"
              onClick={() => {
                setTokenInput('');
                setShowAuthModal(true);
              }}
            >
              <KeyRound size={14} />{' '}
              {authInfo ? `${authInfo.actor.name} (${authInfo.actor.role})` : '토큰 인증'}
            </button>
            {evaluation && (
              <>
                <button
                  type="button"
                  className="btn btn-sm btn-report"
                  onClick={() => void api.downloadReport(evaluation.id, 'pdf')}
                >
                  <FileText size={14} /> PDF 리포트
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-outline"
                  onClick={() => void api.downloadReport(evaluation.id, 'xlsx')}
                >
                  <FileSpreadsheet size={14} /> Excel
                </button>
              </>
            )}
          </div>
        </header>

        <main className="main-content">
          {tab === 'dashboard' && (
            <Dashboard
              evaluation={evaluation}
              history={history}
              scheduler={scheduler}
              frameworks={frameworks}
              onRunNow={async () => {
                const run = await api.runEvaluationNow();
                setEvaluation(run);
                await loadAll();
              }}
              onSelectHistory={async (id) => {
                const run = await api.getEvaluationById(id);
                setEvaluation(run);
              }}
              onUpdateScheduler={async (payload) => {
                const next = await api.updateScheduler(payload);
                setScheduler(next);
              }}
            />
          )}

          {tab === 'policy' && <PolicyMapperPanel schema={schema} onPackPublished={loadAll} />}

          {tab === 'actions' && <ActionsAlertsPanel onUpdated={loadAll} />}

          {tab === 'posture' && <PostureForm schema={schema} posture={posture} onChanged={loadAll} />}

          {tab === 'inventory' && <InventoryPanel />}

          {tab === 'agents' && <AgentsPanel data={agentsData} onRefresh={loadAll} />}

          {tab === 'laws' && (
            <LawRulesPanel
              rulesetVersion={rulesetVersion}
              baselines={baselines}
              rules={rules}
              proposals={proposals}
              onChanged={loadAll}
            />
          )}

          {tab === 'audit' && <AuditLogPanel logs={auditLogs} />}
        </main>
      </div>

      {/* API 인증 토큰 로그인/전환 모달 */}
      {showAuthModal && (
        <div className="modal-backdrop">
          <form
            className="modal-card"
            onSubmit={async (e) => {
              e.preventDefault();
              setApiToken(tokenInput);
              setShowAuthModal(false);
              await loadAll().catch(() => {});
            }}
          >
            <h3>API 토큰 인증 및 역할 전환</h3>
            <p className="text-sm text-muted" style={{ margin: 0 }}>
              현재 상태:{' '}
              <strong>
                {authInfo
                  ? `${authInfo.actor.name} · ${authInfo.actor.role} (${authInfo.authEnabled ? '운영 토큰 인증 활성' : '개발 모드'})`
                  : '미인증'}
              </strong>
            </p>
            <label className="form-field-row">
              <span>Bearer API 토큰 (서버 AUDITPULSE_API_TOKENS에 등록된 값)</span>
              <input
                type="password"
                className="input-text"
                placeholder="토큰 입력..."
                value={tokenInput}
                onChange={(e) => setTokenInput(e.target.value)}
              />
            </label>
            <div className="modal-actions">
              {hasApiToken() && (
                <button
                  type="button"
                  className="btn btn-danger"
                  onClick={async () => {
                    clearApiToken();
                    setShowAuthModal(false);
                    await loadAll().catch(() => {});
                  }}
                >
                  토큰 삭제 (로그아웃)
                </button>
              )}
              <button type="button" className="btn btn-outline" onClick={() => setShowAuthModal(false)}>
                닫기
              </button>
              <button type="submit" className="btn btn-primary" disabled={!tokenInput.trim()}>
                적용
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}

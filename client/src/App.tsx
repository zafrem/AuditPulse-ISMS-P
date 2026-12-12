import React, { useCallback, useEffect, useState } from 'react';
import { ClipboardList, Database, History, LayoutDashboard, Radio, Scale, ShieldCheck } from 'lucide-react';
import { api } from './api';
import { Dashboard } from './components/Dashboard';
import { PostureForm } from './components/PostureForm';
import { LawRulesPanel } from './components/LawRulesPanel';
import { AgentsPanel } from './components/AgentsPanel';
import { AuditLogPanel } from './components/AuditLogPanel';
import { InventoryPanel } from './components/InventoryPanel';
import type {
  AgentsOverviewResponse,
  AuditLogEntry,
  EvaluationHistoryItem,
  EvaluationRule,
  EvaluationRun,
  FactFieldDefinition,
  LawBaseline,
  PostureSnapshot,
  RuleDraftProposal,
  SchedulerStatus,
} from './types';

type Tab = 'dashboard' | 'posture' | 'inventory' | 'agents' | 'laws' | 'audit';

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
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([]);

  const loadAll = useCallback(async () => {
    const [schemaRes, postureRes, evalRes, lawRes, schedRes, agentsRes, logRes] = await Promise.all([
      api.getSchema(),
      api.getPosture(),
      api.getEvaluations(),
      api.getLaws(),
      api.getScheduler(),
      api.getAgents(),
      api.getAuditLogs(),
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
    setAuditLogs(logRes.logs);
  }, []);

  useEffect(() => {
    loadAll();
    // 상시 모니터링 결과를 30초마다 자동 새로고침
    const id = setInterval(() => {
      loadAll().catch(() => {});
    }, 30000);
    return () => clearInterval(id);
  }, [loadAll]);

  const pendingCount = proposals.filter((p) => p.status === 'PENDING').length;

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <ShieldCheck size={24} className="brand-icon" />
          <div>
            <div className="brand-name">AuditPulse ISMS-P</div>
            <div className="brand-sub">법령 자동 수집 · 정형 현황 입력 · 상시 규칙 평가 & 리포팅</div>
          </div>
        </div>

        <nav className="nav-tabs">
          <button className={`nav-tab ${tab === 'dashboard' ? 'active' : ''}`} onClick={() => setTab('dashboard')}>
            <LayoutDashboard size={16} /> 대시보드 · 리포트
          </button>
          <button className={`nav-tab ${tab === 'posture' ? 'active' : ''}`} onClick={() => setTab('posture')}>
            <ClipboardList size={16} /> 정형 현황 입력
          </button>
          <button className={`nav-tab ${tab === 'inventory' ? 'active' : ''}`} onClick={() => setTab('inventory')}>
            <Database size={16} /> 데이터 인벤토리
          </button>
          <button className={`nav-tab ${tab === 'agents' ? 'active' : ''}`} onClick={() => setTab('agents')}>
            <Radio size={16} /> 에이전트 (gRPC)
            {agentsData && agentsData.agents.length > 0 && (
              <span className="nav-badge" style={{ background: '#0ea5e9' }}>
                {agentsData.agents.length}
              </span>
            )}
          </button>
          <button className={`nav-tab ${tab === 'laws' ? 'active' : ''}`} onClick={() => setTab('laws')}>
            <Scale size={16} /> 법령 · 규칙
            {pendingCount > 0 && <span className="nav-badge">{pendingCount}</span>}
          </button>
          <button className={`nav-tab ${tab === 'audit' ? 'active' : ''}`} onClick={() => setTab('audit')}>
            <History size={16} /> 감사 로그
          </button>
        </nav>
      </header>

      <main className="main-content">
        {tab === 'dashboard' && (
          <Dashboard
            evaluation={evaluation}
            history={history}
            scheduler={scheduler}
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
  );
}

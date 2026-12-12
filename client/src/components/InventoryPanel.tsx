import React, { useCallback, useEffect, useState } from 'react';
import { Database, Lightbulb, Plus, Trash2 } from 'lucide-react';
import { api } from '../api';
import type { InventoryRecommendationReport, InventorySystem } from '../types';

const TYPE_LABEL: Record<string, string> = {
  AWS_ACCOUNT: 'AWS 계정',
  LINUX_HOST: 'Linux 서버',
  MACOS_HOST: 'macOS 장비',
  WINDOWS_HOST: 'Windows 서버',
  DATABASE: '데이터베이스',
  IDP: 'ID/접근관리(IdP)',
  GCP_PROJECT: 'GCP 프로젝트',
  AZURE_SUBSCRIPTION: 'Azure 구독',
  WEB_APP: '웹/업무 애플리케이션',
  OTHER: '기타',
};
const STATUS_LABEL: Record<string, { text: string; cls: string }> = {
  CONNECTED: { text: '연동됨', cls: 'badge-pass' },
  PARTIAL: { text: '일부 연동', cls: 'badge-warn' },
  NOT_CONNECTED: { text: '미연동', cls: 'badge-fail' },
  NO_COLLECTOR: { text: '수동 증적', cls: 'badge-na' },
};
const PRIORITY_LABEL: Record<string, string> = { HIGH: '높음', MEDIUM: '보통', LOW: '낮음' };

const EMPTY: Omit<InventorySystem, 'id'> = { name: '', type: 'AWS_ACCOUNT', environment: 'PROD', owner: '', hasPersonalData: false, note: '' };

export const InventoryPanel: React.FC = () => {
  const [systems, setSystems] = useState<InventorySystem[]>([]);
  const [types, setTypes] = useState<string[]>([]);
  const [envs, setEnvs] = useState<string[]>([]);
  const [report, setReport] = useState<InventoryRecommendationReport | null>(null);
  const [form, setForm] = useState(EMPTY);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const [inv, rec] = await Promise.all([api.getInventory(), api.getInventoryRecommendations()]);
    setSystems(inv.systems);
    setTypes(inv.types);
    setEnvs(inv.environments);
    setReport(rec);
  }, []);
  useEffect(() => {
    load().catch((e) => setError((e as Error).message));
  }, [load]);

  const act = async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <div className="section-stack">
      <div className="card">
        <h3 className="card-title">
          <Database size={18} /> 데이터 인벤토리 (운영 시스템 목록)
        </h3>
        <p className="text-sm text-muted">
          회사가 운영하는 시스템을 등록하면, 어떤 수집기를 연동해야 감사 증적이 자동으로 모이는지 추천합니다. 인벤토리는 이 서버 안에서만 쓰이며
          Claude API 등 외부로 전송하지 않습니다.
        </p>
        <div className="inv-form">
          <label className="inv-field">
            이름
            <input className="input-text" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="예: 회원 DB" />
          </label>
          <label className="inv-field">
            유형
            <select className="input-select" value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })}>
              {types.map((t) => (
                <option key={t} value={t}>
                  {TYPE_LABEL[t] ?? t}
                </option>
              ))}
            </select>
          </label>
          <label className="inv-field">
            환경
            <select className="input-select" value={form.environment} onChange={(e) => setForm({ ...form, environment: e.target.value })}>
              {envs.map((t) => (
                <option key={t}>{t}</option>
              ))}
            </select>
          </label>
          <label className="inv-field">
            담당자
            <input className="input-text" value={form.owner} onChange={(e) => setForm({ ...form, owner: e.target.value })} />
          </label>
          <label className="inv-field">
            <span>개인정보 처리</span>
            <input type="checkbox" checked={form.hasPersonalData} onChange={(e) => setForm({ ...form, hasPersonalData: e.target.checked })} />
          </label>
        </div>
        <div className="btn-row">
          <button
            className="btn btn-primary"
            disabled={!form.name.trim()}
            onClick={() =>
              act(async () => {
                await api.saveInventory(form);
                setForm(EMPTY);
              })
            }
          >
            <Plus size={15} /> 시스템 추가
          </button>
        </div>
        {error && <div className="alert alert-error">{error}</div>}
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>이름</th>
                <th>유형</th>
                <th>환경</th>
                <th>담당</th>
                <th>개인정보</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {systems.map((s) => (
                <tr key={s.id}>
                  <td>{s.name}</td>
                  <td>{TYPE_LABEL[s.type] ?? s.type}</td>
                  <td>{s.environment}</td>
                  <td>{s.owner || '-'}</td>
                  <td>{s.hasPersonalData ? '예' : '-'}</td>
                  <td>
                    <button className="btn btn-xs btn-danger" onClick={() => act(() => api.deleteInventory(s.id))}>
                      <Trash2 size={13} />
                    </button>
                  </td>
                </tr>
              ))}
              {systems.length === 0 && (
                <tr>
                  <td colSpan={6} className="text-muted">
                    등록된 시스템이 없습니다.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      <div className="card">
        <h3 className="card-title">
          <Lightbulb size={18} /> 연동 추천
        </h3>
        {report && (
          <>
            <p className="text-sm">
              시스템 {report.summary.systems}개 · 연동됨 {report.summary.connected} · 조치 필요 {report.summary.needsAction} · 수동 증적 {report.summary.manualEvidenceSystems}
            </p>
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>우선순위</th>
                    <th>시스템</th>
                    <th>상태</th>
                    <th>추천 내용</th>
                  </tr>
                </thead>
                <tbody>
                  {report.recommendations.map((r) => (
                    <tr key={r.systemId}>
                      <td>{PRIORITY_LABEL[r.priority]}</td>
                      <td>
                        {r.name}
                        <div className="text-sm text-muted">{TYPE_LABEL[r.type] ?? r.type}</div>
                      </td>
                      <td>
                        <span className={`badge ${STATUS_LABEL[r.status].cls}`}>{STATUS_LABEL[r.status].text}</span>
                      </td>
                      <td>
                        <div>{r.nextAction}</div>
                        {r.reasons.length > 0 && <div className="text-sm text-muted">{r.reasons.join(' · ')}</div>}
                        {r.unknownRulesResolved.length > 0 && (
                          <div className="text-sm">UNKNOWN 규칙: {r.unknownRulesResolved.map((u) => u.title).join(', ')}</div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {report.missingSystemTypes.length > 0 && (
              <div className="alert alert-warning">
                <strong>인벤토리에 없는 유형</strong>
                <ul>
                  {report.missingSystemTypes.map((m) => (
                    <li key={m.type}>
                      {TYPE_LABEL[m.type] ?? m.type}: {m.reason}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {report.manualFacts.length > 0 && (
              <p className="text-sm text-muted">수집기로 채울 수 없어 수동 입력이 필요한 팩트: {report.manualFacts.join(', ')}</p>
            )}
            <p className="text-sm text-muted">{report.notice}</p>
          </>
        )}
      </div>
    </div>
  );
};

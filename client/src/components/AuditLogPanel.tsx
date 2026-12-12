import React, { useMemo, useState } from 'react';
import { History, Search, ShieldAlert, ShieldCheck } from 'lucide-react';
import { api } from '../api';
import type { AuditLogEntry } from '../types';

interface AuditLogPanelProps {
  logs: AuditLogEntry[];
}

export const AuditLogPanel: React.FC<AuditLogPanelProps> = ({ logs }) => {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<string>('ALL');
  const [verifying, setVerifying] = useState(false);
  const [verifyRes, setVerifyRes] = useState<{
    ok: boolean;
    mode: string;
    checkedLines: number;
    issues: Array<{ line?: number; message: string }>;
  } | null>(null);
  const [verifyErr, setVerifyErr] = useState<string | null>(null);

  const handleVerify = async () => {
    setVerifying(true);
    setVerifyErr(null);
    try {
      setVerifyRes(await api.verifyAuditLogs());
    } catch (e) {
      setVerifyErr((e as Error).message);
    } finally {
      setVerifying(false);
    }
  };

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return logs.filter((log) => {
      if (category === 'AGENT' && !log.action.startsWith('AGENT_')) return false;
      if (category === 'EVAL' && !log.action.includes('EVALUATION')) return false;
      if (category === 'REPORT' && !log.action.includes('REPORT')) return false;
      if (category === 'LAW' && !log.action.includes('LAW') && !log.action.includes('RULE')) return false;
      if (!q) return true;
      return (
        log.actor.toLowerCase().includes(q) ||
        log.action.toLowerCase().includes(q) ||
        log.target.toLowerCase().includes(q) ||
        log.detail.toLowerCase().includes(q)
      );
    });
  }, [logs, query, category]);

  return (
    <div className="card">
      <div className="section-header">
        <div>
          <h3 className="card-title">
            <History size={18} /> 위변조 방지 감사 로그 ({filtered.length} / {logs.length}건)
          </h3>
          <p className="text-sm text-muted" style={{ margin: 0 }}>
            모든 현황 수정, 분산 에이전트 수집, 증적 등록, 법령 동기화, 규칙 승인, 평가 실행 및 리포트 추출 이력이
            Append-only로 기록됩니다.
          </p>
        </div>

        <div className="search-bar">
          <button className="btn btn-sm btn-primary" onClick={handleVerify} disabled={verifying}>
            <ShieldCheck size={14} /> {verifying ? '검증 중...' : '해시체인 무결성 검증'}
          </button>
          <div style={{ position: 'relative', display: 'inline-flex', alignItems: 'center' }}>
            <Search size={14} style={{ position: 'absolute', left: 10, color: '#64748b' }} />
            <input
              type="text"
              className="input-text"
              style={{ paddingLeft: 30, width: 220 }}
              placeholder="행위자·액션·상세 검색..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <div className="filter-pills">
            {[
              ['ALL', '전체'],
              ['AGENT', '에이전트'],
              ['EVAL', '평가'],
              ['LAW', '법령·규칙'],
              ['REPORT', '리포트'],
            ].map(([val, lbl]) => (
              <button
                key={val}
                className={`pill ${category === val ? 'active' : ''}`}
                onClick={() => setCategory(val)}
              >
                {lbl}
              </button>
            ))}
          </div>
        </div>
      </div>

      {verifyErr && (
        <div className="alert alert-error" style={{ marginBottom: 12 }}>
          무결성 검증 오류: {verifyErr}
        </div>
      )}
      {verifyRes && (
        <div
          className={`alert ${verifyRes.ok ? 'alert-success' : 'alert-error'}`}
          style={{ marginBottom: 12, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}
        >
          {verifyRes.ok ? <ShieldCheck size={16} /> : <ShieldAlert size={16} />}
          <span>
            <strong>{verifyRes.ok ? '감사 로그 해시체인 정상' : '감사 로그 변조·불일치 탐지'}</strong> (모드:{' '}
            <code>{verifyRes.mode}</code> · 검증 줄 수: <strong className="tabular">{verifyRes.checkedLines}</strong>)
            {verifyRes.issues.length > 0 && ` — ${verifyRes.issues.map((i) => i.message).join(' / ')}`}
          </span>
        </div>
      )}

      <div className="table-wrap">
        <table className="data-table">
          <thead>
            <tr>
              <th>#</th>
              <th>시각 (UTC)</th>
              <th>행위자</th>
              <th>액션</th>
              <th>대상</th>
              <th>상세 내용</th>
            </tr>
          </thead>
          <tbody>
            {filtered.map((log) => (
              <tr key={log.id}>
                <td className="tabular text-muted">{log.id}</td>
                <td className="text-sm tabular" style={{ whiteSpace: 'nowrap' }}>
                  {log.timestamp.slice(0, 19).replace('T', ' ')}
                </td>
                <td>
                  <span className="source-chip">{log.actor}</span>
                </td>
                <td>
                  <code>{log.action}</code>
                </td>
                <td className="text-sm">{log.target}</td>
                <td className="text-sm">{log.detail}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};

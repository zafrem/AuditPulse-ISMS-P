import React, { useMemo, useState } from 'react';
import { History, Search } from 'lucide-react';
import type { AuditLogEntry } from '../types';

interface AuditLogPanelProps {
  logs: AuditLogEntry[];
}

export const AuditLogPanel: React.FC<AuditLogPanelProps> = ({ logs }) => {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<string>('ALL');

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

import React, { useCallback, useEffect, useState } from 'react';
import { ClipboardCheck, Download } from 'lucide-react';
import { api } from '../api';

type Templates = Awaited<ReturnType<typeof api.getTemplates>>['templates'];

export const TemplatePanel: React.FC = () => {
  const [templates, setTemplates] = useState<Templates>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => setTemplates((await api.getTemplates()).templates), []);
  useEffect(() => {
    load().catch(() => {});
  }, [load]);

  const act = async (fn: () => Promise<string | void>) => {
    setBusy(true);
    setError(null);
    try {
      const msg = await fn();
      if (msg) setNotice(msg);
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="card">
      <h3 className="card-title">
        <ClipboardCheck size={18} /> 법령 점검 템플릿 (회사 공통)
      </h3>
      <p className="text-sm text-muted">
        법령 버전별로 한 번 만들어 승인하면 모든 회사가 같은 템플릿을 씁니다. 생성 시 회사 데이터는 전송하지 않으며, 회사별 체크리스트는
        템플릿에 규칙 엔진 판정을 채워 만들기 때문에 토큰이 들지 않습니다.
      </p>
      <div className="btn-row">
        <button
          className="btn btn-primary"
          disabled={busy}
          onClick={() =>
            act(async () => {
              const { results } = await api.generateTemplates();
              return results.map((r) => `${r.lawId}: 신규 ${r.generatedArticles}, 재사용 ${r.reusedArticles}${r.errors.length ? `, 오류 ${r.errors.length}` : ''}`).join(' / ');
            })
          }
        >
          템플릿 생성·갱신 (변경 조문만)
        </button>
        <button className="btn btn-outline" onClick={() => void api.downloadChecklist().catch((e) => setError((e as Error).message))}>
          <Download size={15} /> 회사 체크리스트 (Markdown)
        </button>
      </div>
      {notice && <div className="alert alert-success">{notice}</div>}
      {error && <div className="alert alert-error">{error}</div>}
      <table className="data-table">
        <thead>
          <tr>
            <th>법령</th>
            <th>초안</th>
            <th>승인본</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {templates.map((t) => (
            <tr key={t.lawId}>
              <td>{t.lawId}</td>
              <td>{t.draft ? `${t.draft.versionKey} · ${t.draft.articles}개 조문` : '-'}</td>
              <td>{t.approved ? `${t.approved.versionKey} · ${t.approved.approvedBy ?? ''}` : '미승인'}</td>
              <td>
                {t.draft && t.draft.versionKey !== t.approved?.versionKey && (
                  <button className="btn btn-sm btn-primary" disabled={busy} onClick={() => act(() => api.approveTemplate(t.lawId).then(() => `${t.lawId} 승인 완료`))}>
                    검수 후 승인
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};

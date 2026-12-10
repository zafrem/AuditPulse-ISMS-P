import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import yaml from 'js-yaml';
import { LAWS_DIR } from '../paths.js';
import type { EvaluationRule, LawBaseline, RuleDraftProposal } from '../types.js';

export const FALLBACK_LAW_BASELINES: LawBaseline[] = [
  {
    lawId: 'LAW-PIPA',
    lawName: '개인정보 보호법',
    mstCode: '21445',
    currentVersion: '법률 제21445호 (2026.09.11 시행)',
    effectiveDate: '2026-09-11',
    lastSyncedAt: new Date().toISOString(),
    sourceMode: 'BUILTIN_BASELINE',
    keyArticlesCount: 9,
    markdownFile: 'laws/LAW-PIPA.md',
  },
  {
    lawId: 'LAW-SAFE',
    lawName: '개인정보의 안전성 확보조치 기준',
    mstCode: 'PIPC-2026-9',
    currentVersion: '개인정보보호위원회 고시 제2026-9호 (2026.07.01 시행)',
    effectiveDate: '2026-07-01',
    lastSyncedAt: new Date().toISOString(),
    sourceMode: 'BUILTIN_BASELINE',
    keyArticlesCount: 7,
    markdownFile: 'laws/LAW-SAFE.md',
  },
  {
    lawId: 'LAW-ICNA',
    lawName: '정보통신망 이용촉진 및 정보보호 등에 관한 법률',
    mstCode: '21988',
    currentVersion: '법률 제21988호 (2026.10.02 시행)',
    effectiveDate: '2026-10-02',
    lastSyncedAt: new Date().toISOString(),
    sourceMode: 'BUILTIN_BASELINE',
    keyArticlesCount: 2,
    markdownFile: 'laws/LAW-ICNA.md',
  },
  {
    lawId: 'LAW-ISMSP',
    lawName: '정보보호 및 개인정보보호 관리체계 인증 등에 관한 고시',
    mstCode: 'MSIT-2024-30',
    currentVersion: '과기정통부 제2024-30호 · 개보위 제2024-8호 (101개 기준)',
    effectiveDate: '2024-07-24',
    lastSyncedAt: new Date().toISOString(),
    sourceMode: 'BUILTIN_BASELINE',
    keyArticlesCount: 101,
    markdownFile: 'laws/LAW-ISMSP.md',
  },
];

function parseFrontmatter(markdown: string): Record<string, unknown> | null {
  const match = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!match) return null;
  try {
    const parsed = yaml.load(match[1]);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * 로컬 laws/LAW-*.md 파일에서 법령 기준 메타데이터를 로드
 */
export function loadLocalMarkdownLaws(): LawBaseline[] {
  if (!fs.existsSync(LAWS_DIR)) {
    return FALLBACK_LAW_BASELINES;
  }

  const files = fs
    .readdirSync(LAWS_DIR)
    .filter((f) => /^LAW-[A-Z0-9_-]+\.md$/i.test(f))
    .sort();

  const now = new Date().toISOString();
  const baselines: LawBaseline[] = [];

  for (const fileName of files) {
    const fullPath = path.join(LAWS_DIR, fileName);
    const content = fs.readFileSync(fullPath, 'utf-8');
    const fm = parseFrontmatter(content);
    if (!fm || typeof fm.lawId !== 'string' || typeof fm.lawName !== 'string') {
      continue;
    }

    baselines.push({
      lawId: fm.lawId,
      lawName: fm.lawName,
      mstCode: String(fm.mstCode ?? ''),
      currentVersion: String(fm.currentVersion ?? ''),
      effectiveDate: String(fm.effectiveDate ?? ''),
      lastSyncedAt: now,
      sourceMode: 'LOCAL_MARKDOWN',
      keyArticlesCount: Number(fm.keyArticlesCount ?? 0),
      markdownFile: `laws/${fileName}`,
    });
  }

  return baselines.length > 0 ? baselines : FALLBACK_LAW_BASELINES;
}

export const INITIAL_LAW_BASELINES: LawBaseline[] = loadLocalMarkdownLaws();

export function readLawMarkdownContent(lawId: string): { fileName: string; content: string } | null {
  if (!/^LAW-[A-Z0-9_-]+$/i.test(lawId)) return null;
  const fileName = `${lawId}.md`;
  const fullPath = path.join(LAWS_DIR, fileName);
  if (!fs.existsSync(fullPath)) return null;
  return {
    fileName: `laws/${fileName}`,
    content: fs.readFileSync(fullPath, 'utf-8'),
  };
}

export interface LawSyncResult {
  mode: 'OPEN_API' | 'LOCAL_MARKDOWN' | 'MOCK_SIMULATION';
  syncedAt: string;
  updatedBaselines: LawBaseline[];
  detectedChanges: number;
  generatedProposal?: RuleDraftProposal;
  message: string;
}

/**
 * 국가법령정보센터 Open API 연동 (LAW_API_OC 설정 시 실제 조회)
 * 미설정 시 로컬 laws/*.md Markdown 파일에서 직접 동기화 및 (옵션) 법령 개정 Diff 시뮬레이션 실행
 */
export async function syncLawsAndProposeDraft(params: {
  existingBaselines: LawBaseline[];
  activeRules: EvaluationRule[];
  simulateAmendment?: boolean;
}): Promise<LawSyncResult> {
  const oc = process.env.LAW_API_OC?.trim();
  const now = new Date().toISOString();

  if (oc && !params.simulateAmendment) {
    const updated: LawBaseline[] = [];
    for (const baseline of params.existingBaselines) {
      if (baseline.lawId === 'LAW-PIPA' || baseline.lawId === 'LAW-ICNA') {
        try {
          const url = new URL('https://www.law.go.kr/DRF/lawSearch.do');
          url.searchParams.set('OC', oc);
          url.searchParams.set('target', 'law');
          url.searchParams.set('type', 'JSON');
          url.searchParams.set('query', baseline.lawName);

          const res = await fetch(url.toString(), { signal: AbortSignal.timeout(8000) });
          if (res.ok) {
            const payload = (await res.json()) as {
              LawSearch?: { law?: Array<{ 법령일련번호?: string; 시행일자?: string; 공포번호?: string }> };
            };
            const first = payload.LawSearch?.law?.[0];
            if (first) {
              const effRaw = first.시행일자 ?? '';
              const formattedEff =
                effRaw.length === 8
                  ? `${effRaw.slice(0, 4)}-${effRaw.slice(4, 6)}-${effRaw.slice(6, 8)}`
                  : baseline.effectiveDate;
              updated.push({
                ...baseline,
                mstCode: first.법령일련번호 ?? baseline.mstCode,
                effectiveDate: formattedEff,
                currentVersion: first.공포번호 ? `공포 제${first.공포번호}호 (${formattedEff})` : baseline.currentVersion,
                lastSyncedAt: now,
                sourceMode: 'OPEN_API',
              });
              continue;
            }
          }
        } catch {
          // 외부 API 장애 시 기존 기준 유지
        }
      }
      updated.push({ ...baseline, lastSyncedAt: now });
    }

    return {
      mode: 'OPEN_API',
      syncedAt: now,
      updatedBaselines: updated,
      detectedChanges: 0,
      message: '국가법령정보센터 Open API 동기화를 완료했습니다.',
    };
  }

  // 로컬 laws/*.md 파일에서 최신 기준 다시 읽기
  const localBaselines = loadLocalMarkdownLaws();

  if (!params.simulateAmendment) {
    return {
      mode: 'LOCAL_MARKDOWN',
      syncedAt: now,
      updatedBaselines: localBaselines,
      detectedChanges: 0,
      message: `로컬 Markdown 저장소(laws/*.md)에서 법령 ${localBaselines.length}종을 동기화했습니다. (추후 LAW_API_OC 등록 시 Open API 자동 연동 전환)`,
    };
  }

  // 시뮬레이션: 안전성 확보조치 기준 제6조 제4항(취약점 점검 주기 365일 -> 180일 강화) 개정 가정
  const targetRule = params.activeRules.find((r) => r.ruleId === 'RULE-TECH-010') ?? params.activeRules[0];
  const diffBefore =
    '제6조 제4항: 개인정보처리자는 연 1회(365일) 이상 주요 정보자산 및 개인정보처리시스템의 취약점을 점검·조치하여야 한다.';
  const diffAfter =
    '제6조 제4항 (개정안): 5만 명 이상의 정보주체를 처리하는 개인정보처리자는 반기 1회(180일) 이상 취약점을 정기 점검·조치하여야 한다.';

  const proposedRule: EvaluationRule = {
    ...targetRule,
    version: `${targetRule.version}-draft-${Date.now().toString().slice(-4)}`,
    status: 'DRAFT',
    title: '주요 정보자산 반기 1회(180일) 이상 정기 취약점 점검 수행 (개정안 반영)',
    lawReferences: [
      {
        lawId: 'LAW-SAFE',
        lawName: '개인정보의 안전성 확보조치 기준',
        article: '제6조 제4항 (개정)',
        effectiveDate: now.slice(0, 10),
        summary: '5만 명 이상 처리 기업 반기 1회(180일) 이상 정기 취약점 점검·보완 의무.',
      },
    ],
    evaluation: {
      all: [{ fact: 'tech.vulnerability_scan_interval_days', op: '<=', value: 180 }],
    },
    remediation: {
      title: '취약점 정기 점검 주기를 반기 1회(180일) 이내로 단축',
      action: '개정된 안전성 확보조치 기준에 따라 취약점 진단 주기를 180일 이하로 상향하고 조치 증적을 관리하십시오.',
    },
  };

  let generatedBy: RuleDraftProposal['generatedBy'] = 'RULE_DIFF_ENGINE';
  let changeSummary =
    '취약점 정기 점검 주기 요건이 연 1회(365일)에서 반기 1회(180일)로 강화됨에 따라 RULE-TECH-010의 임계치를 <= 180으로 조정하는 초안을 생성했습니다.';

  const openaiKey = process.env.OPENAI_API_KEY?.trim();
  if (openaiKey) {
    try {
      const llmRes = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${openaiKey}`,
        },
        body: JSON.stringify({
          model: 'gpt-4o-mini',
          temperature: 0,
          messages: [
            {
              role: 'system',
              content:
                '당신은 한국 개인정보보호법·ISMS-P 규칙 분석기입니다. 공개 법령 변경 전/후 텍스트를 2문장 이내의 한국어로 요약하십시오.',
            },
            {
              role: 'user',
              content: `변경 전: ${diffBefore}\n변경 후: ${diffAfter}`,
            },
          ],
        }),
        signal: AbortSignal.timeout(8000),
      });
      if (llmRes.ok) {
        const data = (await llmRes.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
        };
        const content = data.choices?.[0]?.message?.content?.trim();
        if (content) {
          changeSummary = content;
          generatedBy = 'OPENAI_LLM';
        }
      }
    } catch {
      // LLM 호출 실패 시 결정론적 Diff 요약으로 폴백
    }
  }

  const proposal: RuleDraftProposal = {
    id: `draft-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`,
    createdAt: now,
    status: 'PENDING',
    lawName: '개인정보의 안전성 확보조치 기준',
    changedArticle: '제6조 제4항',
    changeSummary,
    diffBefore,
    diffAfter,
    generatedBy,
    proposedRule,
  };

  return {
    mode: 'MOCK_SIMULATION',
    syncedAt: now,
    updatedBaselines: localBaselines,
    detectedChanges: 1,
    generatedProposal: proposal,
    message: '법령 개정 1건이 감지되어 규칙 초안(승인 대기)을 생성했습니다. 관리자 승인 후 평가 엔진에 반영됩니다.',
  };
}

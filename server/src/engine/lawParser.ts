import crypto from 'node:crypto';
import yaml from 'js-yaml';

export interface LawArticle {
  /** 정규화된 조문 번호 (예: 제6조, 제28조의8, 별표7) */
  articleNo: string;
  title: string;
  /** 법령 원문 텍스트 (시스템이 덧붙인 연계 주석은 제외) */
  text: string;
  /** 정규화한 원문의 SHA-256 */
  hash: string;
  /** 문서에 명시된 연계 규칙 ID (주석에서 추출, 해시 대상 아님) */
  linkedRuleIds: string[];
}

export interface LawSnapshot {
  lawId: string;
  lawName: string;
  /** 시행일|버전 문자열: 법령 개정 식별자 */
  versionKey: string;
  effectiveDate: string;
  currentVersion: string;
  capturedAt: string;
  sourceMode: 'LOCAL_MARKDOWN' | 'OPEN_API';
  /** 모든 조문 해시를 결합한 문서 해시 */
  docHash: string;
  articles: LawArticle[];
}

const sha256 = (s: string) => crypto.createHash('sha256').update(s, 'utf-8').digest('hex');

/** 비교를 위한 공백 정규화 */
export function normalizeText(text: string): string {
  return text
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter((l) => l.length > 0)
    .join('\n');
}

/** '제 6 조의 2', '제6조의2' → '제6조의2', '별표 7' → '별표7'. 인식 불가면 null */
export function normalizeArticleNo(raw: string): string | null {
  const compact = raw.replace(/\s+/g, '');
  const m = /^(제\d+조(?:의\d+)?|별표\d+)/.exec(compact);
  return m ? m[1] : null;
}

/** 규칙의 법령 참조('제6조 제4항', '별표 7 (1.2.3)')에서 조문 번호만 추출 */
export function articleNoFromReference(ref: string): string | null {
  return normalizeArticleNo(ref);
}

const ANNOTATION_PREFIX = /^\s*-\s*\*\*연계 ISMS-P 통제항목\*\*/;

function parseFrontmatter(markdown: string): { meta: Record<string, unknown>; body: string } {
  const m = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!m) return { meta: {}, body: markdown };
  let meta: Record<string, unknown> = {};
  try {
    const parsed = yaml.load(m[1]);
    if (parsed && typeof parsed === 'object') meta = parsed as Record<string, unknown>;
  } catch {
    // 프론트매터 오류는 메타 없음으로 처리
  }
  return { meta, body: markdown.slice(m[0].length) };
}

export function buildSnapshot(
  meta: Pick<LawSnapshot, 'lawId' | 'lawName' | 'effectiveDate' | 'currentVersion' | 'sourceMode'>,
  articles: LawArticle[],
  capturedAt = new Date().toISOString(),
): LawSnapshot {
  const sorted = [...articles].sort((a, b) => a.articleNo.localeCompare(b.articleNo, 'ko'));
  return {
    ...meta,
    versionKey: `${meta.effectiveDate}|${meta.currentVersion}`,
    capturedAt,
    docHash: sha256(sorted.map((a) => `${a.articleNo}:${a.hash}`).join('\n')),
    articles: sorted,
  };
}

function makeArticle(articleNo: string, title: string, rawLines: string[]): LawArticle {
  const linked = new Set<string>();
  const kept: string[] = [];
  for (const line of rawLines) {
    if (ANNOTATION_PREFIX.test(line)) {
      for (const id of line.match(/RULE-[A-Z]+-\d+[A-Z]?/g) ?? []) linked.add(id);
      continue; // 시스템 주석은 법령 원문이 아니므로 해시에서 제외
    }
    kept.push(line);
  }
  const text = normalizeText(kept.join('\n'));
  return { articleNo, title, text, hash: sha256(`${title}\n${text}`), linkedRuleIds: Array.from(linked).sort() };
}

/**
 * 로컬 Markdown 법령 파일을 조문 단위로 구조화한다.
 * `## 제N조(의M) (제목)` 또는 `## 별표 N ...` 헤딩이 조문 경계이며, 하위 `###` 절은 해당 조문 본문에 포함된다.
 */
export function parseLawMarkdown(content: string, capturedAt = new Date().toISOString()): LawSnapshot | null {
  const { meta, body } = parseFrontmatter(content);
  if (typeof meta.lawId !== 'string' || typeof meta.lawName !== 'string') return null;

  const articles: LawArticle[] = [];
  let current: { no: string; title: string; lines: string[] } | null = null;
  const flush = () => {
    if (current) articles.push(makeArticle(current.no, current.title, current.lines));
    current = null;
  };

  for (const line of body.split(/\r?\n/)) {
    const h = /^##\s+(.+?)\s*$/.exec(line);
    if (h && !line.startsWith('###')) {
      flush();
      const no = normalizeArticleNo(h[1]);
      if (no) {
        const title = h[1].replace(/^(제\s*\d+\s*조(?:\s*의\s*\d+)?|별표\s*\d+)\s*/, '').replace(/^[\s\-—()（）]+|[\s()（）]+$/g, '');
        current = { no, title, lines: [] };
      }
      continue;
    }
    if (current) current.lines.push(line);
  }
  flush();

  return buildSnapshot(
    {
      lawId: meta.lawId,
      lawName: meta.lawName,
      effectiveDate: String(meta.effectiveDate ?? ''),
      currentVersion: String(meta.currentVersion ?? ''),
      sourceMode: 'LOCAL_MARKDOWN',
    },
    articles,
    capturedAt,
  );
}

// ---------------------------------------------------------------------------
// 국가법령정보센터 Open API (lawService.do, target=law, type=JSON) 응답 파싱
// ---------------------------------------------------------------------------

type Json = unknown;
const asArray = <T>(v: T | T[] | undefined | null): T[] => (v === undefined || v === null ? [] : Array.isArray(v) ? v : [v]);

/** 항·호·목 구조가 중첩 배열/문자열로 섞여 오므로 모든 문자열을 순서대로 이어 붙인다. */
function flattenText(node: Json): string[] {
  if (node === null || node === undefined) return [];
  if (typeof node === 'string') return [node];
  if (typeof node === 'number') return [String(node)];
  if (Array.isArray(node)) return node.flatMap(flattenText);
  if (typeof node === 'object') {
    return Object.entries(node as Record<string, Json>)
      // 시행일자·변경여부·키 등 메타데이터 필드는 본문이 아니므로 제외 (항번호·호번호 등은 본문 일부로 유지)
      .filter(([k]) => !/(여부|일자|키|변경)/.test(k))
      .flatMap(([, v]) => flattenText(v));
  }
  return [];
}

export function parseOpenApiLawJson(payload: Json): LawArticle[] {
  const law = (payload as { 법령?: { 조문?: { 조문단위?: Json } } })?.법령;
  const units = asArray(law?.조문?.조문단위 as Array<Record<string, Json>> | Record<string, Json> | undefined);
  const articles: LawArticle[] = [];
  for (const u of units) {
    // 전문(조문여부=전문)은 편·장 제목이므로 제외
    if (u['조문여부'] && u['조문여부'] !== '조문') continue;
    const num = String(u['조문번호'] ?? '').trim();
    const branch = String(u['조문가지번호'] ?? '').trim();
    const no = normalizeArticleNo(`제${num}조${branch ? `의${branch}` : ''}`);
    if (!no) continue;
    const title = String(u['조문제목'] ?? '').trim();
    const head = String(u['조문내용'] ?? '').trim();
    const rest = flattenText(u['항']);
    articles.push(makeArticle(no, title, [head, ...rest]));
  }
  return articles;
}

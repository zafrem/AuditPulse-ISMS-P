import Anthropic from '@anthropic-ai/sdk';
import type { AuditPulseStore } from '../db.js';

/** 기본 모델: Claude Opus 5.5. 제품 설정(PUT /settings/llm) 또는 LAW_LLM_MODEL 로 바꿀 수 있다. */
export const DEFAULT_LLM_MODEL = 'claude-opus-5-5';
export const EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export type LlmEffort = (typeof EFFORT_LEVELS)[number];

export interface LlmSettings {
  /** LLM 보조 기능 사용 여부 (키가 있어도 끌 수 있음) */
  enabled: boolean;
  model: string;
  effort: LlmEffort;
  /**
   * 회사 현황(설정값·판정 결과)을 Claude API로 보내 법령과 대조 분석하는 것을 허용할지.
   * 기본 꺼짐: 켜야만 법령-현황 대조 분석이 동작한다. 개인정보 원문·증적 파일·회사명은 어떤 경우에도 보내지 않는다.
   */
  allowCompanyData: boolean;
}

export function defaultLlmSettings(): LlmSettings {
  return {
    enabled: true,
    model: process.env.LAW_LLM_MODEL?.trim() || DEFAULT_LLM_MODEL,
    effort: 'medium',
    allowCompanyData: false,
  };
}

export interface LlmUsage {
  calls: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
}

let usageStore: AuditPulseStore | null = null;

export function getLlmUsage(store: AuditPulseStore): LlmUsage {
  try {
    return { calls: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, ...(JSON.parse(store.getMeta('llm_usage', '{}')) as Partial<LlmUsage>) };
  } catch {
    return { calls: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 };
  }
}

function recordUsage(u: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number | null }): void {
  if (!usageStore) return;
  const cur = getLlmUsage(usageStore);
  usageStore.setMeta(
    'llm_usage',
    JSON.stringify({
      calls: cur.calls + 1,
      inputTokens: cur.inputTokens + (u.input_tokens ?? 0),
      outputTokens: cur.outputTokens + (u.output_tokens ?? 0),
      cacheReadTokens: cur.cacheReadTokens + (u.cache_read_input_tokens ?? 0),
    }),
  );
}

// 서버 프로세스의 현재 설정 (시작 시 DB에서 로드, 설정 변경 시 갱신)
let runtime: LlmSettings = defaultLlmSettings();

export function getRuntimeLlmSettings(): LlmSettings {
  return runtime;
}

export function loadLlmSettings(store: AuditPulseStore): LlmSettings {
  usageStore = store;
  let stored: Partial<LlmSettings> = {};
  try {
    stored = JSON.parse(store.getMeta('llm_settings', '{}')) as Partial<LlmSettings>;
  } catch {
    stored = {};
  }
  runtime = sanitizeLlmSettings({ ...defaultLlmSettings(), ...stored });
  return runtime;
}

export function sanitizeLlmSettings(input: Partial<LlmSettings>): LlmSettings {
  const base = defaultLlmSettings();
  const model = typeof input.model === 'string' && /^[A-Za-z0-9._-]{3,64}$/.test(input.model.trim()) ? input.model.trim() : base.model;
  const effort = EFFORT_LEVELS.includes(input.effort as LlmEffort) ? (input.effort as LlmEffort) : base.effort;
  return {
    enabled: typeof input.enabled === 'boolean' ? input.enabled : base.enabled,
    model,
    effort,
    allowCompanyData: input.allowCompanyData === true,
  };
}

export function saveLlmSettings(store: AuditPulseStore, input: Partial<LlmSettings>): LlmSettings {
  runtime = sanitizeLlmSettings({ ...runtime, ...input });
  store.setMeta('llm_settings', JSON.stringify(runtime));
  return runtime;
}

export function apiKeyPresent(): boolean {
  return Boolean(process.env.ANTHROPIC_API_KEY?.trim());
}

/** 키가 있고 설정에서 켜져 있을 때만 LLM 보조 기능을 쓴다. */
export function llmConfigured(): boolean {
  return apiKeyPresent() && runtime.enabled;
}

/**
 * Claude API(공식 SDK)로 JSON 객체 하나를 요청한다. 키 미설정·비활성·거절(refusal)·오류·JSON 아님이면 null.
 * 전송 내용은 호출부가 책임진다.
 */
export async function askClaudeJson(
  system: string,
  user: string,
  opts: { fetchImpl?: typeof fetch; timeoutMs?: number; maxTokens?: number } = {},
): Promise<Record<string, unknown> | null> {
  const apiKey = process.env.ANTHROPIC_API_KEY?.trim();
  if (!apiKey || !runtime.enabled) return null;
  try {
    const client = new Anthropic({ apiKey, fetch: opts.fetchImpl, maxRetries: 2, timeout: opts.timeoutMs ?? 120_000 });
    const res = await client.messages.create({
      model: runtime.model,
      max_tokens: opts.maxTokens ?? 8000,
      output_config: { effort: runtime.effort },
      system,
      messages: [{ role: 'user', content: user }],
    });
    recordUsage(res.usage);
    if (res.stop_reason === 'refusal' || res.stop_reason === 'max_tokens') return null;
    const text = res.content.find((b): b is Anthropic.TextBlock => b.type === 'text')?.text ?? '';
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start < 0 || end <= start) return null;
    const parsed: unknown = JSON.parse(text.slice(start, end + 1));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

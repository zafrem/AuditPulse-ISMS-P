import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AuditPulseStore } from '../src/db.js';
import { INITIAL_RULES } from '../src/engine/rules.js';
import { diffSnapshots } from '../src/engine/lawDiff.js';
import { normalizeArticleNo, parseLawMarkdown, parseOpenApiLawJson, articleNoFromReference } from '../src/engine/lawParser.js';
import { fetchOpenApiSnapshot, runLawSync, withBackoff } from '../src/engine/lawPipeline.js';
import { validateRule } from '../src/engine/ruleValidation.js';
import { readLawMarkdownContent } from '../src/engine/lawSync.js';

const safeMd = () => readLawMarkdownContent('LAW-SAFE')!.content;

test('조문 번호 정규화와 규칙 참조에서 조문 추출', () => {
  assert.equal(normalizeArticleNo('제 6 조의 2 (인터넷망의 차단 조치 등)'), '제6조의2');
  assert.equal(normalizeArticleNo('별표 7 — ISMS-P'), '별표7');
  assert.equal(normalizeArticleNo('총칙'), null);
  assert.equal(articleNoFromReference('제6조 제4항'), '제6조');
  assert.equal(articleNoFromReference('제8조 제1항 단서'), '제8조');
  assert.equal(articleNoFromReference('별표 7 (1.2.3)'), '별표7');
  assert.equal(articleNoFromReference('제28조의8'), '제28조의8');
});

test('Markdown 법령을 조문 단위로 파싱하고, 시스템 연계 주석 변경은 Diff로 보지 않음', () => {
  const snap = parseLawMarkdown(safeMd())!;
  const nos = snap.articles.map((a) => a.articleNo);
  assert.ok(nos.includes('제6조') && nos.includes('제6조의2') && nos.includes('제9조'));
  const art6 = snap.articles.find((a) => a.articleNo === '제6조')!;
  assert.equal(art6.title, '접근통제');
  assert.ok(art6.linkedRuleIds.includes('RULE-TECH-010'));
  assert.ok(!art6.text.includes('연계 ISMS-P'), '주석은 원문 해시에서 제외');

  // 연계 주석만 바꿔도 해시 동일, 본문을 바꾸면 해시 변경
  const annotationEdited = safeMd().replace('(`RULE-TECH-010`)', '(`RULE-TECH-010`, `RULE-TECH-999`)');
  assert.equal(parseLawMarkdown(annotationEdited)!.docHash, snap.docHash);
  const bodyEdited = safeMd().replace('정기적인 취약점 점검 및 보완 조치를 이행한다.', '반기 1회 이상 취약점 점검 및 보완 조치를 이행한다.');
  const snap2 = parseLawMarkdown(bodyEdited)!;
  assert.notEqual(snap2.docHash, snap.docHash);

  const changes = diffSnapshots(snap, snap2, INITIAL_RULES);
  assert.equal(changes.length, 1);
  assert.equal(changes[0].articleNo, '제6조');
  assert.equal(changes[0].changeType, 'MODIFIED');
  assert.ok(changes[0].before.includes('정기적인'));
  assert.ok(changes[0].after.includes('반기 1회'));
  const ids = changes[0].impactedRules.map((r) => r.ruleId).sort();
  assert.deepEqual(ids, ['RULE-TECH-001', 'RULE-TECH-009', 'RULE-TECH-010']);
});

test('조문 신설·삭제·개정 감지', () => {
  const base = parseLawMarkdown(safeMd())!;
  const added = parseLawMarkdown(safeMd() + '\n## 제10조 (신설 조문)\n- 신설된 요건이다.\n')!;
  const removed = parseLawMarkdown(safeMd().replace(/## 제9조[\s\S]*$/, ''))!;
  assert.deepEqual(diffSnapshots(base, added, INITIAL_RULES).map((c) => [c.articleNo, c.changeType]), [['제10조', 'ADDED']]);
  const rm = diffSnapshots(base, removed, INITIAL_RULES);
  assert.deepEqual(rm.map((c) => [c.articleNo, c.changeType]), [['제9조', 'REMOVED']]);
  assert.ok(rm[0].impactedRules.some((r) => r.ruleId === 'RULE-TECH-012'));
});

test('Open API 조문 JSON 파싱, 지수 백오프 재시도, 장애 시 로컬 폴백', async () => {
  const articles = parseOpenApiLawJson({
    법령: {
      조문: {
        조문단위: [
          { 조문번호: '1', 조문여부: '전문', 조문내용: '제1장 총칙' },
          { 조문번호: '21', 조문여부: '조문', 조문제목: '개인정보의 파기', 조문내용: '제21조(개인정보의 파기) ① 파기한다.', 항: [{ 항내용: '② 복구 불가능하게 파기', 호: [{ 호내용: '1. 전자적 파일' }] }] },
          { 조문번호: '28', 조문가지번호: '8', 조문여부: '조문', 조문제목: '국외 이전', 조문내용: '제28조의8(국외 이전)', 조문시행일자: '20260911' },
        ],
      },
    },
  });
  assert.deepEqual(articles.map((a) => a.articleNo), ['제21조', '제28조의8']);
  assert.ok(articles[0].text.includes('복구 불가능') && articles[0].text.includes('전자적 파일'));
  assert.ok(!articles[1].text.includes('20260911'), '시행일자 같은 메타데이터는 본문에서 제외');

  // 백오프: 2번 실패 후 성공, 대기 시간은 500, 1000ms
  const waits: number[] = [];
  let calls = 0;
  const v = await withBackoff(async () => { calls += 1; if (calls < 3) throw new Error('x'); return 'ok'; }, { sleep: async (ms) => { waits.push(ms); } });
  assert.equal(v, 'ok');
  assert.deepEqual(waits, [500, 1000]);
  await assert.rejects(withBackoff(async () => { throw new Error('always'); }, { attempts: 2, sleep: async () => {} }), /always/);

  const fakeFetch = (async (url: string) => {
    const u = new URL(url);
    if (u.pathname.endsWith('lawSearch.do')) return Response.json({ LawSearch: { law: { 법령일련번호: '777', 법령명한글: '개인정보 보호법', 시행일자: '20260911', 공포번호: '21445' } } });
    return Response.json({ 법령: { 조문: { 조문단위: [{ 조문번호: '21', 조문여부: '조문', 조문제목: '파기', 조문내용: '제21조 파기' }] } } });
  }) as unknown as typeof fetch;
  const baseline = { lawId: 'LAW-PIPA', lawName: '개인정보 보호법', mstCode: '', currentVersion: '', effectiveDate: '', lastSyncedAt: '', sourceMode: 'LOCAL_MARKDOWN' as const, keyArticlesCount: 0 };
  const snap = await fetchOpenApiSnapshot('oc', baseline, { fetchImpl: fakeFetch, sleep: async () => {} });
  assert.equal(snap.sourceMode, 'OPEN_API');
  assert.equal(snap.effectiveDate, '2026-09-11');
  assert.equal(snap.articles.length, 1);

  // 전부 실패하면 로컬 Markdown 으로 폴백하고 경고를 남긴다
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ap-law-'));
  const prevOc = process.env.LAW_API_OC;
  process.env.LAW_API_OC = 'test-oc';
  try {
    const store = new AuditPulseStore(tmp);
    const res = await runLawSync(store, { fetchImpl: (async () => { throw new Error('network down'); }) as unknown as typeof fetch, sleep: async () => {} });
    assert.equal(res.mode, 'LOCAL_MARKDOWN');
    assert.ok(res.failures.some((f) => f.includes('LAW-PIPA') && f.includes('Open API 실패')));
    assert.equal(store.getLatestLawSnapshot('LAW-PIPA')?.sourceMode, 'LOCAL_MARKDOWN');
    assert.ok(store.getAuditLogs(20).some((l) => l.action === 'LAW_SYNC_WARNING'));
  } finally {
    if (prevOc === undefined) delete process.env.LAW_API_OC;
    else process.env.LAW_API_OC = prevOc;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('동기화 파이프라인: 최초 기준 스냅샷 → 조문 변경 감지 → 영향 규칙·초안(HITL) 생성, 중복 방지', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ap-law-pipe-'));
  try {
    const store = new AuditPulseStore(tmp);
    const first = await runLawSync(store, { actor: 'tester' });
    assert.equal(first.detectedChanges, 0);
    assert.equal(first.generatedProposals.length, 0);
    assert.ok(store.getLatestLawSnapshot('LAW-SAFE'));

    // 변경 없음: 재실행해도 스냅샷·초안이 늘지 않는다
    const again = await runLawSync(store, { actor: 'tester' });
    assert.equal(again.detectedChanges, 0);
    assert.equal(store.listLawSnapshotMeta('LAW-SAFE').length, 1);

    // 직전 스냅샷을 "개정 전" 상태로 바꿔 둔다: 제6조 본문 상이, 제9조 없음, 제99조 존재
    const latest = store.getLatestLawSnapshot('LAW-SAFE')!;
    const tampered = {
      ...latest,
      capturedAt: new Date(Date.now() - 1000).toISOString(),
      docHash: 'tampered',
      articles: [
        ...latest.articles.filter((a) => a.articleNo !== '제9조').map((a) => (a.articleNo === '제6조' ? { ...a, text: '개정 전 본문', hash: 'old-hash' } : a)),
        { articleNo: '제99조', title: '삭제될 조문', text: 'x', hash: 'h99', linkedRuleIds: [] },
      ],
    };
    store.saveLawSnapshot(tampered);

    const res = await runLawSync(store, { actor: 'tester' });
    const set = res.changeSets.find((s) => s.lawId === 'LAW-SAFE')!;
    const byNo = Object.fromEntries(set.changes.map((c) => [c.articleNo, c.changeType]));
    assert.deepEqual(byNo, { 제6조: 'MODIFIED', 제9조: 'ADDED', 제99조: 'REMOVED' });
    assert.equal(res.detectedChanges, 3);
    assert.equal(store.listLawChangeSets().length, 1);

    // 영향 규칙마다 초안 1건: 제6조(001, 009, 010) + 제9조(012). 삭제 조문은 초안 없음
    const draftRules = res.generatedProposals.map((p) => p.proposedRule.ruleId).sort();
    assert.deepEqual(draftRules, ['RULE-TECH-001', 'RULE-TECH-009', 'RULE-TECH-010', 'RULE-TECH-012']);
    for (const p of res.generatedProposals) {
      assert.equal(p.status, 'PENDING');
      assert.equal(p.proposedRule.status, 'DRAFT');
      assert.equal(p.needsManualEdit, true, 'LLM 없이는 평가 조건을 자동 변경하지 않는다');
      assert.ok(p.sourceChange?.hashAfter);
    }
    // HITL: 활성 규칙은 그대로
    assert.equal(store.getAllRules().find((r) => r.ruleId === 'RULE-TECH-010')?.version, '2026.1');

    // 같은 변경이 다시 감지돼도(같은 해시) 초안은 중복 생성되지 않는다
    store.saveLawSnapshot({ ...tampered, capturedAt: new Date().toISOString() });
    const dupRun = await runLawSync(store, { actor: 'tester' });
    assert.equal(dupRun.generatedProposals.length, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('LLM 보조: 스키마 검증을 통과한 제안만 반영하고 회사 현황은 전송하지 않음', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ap-law-llm-'));
  const prevKey = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = 'test-key';
  try {
    const store = new AuditPulseStore(tmp);
    await runLawSync(store, { actor: 't' });
    const latest = store.getLatestLawSnapshot('LAW-SAFE')!;
    // 지정 조문을 "개정 전" 상태로 되돌린 직전 스냅샷을 저장한다 (같은 조문·같은 해시의 재감지는 중복 초안 방지 대상)
    const tamper = (articleNo: string) =>
      store.saveLawSnapshot({
        ...latest, capturedAt: new Date().toISOString(), docHash: `t${Math.random()}`,
        articles: latest.articles.map((a) => (a.articleNo === articleNo ? { ...a, text: '개정 전', hash: `old${Math.random()}` } : a)),
      });
    const sent: string[] = [];
    const llm = (evaluation: unknown) =>
      (async (_url: string, init: { body: string }) => {
        sent.push(init.body);
        return Response.json({ choices: [{ message: { content: JSON.stringify({ summary: '취약점 점검 주기가 단축되었습니다.', evaluation }) } }] });
      }) as unknown as typeof fetch;

    // 유효한 제안 → 반영(needsManualEdit=false), 그래도 PENDING
    tamper('제6조');
    const ok = await runLawSync(store, { fetchImpl: llm({ all: [{ fact: 'tech.vulnerability_scan_interval_days', op: '<=', value: 180 }] }) });
    const p010 = ok.generatedProposals.find((p) => p.proposedRule.ruleId === 'RULE-TECH-010')!;
    assert.equal(p010.generatedBy, 'OPENAI_LLM');
    assert.equal(p010.needsManualEdit, false);
    assert.equal((p010.proposedRule.evaluation.all![0] as { value: number }).value, 180);
    assert.equal(p010.status, 'PENDING');

    // 스키마에 없는 팩트를 지어낸 제안 → 평가 조건은 반영하지 않고 수동 편집 필요
    tamper('제8조');
    const bad = await runLawSync(store, { fetchImpl: llm({ all: [{ fact: 'tech.made_up_fact', op: '==', value: true }] }) });
    const bad005 = bad.generatedProposals.find((p) => p.proposedRule.ruleId === 'RULE-TECH-005')!;
    assert.equal(bad005.needsManualEdit, true);
    assert.equal((bad005.proposedRule.evaluation.all![0] as { fact: string }).fact, 'tech.access_log_monthly_audit_enabled');

    // 전송 본문에는 회사 현황 값이 없고, 공개 조문·규칙 정의·팩트 목록만 있다
    assert.ok(sent.length > 0);
    for (const body of sent) {
      assert.ok(!body.includes('샘플테크'), '회사명 미전송');
      assert.ok(body.includes('allowedFacts') && body.includes('currentRule'));
    }
  } finally {
    if (prevKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = prevKey;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('규칙 검증(FR-LAW-007): 스키마에 없는 팩트·잘못된 연산자/값 거부', () => {
  const ok = INITIAL_RULES.find((r) => r.ruleId === 'RULE-TECH-010')!;
  assert.deepEqual(validateRule(ok), []);
  for (const rule of INITIAL_RULES) assert.deepEqual(validateRule(rule), [], rule.ruleId); // 내장 규칙은 모두 유효

  const bad = (evaluation: unknown) => validateRule({ ...ok, evaluation: evaluation as typeof ok.evaluation });
  assert.ok(bad({ all: [{ fact: 'nope.fact', op: '==', value: true }] })[0].includes('스키마에 없는'));
  assert.ok(bad({ all: [{ fact: 'tech.admin_mfa_enabled', op: '>=', value: 3 }] }).length > 0);
  assert.ok(bad({ all: [{ fact: 'tech.vulnerability_scan_interval_days', op: '<=', value: 'abc' }] }).length > 0);
  assert.ok(bad({ all: [{ fact: 'tech.tls_min_version', op: 'in', value: ['TLS_9'] }] }).length > 0);
  assert.ok(bad({}).length > 0);
  assert.ok(validateRule({ ...ok, severity: 'SEVERE' as never }).length > 0);
});

test('REST: 초안 편집(PATCH)·검증 후에만 수동 편집 필요 초안 승인, 변경 이력 조회', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ap-law-rest-'));
  const prevTokens = process.env.AUDITPULSE_API_TOKENS;
  delete process.env.AUDITPULSE_API_TOKENS;
  const { createApp } = await import('../src/index.js');
  const { app, store, monitor } = createApp(tmp);
  const server = app.listen(0);
  try {
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/v1`;
    await runLawSync(store, { actor: 't' });
    const latest = store.getLatestLawSnapshot('LAW-SAFE')!;
    store.saveLawSnapshot({
      ...latest, capturedAt: new Date().toISOString(), docHash: 'x',
      articles: latest.articles.map((a) => (a.articleNo === '제6조' ? { ...a, text: '개정 전', hash: 'old' } : a)),
    });
    const sync = await (await fetch(`${base}/laws/sync`, { method: 'POST' })).json() as { generatedProposals: Array<{ id: string; proposedRule: { ruleId: string } }> };
    const draft = sync.generatedProposals.find((p) => p.proposedRule.ruleId === 'RULE-TECH-010')!;

    const changes = await (await fetch(`${base}/laws/changes`)).json() as { changeSets: Array<{ lawId: string }> };
    assert.equal(changes.changeSets[0].lawId, 'LAW-SAFE');

    // 편집 전에는 승인 불가
    assert.equal((await fetch(`${base}/laws/proposals/${draft.id}/approve`, { method: 'POST' })).status, 409);
    const post = (body: unknown) => fetch(`${base}/laws/proposals/${draft.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    // 잘못된 규칙은 거부
    assert.equal((await post({ evaluation: { all: [{ fact: 'bogus', op: '==', value: 1 }] } })).status, 400);
    // 유효한 편집 후 승인 가능
    assert.equal((await post({ evaluation: { all: [{ fact: 'tech.vulnerability_scan_interval_days', op: '<=', value: 180 }] } })).status, 200);
    assert.equal((await fetch(`${base}/laws/proposals/${draft.id}/approve`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 200);
    const active = store.getAllRules().find((r) => r.ruleId === 'RULE-TECH-010')!;
    assert.equal((active.evaluation.all![0] as { value: number }).value, 180);
    assert.equal(active.status, 'ACTIVE');
    monitor.configure({ enabled: false });
  } finally {
    server.close();
    if (prevTokens !== undefined) process.env.AUDITPULSE_API_TOKENS = prevTokens;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('통제 커버리지: 마스터 없음 → 코드 미검증, 마스터 있음 → 규칙 연결·자동수집 분류, TBD 미검증 표시', async () => {
  const { computeCoverage, loadControlMaster, ruleAutomationLevel } = await import('../src/engine/controls.js');
  const none = computeCoverage(INITIAL_RULES, null);
  assert.equal(none.masterLoaded, false);
  assert.equal(none.coveragePercent, null);
  assert.ok(none.unverifiedRules.length > 0);
  assert.deepEqual(none.invalidRules, []);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ap-ctl-'));
  try {
    const csv = path.join(tmp, 'c.csv');
    fs.writeFileSync(csv, '﻿code,name,domain\n2.5.3,"사용자 인증, 테스트",2\n9.9.9,없는 통제,2\nbad,무시,2\n');
    const master = loadControlMaster(csv)!;
    assert.deepEqual(master.map((m) => m.code), ['2.5.3', '9.9.9']);
    assert.equal(master[0].name, '사용자 인증, 테스트');
    const cov = computeCoverage(INITIAL_RULES, master);
    assert.equal(cov.masterCount, 2);
    assert.ok(cov.controls.find((c) => c.code === '9.9.9')!.automation === 'NO_RULE');
    assert.ok(cov.covered >= 1 && cov.coveragePercent! > 0);
    assert.ok(cov.unverifiedRules.some((r) => r.code === 'TBD'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  assert.equal(loadControlMaster('/nonexistent.csv'), null);
  assert.equal(ruleAutomationLevel(INITIAL_RULES.find((r) => r.ruleId === 'RULE-TECH-013')!), 'AUTO');
});

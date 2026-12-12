import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AuditPulseStore } from '../src/db.js';
import { ContinuousMonitor } from '../src/scheduler.js';
import { INITIAL_RULES } from '../src/engine/rules.js';
import { buildProvenance } from '../src/engine/provenance.js';
import {
  evaluateFrameworkFromRun,
  generateFrameworkMarkdownReport,
  getFrameworkPack,
  listFrameworkPacks,
} from '../src/engine/frameworks.js';

test('멀티 프레임워크 팩 6종(isms-p, iso27001, soc2, csap, efsr, pci-dss)이 동적으로 로드되고 Crosswalk 규칙 ID가 모두 유효하다', () => {
  const packs = listFrameworkPacks();
  const ids = packs.map((p) => p.manifest.id);
  assert.equal(ids[0], 'isms-p'); // 기본 팩 최상단 정렬
  for (const expected of ['iso27001', 'soc2', 'csap', 'efsr', 'pci-dss']) {
    assert.ok(ids.includes(expected), `프레임워크 팩 누락: ${expected}`);
  }

  const validRuleIds = new Set(INITIAL_RULES.map((r) => r.ruleId));
  for (const pack of packs) {
    assert.ok(pack.controls.length > 0, `${pack.manifest.id} controls 비어 있음`);
    if (pack.crosswalk) {
      for (const [ctrlCode, ruleIds] of Object.entries(pack.crosswalk)) {
        for (const ruleId of ruleIds) {
          assert.ok(
            validRuleIds.has(ruleId),
            `${pack.manifest.id} crosswalk ${ctrlCode} -> 존재하지 않는 규칙 ${ruleId}`,
          );
        }
      }
    }
  }
});

test('단일 EvaluationRun(Collect Once)으로 ISMS-P, ISO 27001, SOC 2 동시 판정 및 Markdown 리포트를 생성한다', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'auditpulse-fw-'));
  const store = new AuditPulseStore(dir);
  const monitor = new ContinuousMonitor(store);
  const run = monitor.executeEvaluation('INITIAL', 'tester');
  const provenance = buildProvenance(store, run);

  const ismsPack = getFrameworkPack('isms-p');
  const isoPack = getFrameworkPack('iso27001');
  const soc2Pack = getFrameworkPack('soc2');
  assert.ok(ismsPack && isoPack && soc2Pack);

  const ismsView = evaluateFrameworkFromRun(ismsPack, run);
  assert.equal(ismsView.summary.totalControls, 101);
  assert.equal(ismsView.summary.unmappedCount, 0);

  const isoView = evaluateFrameworkFromRun(isoPack, run);
  assert.equal(isoView.summary.totalControls, 25);
  assert.equal(isoView.summary.unmappedCount, 0);
  assert.equal(isoView.domainSummaries.length, 4);

  const soc2View = evaluateFrameworkFromRun(soc2Pack, run);
  assert.equal(soc2View.summary.totalControls, 18);
  assert.equal(soc2View.summary.unmappedCount, 0);
  assert.equal(soc2View.domainSummaries.length, 4);

  for (const [id, expectedControls] of [
    ['csap', 18],
    ['efsr', 20],
    ['pci-dss', 12],
  ] as const) {
    const pack = getFrameworkPack(id);
    assert.ok(pack, `${id} 팩 로드 실패`);
    const view = evaluateFrameworkFromRun(pack, run);
    assert.equal(view.summary.totalControls, expectedControls);
    assert.equal(view.summary.unmappedCount, 0);
  }

  const isoMd = generateFrameworkMarkdownReport(isoView, provenance);
  assert.ok(isoMd.includes('ISO/IEC 27001:2022'));
  assert.ok(isoMd.includes('A.8.5'));
  assert.ok(isoMd.includes(run.id));

  fs.rmSync(dir, { recursive: true, force: true });
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { runCollectors } from '../src/collect.js';
import {
  createLogReceiverCollectors,
  EventSummaryStore,
  handleReceiverRequest,
  normalizeSecurityEvent,
} from '../src/collectors/logReceiver.js';

test('EDR/MDM/VPN/Patch/SCM 이벤트를 정규화하고 호스트명은 해시로만 보관한다', () => {
  const edrOk = normalizeSecurityEvent({
    source: 'edr',
    host: 'ceo-macbook-pro.corp',
    realtime_protection: true,
    signature_age_hours: 6,
    userEmail: 'ceo@company.com', // PII는 저장되지 않아야 함
  });
  assert.ok(edrOk);
  assert.equal(edrOk.source, 'edr');
  assert.equal(edrOk.compliant, true);
  assert.ok(!edrOk.entityHash.includes('ceo'));
  assert.equal('userEmail' in (edrOk as unknown as Record<string, unknown>), false);

  const edrStaleSig = normalizeSecurityEvent({
    source: 'edr',
    host: 'laptop-02',
    metrics: { realtimeProtection: true, signatureAgeHours: 48 },
  });
  assert.equal(edrStaleSig?.compliant, false);

  const mdmBad = normalizeSecurityEvent({
    source: 'mdm',
    device_id: 'dev-1',
    disk_encrypted: false,
    mdm_managed: true,
  });
  assert.equal(mdmBad?.compliant, false);

  const patchOk = normalizeSecurityEvent({
    source: 'patch',
    host: 'prod-web-01',
    critical_overdue_count: 0,
  });
  assert.equal(patchOk?.compliant, true);

  const scmAlias = normalizeSecurityEvent({
    source: 'github',
    repo: 'org/core-api',
    secret_scanning: true,
    branch_protection: true,
  });
  assert.equal(scmAlias?.source, 'scm');
  assert.equal(scmAlias?.compliant, true);
});

test('여러 단말의 이벤트를 보수적(Worst-Case)으로 요약하고, 미수신 소스는 UNKNOWN(Skip) 처리한다', async () => {
  let now = Date.parse('2026-12-12T12:00:00Z');
  const store = new EventSummaryStore({ windowHours: 24, now: () => now });

  store.ingest([
    { source: 'edr', host: 'host-1', realtime_protection: true, signature_age_hours: 2, timestamp: '2026-12-12T11:00:00Z' },
    { source: 'edr', host: 'host-2', realtime_protection: false, signature_age_hours: 2, timestamp: '2026-12-12T11:05:00Z' },
    { source: 'vpn', host: 'vpn-gw-1', mfa_verified: true, timestamp: '2026-12-12T11:30:00Z' },
  ]);

  const collectors = createLogReceiverCollectors(store, 'test-recv');
  const res1 = await runCollectors(collectors);

  // edr, vpn 2개만 보고되고 mdm/patch/scm은 NO_RECENT_EVENTS로 Skip
  assert.equal(res1.observations.length, 2);
  const edrObs1 = res1.observations.find((o) => o.factKey === 'tech.antimalware_auto_update');
  assert.equal(edrObs1?.value, false);
  const vpnObs1 = res1.observations.find((o) => o.factKey === 'tech.remote_access_vpn_mfa_enforced');
  assert.equal(vpnObs1?.value, true);

  const mdmHealth = res1.health.find((h) => h.collectorName === 'receiver_mdm_summary');
  assert.equal(mdmHealth?.state, 'COLLECTOR_STATE_WARNING');
  assert.equal(mdmHealth?.errorCode, 'NO_RECENT_EVENTS');

  // host-2가 정상 복구되면 전체 EDR 요약이 true로 전환
  store.ingest({
    source: 'edr',
    host: 'host-2',
    realtime_protection: true,
    signature_age_hours: 1,
    timestamp: '2026-12-12T11:50:00Z',
  });
  const res2 = await runCollectors(collectors);
  const edrObs2 = res2.observations.find((o) => o.factKey === 'tech.antimalware_auto_update');
  assert.equal(edrObs2?.value, true);

  // 25시간 경과 후 윈도우 만료 → 더 이상 오래된 PASS를 보고하지 않음
  now += 25 * 60 * 60 * 1000;
  const res3 = await runCollectors(collectors);
  assert.equal(res3.observations.length, 0);
});

test('HTTP 수신 핸들러가 Bearer 인증, JSON 검증, 요약 헬스체크를 처리한다', () => {
  const store = new EventSummaryStore({ windowHours: 24 });

  const unauth = handleReceiverRequest(
    store,
    { method: 'POST', url: '/events', rawBody: '{"source":"edr","realtime_protection":true}' },
    { authToken: 'secret-tok' },
  );
  assert.equal(unauth.status, 401);

  const badJson = handleReceiverRequest(
    store,
    { method: 'POST', url: '/events', authHeader: 'Bearer secret-tok', rawBody: '{not-json' },
    { authToken: 'secret-tok' },
  );
  assert.equal(badJson.status, 400);

  const ok = handleReceiverRequest(
    store,
    {
      method: 'POST',
      url: '/events',
      authHeader: 'Bearer secret-tok',
      rawBody: JSON.stringify([
        { source: 'edr', host: 'mac-01', realtime_protection: true, signature_age_hours: 3 },
        { source: 'unknown_tool', foo: 'bar' },
      ]),
    },
    { authToken: 'secret-tok' },
  );
  assert.equal(ok.status, 202);
  assert.equal(ok.body.accepted, 1);
  assert.equal(ok.body.ignored, 1);

  const health = handleReceiverRequest(store, { method: 'GET', url: '/health' });
  assert.equal(health.status, 200);
  const sources = health.body.sources as Record<string, { entityCount: number; allCompliant: boolean }>;
  assert.equal(sources.edr.entityCount, 1);
  assert.equal(sources.edr.allCompliant, true);
});

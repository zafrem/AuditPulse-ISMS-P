import test from 'node:test';
import assert from 'node:assert/strict';
import { createPostgresCollector, mapPgTlsVersion } from '../src/collectors/dbLive.js';
import { createEntraIdCollector, createOktaCollector } from '../src/collectors/idpLive.js';
import { runCollectors } from '../src/collect.js';

test('PostgreSQL 실수집기: TLS 설정 및 접속기록 보관일수 집계(개인정보 미조회), 미설정 시 WARNING Skip', async () => {
  assert.equal(mapPgTlsVersion('off', 'TLSv1.3'), 'NONE');
  assert.equal(mapPgTlsVersion('on', 'TLSv1.2'), 'TLS_1_2');
  assert.equal(mapPgTlsVersion('on', 'TLSv1.3'), 'TLS_1_3');

  const unconfigured = await runCollectors([createPostgresCollector({ dsn: '' })]);
  assert.equal(unconfigured.observations.length, 0);
  assert.equal(unconfigured.health[0].state, 'COLLECTOR_STATE_WARNING');
  assert.equal(unconfigured.health[0].errorCode, 'PG_NOT_CONFIGURED');

  const mockRunner = async (_dsn: string, sql: string) => {
    if (sql.includes('ssl_min_protocol_version')) return 'on|TLSv1.3';
    if (sql.includes('audit.access_logs')) return '745';
    return '';
  };
  const res = await runCollectors([
    createPostgresCollector({
      dsn: 'postgresql://readonly@db.internal:5432/app',
      auditTable: 'audit.access_logs',
      auditTimeCol: 'created_at',
      runQuery: mockRunner,
    }),
  ]);
  assert.equal(res.health[0].state, 'COLLECTOR_STATE_OK');
  assert.equal(res.observations.find((o) => o.factKey === 'tech.tls_min_version')?.value, 'TLS_1_3');
  assert.equal(res.observations.find((o) => o.factKey === 'tech.access_log_retention_days')?.value, 745);
});

test('Okta / Entra ID 실수집기: MFA·비밀번호 정책·미사용 경과일 수집 (개인정보 미수집)', async () => {
  const oktaFetch = (async (url: string) => {
    if (url.includes('type=PASSWORD')) {
      return new Response(
        JSON.stringify([
          {
            status: 'ACTIVE',
            settings: {
              password: { complexity: { minLength: 12, minLowerCase: 1, minUpperCase: 1, minNumber: 1, minSymbol: 0 } },
            },
          },
        ]),
        { status: 200 },
      );
    }
    if (url.includes('type=MFA_ENROLL')) {
      return new Response(
        JSON.stringify([
          { status: 'ACTIVE', settings: { factors: { okta_verify: { enroll: { self: 'REQUIRED' } } } } },
        ]),
        { status: 200 },
      );
    }
    if (url.includes('/users')) {
      return new Response(
        JSON.stringify([
          { status: 'ACTIVE', lastLogin: '2026-12-01T00:00:00Z' },
          { status: 'ACTIVE', lastLogin: '2026-10-12T00:00:00Z' },
        ]),
        { status: 200 },
      );
    }
    return new Response('[]', { status: 404 });
  }) as unknown as typeof fetch;

  const oktaRes = await runCollectors([
    createOktaCollector({
      domain: 'demo.okta.com',
      token: 'readonly-token',
      fetchImpl: oktaFetch,
      now: () => new Date('2026-12-12T00:00:00Z'),
    }),
  ]);
  assert.equal(oktaRes.health[0].state, 'COLLECTOR_STATE_OK');
  assert.equal(oktaRes.observations.find((o) => o.factKey === 'tech.password_min_length')?.value, 12);
  assert.equal(oktaRes.observations.find((o) => o.factKey === 'tech.password_complexity_types')?.value, 3);
  assert.equal(oktaRes.observations.find((o) => o.factKey === 'tech.admin_mfa_enabled')?.value, true);
  assert.equal(oktaRes.observations.find((o) => o.factKey === 'tech.unused_credential_max_days')?.value, 61);

  const entraFetch = (async () =>
    new Response(
      JSON.stringify({
        value: [{ state: 'enabled', grantControls: { builtInControls: ['mfa'] } }],
      }),
      { status: 200 },
    )) as unknown as typeof fetch;

  const entraRes = await runCollectors([
    createEntraIdCollector({ accessToken: 'graph-token', fetchImpl: entraFetch }),
  ]);
  assert.equal(entraRes.health[0].state, 'COLLECTOR_STATE_OK');
  assert.equal(entraRes.observations.find((o) => o.factKey === 'tech.admin_mfa_enabled')?.value, true);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CollectorSkip, runCollectors } from '../src/collect.js';
import {
  assertReadOnlyQuery,
  coerceTypedValue,
  createDataHubCollectors,
  createHttpJsonDriver,
  createSnowflakeDriver,
  createSplunkDriver,
  interpolateQuery,
  loadQueryPackFile,
  parseQueryPackYaml,
  validateQueryPack,
  type DataHubDriver,
} from '../src/collectors/datahub.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const QUERIES_DIR = path.resolve(__dirname, '..', '..', 'queries');

test('예시 YAML 쿼리 팩(Snowflake, Splunk)이 문법·변수 치환·Read-Only 검증을 모두 통과한다', () => {
  const sfPack = loadQueryPackFile(path.join(QUERIES_DIR, 'snowflake.example.yaml'));
  const sfSummary = validateQueryPack(sfPack);
  assert.equal(sfSummary.driver, 'snowflake');
  assert.ok(sfSummary.queryCount >= 8);
  assert.ok(sfSummary.factKeys.includes('tech.admin_mfa_enabled'));
  assert.ok(sfSummary.factKeys.includes('tech.tls_min_version'));

  const spPack = loadQueryPackFile(path.join(QUERIES_DIR, 'splunk.example.yaml'));
  const spSummary = validateQueryPack(spPack);
  assert.equal(spSummary.driver, 'splunk');
  assert.ok(spSummary.queryCount >= 6);
  assert.ok(spSummary.factKeys.includes('tech.endpoint_encryption_and_mdm_enforced'));
});

test('Read-Only 가드가 SQL 쓰기·DDL·다중 문장 및 Splunk 파괴적 명령을 차단한다', () => {
  assert.doesNotThrow(() =>
    assertReadOnlyQuery('snowflake', 'WITH cte AS (SELECT 1 AS val) SELECT val, updated_at FROM cte'),
  );
  assert.throws(() => assertReadOnlyQuery('snowflake', 'DELETE FROM users WHERE id = 1'));
  assert.throws(() => assertReadOnlyQuery('snowflake', 'SELECT 1; DROP TABLE users'));
  assert.throws(() => assertReadOnlyQuery('snowflake', 'UPDATE config SET val = 1'));
  assert.throws(() => assertReadOnlyQuery('snowflake', 'INSERT INTO logs VALUES (1)'));
  assert.throws(() => assertReadOnlyQuery('snowflake', 'COPY INTO @stage FROM secret_tbl'));

  assert.doesNotThrow(() =>
    assertReadOnlyQuery('splunk', 'search index=sec_idp | stats count as val | table val'),
  );
  assert.throws(() => assertReadOnlyQuery('splunk', 'search index=sec_idp | delete'));
  assert.throws(() => assertReadOnlyQuery('splunk', 'search index=sec_idp | outputlookup evil.csv'));
  assert.throws(() => assertReadOnlyQuery('splunk', 'search index=sec_idp | sendemail to=a@b.com'));
});

test('interpolateQuery가 허용된 변수만 치환하고 누락/주입 문자를 차단한다', () => {
  assert.equal(
    interpolateQuery('SELECT * FROM {{db}}.{{schema}}.T', { db: 'SEC_LAKE', schema: 'COMPLIANCE' }),
    'SELECT * FROM SEC_LAKE.COMPLIANCE.T',
  );
  assert.throws(
    () => interpolateQuery('SELECT * FROM {{missing}}.T', {}),
    (err: unknown) => err instanceof CollectorSkip && err.code === 'DATAHUB_MISSING_VAR',
  );
  assert.throws(
    () => interpolateQuery('SELECT * FROM {{db}}.T', { db: 'SEC; DROP TABLE X' }),
    (err: unknown) => err instanceof CollectorSkip && err.code === 'DATAHUB_UNSAFE_VAR',
  );
});

test('coerceTypedValue가 회사별 표현형(Y/N, valueMap, 콤마 리스트)을 정규화하고 과대 페이로드를 차단한다', () => {
  assert.equal(coerceTypedValue('Y', { valueKind: 'bool' }), true);
  assert.equal(coerceTypedValue(0, { valueKind: 'bool' }), false);
  assert.equal(coerceTypedValue('PASS', { valueKind: 'bool' }), true);
  assert.equal(
    coerceTypedValue('TLSv1.3', {
      valueKind: 'enum',
      valueMap: { TLSv1_3: 'TLS_1_3', 'TLSv1.3': 'TLS_1_3' },
    }),
    'TLS_1_3',
  );
  assert.deepEqual(
    coerceTypedValue('PWD_HASH, RRN, PWD_HASH', {
      valueKind: 'list',
      valueMap: { PWD_HASH: 'PASSWORD_HASH', RRN: 'UNIQUE_ID' },
    }),
    ['PASSWORD_HASH', 'UNIQUE_ID'],
  );
  assert.equal(coerceTypedValue('2026-12-12T05:00:00Z', { valueKind: 'date' }), '2026-12-12');
  assert.throws(
    () => coerceTypedValue('X'.repeat(600), { valueKind: 'enum' }),
    (err: unknown) => err instanceof CollectorSkip && err.code === 'DATAHUB_PAYLOAD_TOO_LARGE',
  );
});

test('다중 행 원문 덤프와 오래된 observed_at(UPSTREAM_STALE)은 안전하게 Skip 처리된다', async () => {
  const pack = parseQueryPackYaml(`
packName: guard-test
driver: snowflake
defaultMaxAgeHours: 24
queries:
  - id: q_multi
    factKey: tech.admin_mfa_enabled
    valueKind: bool
    query: SELECT val, observed_at FROM t1
  - id: q_stale
    factKey: tech.antimalware_auto_update
    valueKind: bool
    query: SELECT val, observed_at FROM t2
  - id: q_fresh
    factKey: tech.tls_min_version
    valueKind: enum
    valueMap:
      "TLSv1.3": "TLS_1_3"
    query: SELECT val, observed_at FROM t3
`);

  const fakeDriver: DataHubDriver = {
    type: 'snowflake',
    execute: async (_query, meta) => {
      if (meta.factKey === 'tech.admin_mfa_enabled') {
        return {
          queryId: 'stmt-multi',
          rows: [
            { val: true, observed_at: '2026-12-12T10:00:00Z' },
            { val: false, observed_at: '2026-12-12T10:00:00Z' },
          ],
        };
      }
      if (meta.factKey === 'tech.antimalware_auto_update') {
        return {
          queryId: 'stmt-stale',
          rows: [{ val: true, observed_at: '2026-12-01T00:00:00Z' }],
        };
      }
      return {
        queryId: 'stmt-fresh',
        rows: [{ VAL: 'TLSv1.3', OBSERVED_AT: '2026-12-12T11:30:00Z' }],
      };
    },
  };

  const collectors = createDataHubCollectors(pack, fakeDriver, {
    now: () => new Date('2026-12-12T12:00:00Z'),
  });
  const { observations, health } = await runCollectors(collectors);

  assert.equal(observations.length, 1);
  assert.equal(observations[0].factKey, 'tech.tls_min_version');
  assert.equal(observations[0].value, 'TLS_1_3');
  const snap = observations[0].rawSnapshotForHash as Record<string, unknown>;
  assert.equal(snap.queryId, 'stmt-fresh');
  assert.equal(typeof snap.querySha256, 'string');

  const multiHealth = health.find((h) => h.collectorName === 'q_multi');
  assert.equal(multiHealth?.state, 'COLLECTOR_STATE_WARNING');
  assert.equal(multiHealth?.errorCode, 'DATAHUB_MULTI_ROW_BLOCKED');

  const staleHealth = health.find((h) => h.collectorName === 'q_stale');
  assert.equal(staleHealth?.state, 'COLLECTOR_STATE_WARNING');
  assert.equal(staleHealth?.errorCode, 'UPSTREAM_STALE');
});

test('Snowflake / Splunk / HTTP JSON 드라이버가 응답을 표준 행 배열로 파싱한다', async () => {
  const sfDriver = createSnowflakeDriver({
    accountUrl: 'https://xy12345.snowflakecomputing.com',
    authToken: 'jwt-token',
    warehouse: 'SEC_WH',
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          statementHandle: 'sf-handle-001',
          resultSetMetaData: { rowType: [{ name: 'VAL' }, { name: 'OBSERVED_AT' }] },
          data: [['true', '2026-12-12T11:50:00Z']],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
  });
  const sfRes = await sfDriver.execute('SELECT true AS val, CURRENT_TIMESTAMP() AS observed_at', {
    factKey: 'tech.admin_mfa_enabled',
    vars: {},
  });
  assert.equal(sfRes.queryId, 'sf-handle-001');
  assert.deepEqual(sfRes.rows, [{ VAL: 'true', OBSERVED_AT: '2026-12-12T11:50:00Z' }]);

  const spDriver = createSplunkDriver({
    baseUrl: 'https://splunk.internal:8089',
    authToken: 'splunk-token',
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          sid: 'splunk-sid-999',
          results: [{ val: 'true', observed_at: '2026-12-12T11:55:00Z' }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
  });
  const spRes = await spDriver.execute('index=sec | stats count as val', {
    factKey: 'tech.antimalware_auto_update',
    vars: {},
  });
  assert.equal(spRes.queryId, 'splunk-sid-999');
  assert.equal(spRes.rows.length, 1);

  const httpDriver = createHttpJsonDriver({
    url: 'https://datalake-gateway.internal/query',
    token: 'gw-token',
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          queryId: 'gw-q-42',
          row: { val: 730, observed_at: '2026-12-12T11:59:00Z' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
  });
  const httpRes = await httpDriver.execute('SELECT 730 AS val', {
    factKey: 'tech.access_log_retention_days',
    vars: {},
  });
  assert.equal(httpRes.queryId, 'gw-q-42');
  assert.deepEqual(httpRes.rows, [{ val: 730, observed_at: '2026-12-12T11:59:00Z' }]);
});

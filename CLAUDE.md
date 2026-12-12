# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

AuditPulse — 멀티 프레임워크(ISMS-P · ISO 27001 · SOC 2) 상시 컴플라이언스 자동화 플랫폼. npm workspaces: `server`(Express + SQLite + gRPC), `client`(React/Vite), `agents`(gRPC 수집 에이전트). 사용자와는 한국어로 소통한다. 환경변수 전체 목록은 `README.md`와 `.env.example` 참고.

## Commands

```bash
npm run dev            # server + client 동시 실행
npm test               # server 테스트 후 agents 테스트
npm run build          # client, server, agents 순서로 빌드
npm run agents:demo            # 고정 시연 데이터로 에이전트 실행 (실수집은 `npm run agents`)
npm run agents:datahub:validate # DataHub YAML 쿼리 팩 사전 검증 (`AGENT_DATAHUB_QUERY_PACK` 필요)
npm run agents:receiver        # 초경량 Webhook 로그 수신 에이전트 (기본 127.0.0.1:5055)

npm --workspace=server run test                          # server 전체 (tests/*.test.ts)
(cd server && npx tsx --test tests/law-pipeline.test.ts)  # 단일 파일
npx tsc -p server --noEmit                               # 타입체크 (client, agents도 동일)
```

테스트는 `tsx --test`(node:test)를 쓴다. 린터는 없다.

## Architecture

- **규칙 평가는 결정론적 엔진** (`server/src/engine/`). `evaluator.ts`는 3값 논리: 조건 절이 passed/missing을 반환하고, 그룹이 비관적 `passed`와 낙관적 `possible`을 계산한다. `!passed && possible`이면 `UNKNOWN`(FAIL·N/A와 구분), UNKNOWN은 준수율 분모에 포함된다. 규칙은 `rules.ts`(`INITIAL_RULES`)와 `extendedControls.ts`(101개 공식 기준 확장 72개)에 있으며 총 105개 활성 규칙이 `frameworks/isms-p/controls.csv` 101개 기준을 100% 매핑한다. 입력 팩트 정의는 `schema.ts`.
- **멀티 프레임워크 팩** (`frameworks/*/` + `engine/frameworks.ts`): `isms-p`(기본 101개), `iso27001`, `soc2` 등 각 프레임워크가 `framework.json`, `controls.csv`, `crosswalk.json`으로 분리되어 있으며 단일 `EvaluationRun`을 모든 프레임워크 기준으로 동시 투영(`GET /api/v1/frameworks`)한다.
- **팩트 유입 경로**(웹 폼/업로드/커넥터/에이전트)는 모두 `merge.ts`의 `mergeFacts`를 거친다. 자동 수집값이 수동값보다 우선하며, 신선한 자동값을 수동으로 덮으려면 사유 코드가 필요하다(없으면 `PUT /posture`가 409). `freshness.ts`의 소스별 유효기간이 지나면 팩트는 missing으로 취급된다.
- **에이전트** (`agents/src`): `baseAgent.ts`가 gRPC 등록·보고·Heartbeat를 담당하고, 각 에이전트는 `Collector[]`를 정의한다. 수집기는 판단 불가 시 `CollectorSkip`을 던져야 한다(값을 추측해 보고하지 않음 → 서버에서 UNKNOWN). `collectors/`에는 `aws`, `host`, `dbLive`(PostgreSQL), `idpLive`(Okta·Entra ID), `factsFile`(JSON 팩트 파일), `datahub`(Snowflake·Splunk·HTTP JSON 선언형 YAML), `logReceiver`(EDR·MDM·VPN·패치·SCM 초경량 Webhook 푸시 요약)가 있다. 서버 쪽은 `agentManager.ts`가 수신·인증·`aggregator.ts`(여러 에이전트 값을 최악값 기준으로 집계)를 수행한다. 집계에서 "클수록 나쁜" 숫자 키는 `MAX_IS_WORST_KEYS`에 등록해야 한다.
- **법령 파이프라인**: `laws/*.md` 또는 Open API → `lawParser.ts`(조문 파싱, 시스템 연계 주석은 해시 제외) → `db.ts` 스냅샷 저장 → `lawDiff.ts`(조문 Diff + 영향 규칙) → `lawPipeline.ts`(`runLawSync`가 규칙 초안 생성) → 사람이 승인(HITL). 초안은 `ruleValidation.ts` 스키마 검증을 통과해야 승인되고, 활성 규칙은 승인 전에는 바뀌지 않는다. 서로 다른 `sourceMode`의 스냅샷끼리는 비교하지 않는다.
- **인증** (`auth.ts`): `AUDITPULSE_API_TOKENS`의 역할 기반(RBAC) 토큰. 모든 라우트에 `authorize(...roles)`가 있어야 하며, 토큰이 없는 개발 모드는 `dev-local` 관리자로 동작한다. 운영 환경은 토큰·gRPC TLS를 요구한다.
- **DB 마이그레이션**: 시작 시 `seedDefaultsIfEmpty`가 기존 DB에 누락된 `INITIAL_RULES`만 추가한다(기존·승인된 규칙은 덮어쓰지 않음). 규칙을 추가하면 `INITIAL_RULESET_VERSION`을 올린다.
- **심사 제출 자료**: `reports/certification.ts`가 운영현황·명세서·기준별 이행 증적을 만든다(`GET /api/v1/certification/package`). 기준 목록은 `frameworks/isms-p/controls.csv`가 있어야 101개 전체표가 되고, 없으면 검증 가능한 코드만 부분표로 낸다. 증적이 없는 기준은 "수동 증적 필요"로 두며 값을 지어내지 않는다.
- **법령 대조 분석**: `lawGapAnalysis.ts`가 최신 법령 스냅샷의 조문별로 연결 규칙의 엔진 판정·관측 팩트를 Claude에 보내 부합 여부·체크포인트를 받는다(`POST /api/v1/analysis/law-gap`, 설정은 `/settings/llm`). 최종 판정은 항상 결정론적 엔진이고 AI 결과는 참고용이며, 응답은 전송한 팩트 키 범위로 검증한다.
- **법령 점검 템플릿**: `engine/lawTemplate.ts`. 회사 무관 공통본(`templates/`, 조문 해시 기준 증분 생성, 사람 승인)과 회사별 엔진 채움(`fillTemplates`, LLM 불필요)을 분리한다. 회사 데이터는 `store`(데이터 디렉터리)에만 둔다.
- **감사 로그·출처**: `auditExport.ts`가 감사 로그를 해시 체인 JSON Lines로 내보내고(`AUDIT_LOG_EXPORT`), `engine/provenance.ts`가 리포트용 출처 요약(평가 입력·결과 해시, 규칙셋·법령·템플릿 버전)을 만든다. 새 리포트를 추가하면 `buildProvenance`를 호출해 출처를 포함한다.
- **데이터 인벤토리**: `engine/inventory.ts`가 시스템 유형별 수집기 카탈로그(`COLLECTOR_CATALOG`)와 추천 계산을 담당한다. 수집기를 추가·변경하면 카탈로그의 `facts`도 함께 갱신한다(`AUTO_COLLECTABLE_FACTS`와 일치해야 함). 인증 실패·권한 거부는 `index.ts`의 미들웨어가 감사 로그로 남긴다.
- **개선 과제 · 알림 · 증적 암호화**: `engine/actions.ts`가 미충족·만료임박 항목을 `action_items`로 자동 생성·해소하고, `engine/notifications.ts`가 Slack/Webhook 알림(중복 억제·정기 리포트)을 발송하며, `engine/crypto.ts`가 업로드 증적을 AES-256-GCM(`APENC1`)으로 암호화 저장하고 다운로드 시 SHA-256을 검증한다.
- **통제 커버리지**: `engine/controls.ts`가 `frameworks/isms-p/controls.csv`(101개 공식 기준)를 읽어 `GET /api/v1/coverage`를 계산한다.

## Project rules

- 규칙의 통제코드(`ismspControlCode`)는 `frameworks/isms-p/controls.csv` 101개 공식 기준에 맞춰 유지하며, `ruleId`는 `/^RULE-[A-Z]+-\d+[A-Z]?$/` 형식을 준수한다. 신규 수동 정형 팩트는 `defaultValue: null`(`UNKNOWN`)로 두어 거짓 충족을 방지한다.
- 개인정보 원문·비밀값·증적 파일·회사명은 수집·외부 전송하지 않는다. Claude API(`engine/llm.ts`)로는 공개 법령 조문과 규칙 정의를 보내며, 회사 설정값·판정 결과는 설정 `allowCompanyData`를 켠 경우의 법령 대조 분석(`engine/lawGapAnalysis.ts`)에서만 보낸다(기본 꺼짐). API 키는 `.env`/환경변수로만 받고 API·DB에 저장하지 않는다.
- macOS 환경: `sed -i`에는 `''` 인자가 필요하다. 최상위 await를 쓰는 임시 스크립트는 `.mts`로 만든다.

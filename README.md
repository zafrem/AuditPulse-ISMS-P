# AuditPulse-ISMS-P

ISMS-P 인증 관련 법령을 수집하고, **자유 서술을 배제한 정형 입력 스키마(웹 폼 + JSON/YAML 설정 + 클라우드 커넥터)**를 결정론적 규칙 엔진으로 상시 자동 분석하여 멀티포맷(웹 대시보드, PDF, Excel, CSV, JSON, Markdown) 리포트를 생성하는 시스템입니다.

- 요구사항 명세서: [docs/SRS.md](docs/SRS.md)

## 주요 기능 (MVP)
- **상시 자동 분석 스케줄러**: 현황 변경 시 즉시 재평가 + 설정 주기(30초/5분/1시간/24시간) 자동 평가 및 증적 만료 임박(`WARN`) 감지
- **gRPC/Protobuf 분산 에이전트 수집**: [proto/auditpulse_agent.proto](proto/auditpulse_agent.proto) 기반 중앙 Agent Manager(`50051`) + 3개 분산 에이전트(**Cloud AWS**, **Host OS**, **DB·IdP**) + 보수적 집계(Worst-Case Aggregation) 및 원인 호스트 추적
- **정형 현황 입력 (Schema-Driven)**: 기업 프로필(5만 명 이상·고유식별정보·클라우드·위탁·국외이전 여부)에 따른 적용 규칙 자동 분기(`N/A` 처리), JSON/YAML 설정 업로드, 증적 SHA-256 해시 및 유효기간 관리
- **로컬 Markdown 법령 저장소 & HITL 승인**: `laws/*.md` 기반 법령 동기화(추후 `LAW_API_OC` 등록 시 Open API 자동 전환) + 개정 감지 시뮬레이션 → 규칙 초안 → Dry-Run → 관리자 승인
- **5종 리포트 즉시 추출**: 웹 대시보드(HTML), PDF(한글 지원), Excel(`.xlsx` 다중 시트), CSV(UTF-8 BOM), JSON, Markdown

## 빠른 시작

```bash
# 1. 의존성 설치
npm install

# 2. 빌드 및 실행 (HTTP http://localhost:4000 + gRPC 0.0.0.0:50051 동시 기동)
npm run build
npm start

# 3. (별도 터미널) 3개 분산 에이전트(Cloud / Host / DB·IdP)로 Protobuf 수집 전송
npm run agents:once    # 3개 에이전트 일괄 1회 수집 후 종료
# 또는 상시 연결 모드 (Heartbeat + 원격 즉시 수집 명령 수신)
npm run agents
```

개발 모드(API `4000` + Vite `5173` 핫 리로드):
```bash
npm run dev
```

테스트 실행:
```bash
npm test
```

## 환경변수 설정 (선택)
`.env.example`을 참고하여 필요 시 환경변수를 지정할 수 있습니다.
- `PORT`: 서버 포트 (기본 `4000`)
- `AUDITPULSE_API_TOKENS`: REST API 토큰·역할 (`이름:ROLE:토큰`, 쉼표 구분). 운영(`NODE_ENV=production`)에서는 필수이며, 대시보드는 최초 접속 시 토큰을 입력받습니다.
- `AGENT_ENROLLMENT_TOKEN`: 에이전트 등록 토큰 (운영에서 기본값 금지)
- `GRPC_TLS_CERT` / `GRPC_TLS_KEY` / `GRPC_TLS_CA`: gRPC TLS·mTLS (운영 필수), 에이전트는 `AGENT_TLS_*`
- `CONTINUOUS_INTERVAL_SECONDS`: 상시 자동 분석 주기(초, 기본 `300`)
- `LAW_API_OC`: 국가법령정보센터 Open API 인증키 (미설정 시 내장 기준 + 개정 시뮬레이션 모드)
- `OPENAI_API_KEY`: 법령 Diff 요약 보조용 LLM 키 (공개 법령 텍스트만 전송, 사내 현황·증적 미전송)

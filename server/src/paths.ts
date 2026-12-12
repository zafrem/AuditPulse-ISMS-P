import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// server/src (dev) or server/dist (prod) -> two levels up is repo root
export const REPO_ROOT = path.resolve(__dirname, '..', '..');
export const DEFAULT_DATA_DIR = path.join(REPO_ROOT, 'data');
export const SAMPLES_DIR = path.join(REPO_ROOT, 'samples');
export const LAWS_DIR = path.join(REPO_ROOT, 'laws');
export const FRAMEWORKS_DIR = path.join(REPO_ROOT, 'frameworks');
export const PROTO_PATH = path.join(REPO_ROOT, 'proto', 'auditpulse_agent.proto');
export const CLIENT_DIST_DIR = path.join(REPO_ROOT, 'client', 'dist');
/** 회사와 무관한 법령 점검 템플릿 저장소. 배포물에 포함해 여러 회사가 공유한다(AUDITPULSE_TEMPLATES_DIR 로 변경). */
export const TEMPLATES_DIR = process.env.AUDITPULSE_TEMPLATES_DIR || path.join(REPO_ROOT, 'templates');

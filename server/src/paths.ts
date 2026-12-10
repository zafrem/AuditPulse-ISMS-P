import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// server/src (dev) or server/dist (prod) -> two levels up is repo root
export const REPO_ROOT = path.resolve(__dirname, '..', '..');
export const DEFAULT_DATA_DIR = path.join(REPO_ROOT, 'data');
export const SAMPLES_DIR = path.join(REPO_ROOT, 'samples');
export const LAWS_DIR = path.join(REPO_ROOT, 'laws');
export const PROTO_PATH = path.join(REPO_ROOT, 'proto', 'auditpulse_agent.proto');
export const CLIENT_DIST_DIR = path.join(REPO_ROOT, 'client', 'dist');

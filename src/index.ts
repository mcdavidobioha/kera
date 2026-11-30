export { loadConfig, type KeraConfig, type RedactionPolicy } from './config/config.js';
export {
  type BodyPreview,
  type InspectionTruncation,
  type RequestInspection,
} from './core/compression/compress-request.js';
export { openDatabase } from './core/db/database.js';
export { type RequestRecord, type RequestSummary } from './core/db/request-record.js';
export { RequestRepository, type ListRequestOptions } from './core/db/request-repository.js';
export { startProxyServer } from './core/proxy/proxy-server.js';
export { type ReplayOptions, type ReplayResult } from './core/replay/replay-service.js';
export { type PayloadDiffResult } from './core/services/diff-payloads.js';
export {
  KeraService,
  type InspectRequestResult,
  type RequestListItem,
} from './core/services/kera-service.js';

export const KERA_VERSION = '0.1.0';

export function getFoundationStatus(): { name: string; version: string; phase: number } {
  return {
    name: 'Kera',
    version: KERA_VERSION,
    phase: 1,
  };
}

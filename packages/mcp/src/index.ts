import packageMetadata from '../package.json' with { type: 'json' };

export {
  loadConfig,
  openDatabase,
  RequestRepository,
  startProxyServer,
  KeraService,
  type BodyPreview,
  type InspectionTruncation,
  type RequestInspection,
  type KeraConfig,
  type RedactionPolicy,
  type RequestRecord,
  type RequestSummary,
  type ListRequestOptions,
  type ReplayOptions,
  type ReplayResult,
  type PayloadDiffResult,
  type ClearTrafficResult,
  type InspectRequestResult,
  type RequestListItem,
} from '@kera-internal/core';

export { runMcp } from './server.js';

export const KERA_VERSION = packageMetadata.version;

export function getFoundationStatus(): { name: string; version: string; phase: number } {
  return {
    name: 'Kera',
    version: KERA_VERSION,
    phase: 1,
  };
}

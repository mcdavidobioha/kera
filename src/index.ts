export { loadConfig, type KeraConfig } from './config/config.js';
export { openDatabase } from './core/db/database.js';
export { type RequestRecord, type RequestSummary } from './core/db/request-record.js';
export { RequestRepository, type ListRequestOptions } from './core/db/request-repository.js';
export { startProxyServer } from './core/proxy/proxy-server.js';

export const KERA_VERSION = '0.1.0';

export function getFoundationStatus(): { name: string; version: string; phase: number } {
  return {
    name: 'Kera',
    version: KERA_VERSION,
    phase: 1,
  };
}

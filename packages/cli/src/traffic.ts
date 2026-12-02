import {
  KeraService,
  loadConfig,
  loadStorageConfig,
  openDatabase,
  RequestRepository,
  type CloudflaredTunnel,
  type KeraConfig,
} from '@kera-internal/core';
import { CliError } from './input.js';

function configurationError(error: unknown): CliError {
  return new CliError(
    error instanceof Error && !('code' in error)
      ? error.message
      : 'Check the permissions and location of the Kera data directory.',
  );
}

export async function startupConfig(overrides: unknown) {
  try {
    return await loadConfig(overrides);
  } catch (error) {
    throw configurationError(error);
  }
}

export function openTraffic(config?: KeraConfig, tunnel?: Pick<CloudflaredTunnel, 'getStatus'>) {
  const settings = config ?? storageConfig();
  const database = openDatabase(settings.dataDir);
  try {
    const repository = new RequestRepository(database, settings.maxStoredRequests);
    const service = new KeraService(repository, settings, tunnel);
    return {
      dataDir: settings.dataDir,
      maxStoredRequests: settings.maxStoredRequests,
      repository,
      service,
      close() {
        database.close();
      },
    };
  } catch (error) {
    database.close();
    throw error;
  }
}

function storageConfig() {
  try {
    return loadStorageConfig();
  } catch (error) {
    throw configurationError(error);
  }
}

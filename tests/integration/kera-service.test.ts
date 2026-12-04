import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  KeraService,
  loadConfig,
  openDatabase,
  RequestRepository,
} from '../../packages/mcp/src/index.js';
import { clearTrafficTool } from '../../packages/mcp/src/tools/clear-traffic.js';
import { inspectRequestTool } from '../../packages/mcp/src/tools/inspect-request.js';
import { requestRecord } from '../fixtures/request-record.js';

let dataDir: string;
let database: ReturnType<typeof openDatabase>;
let repository: RequestRepository;
let service: KeraService;

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'kera-service-'));
  database = openDatabase(dataDir);
  repository = new RequestRepository(database, 2000);
  service = new KeraService(repository);
});

afterEach(() => {
  vi.restoreAllMocks();
  database.close();
  rmSync(dataDir, { recursive: true, force: true });
});

describe('KeraService', () => {
  it('reports an idle tunnel as disabled and a starting one as starting', async () => {
    let state: 'idle' | 'starting' = 'idle';
    const config = await loadConfig({ dataDir, targetUrl: 'http://127.0.0.1:3000' }, {});
    const withTunnel = new KeraService(repository, config, { getStatus: () => ({ state }) });
    expect(withTunnel.getTunnelStatus()).toEqual({ state: 'disabled' });
    state = 'starting';
    expect(withTunnel.getTunnelStatus()).toEqual({ state: 'starting' });
  });

  it('diffs stored request bodies and identifies a missing side', () => {
    for (const [id, value] of [
      ['left', 'before'],
      ['right', 'after'],
    ] as const) {
      const body = Buffer.from(JSON.stringify({ value, token: value }));
      repository.insert(requestRecord({ id, requestBody: body, requestBodySize: body.length }));
    }
    expect(service.diffPayloads('left', 'right')).toMatchObject({
      ok: true,
      changed: [
        { path: '/token', before: '[REDACTED]', after: '[REDACTED]' },
        { path: '/value', before: 'before', after: 'after' },
      ],
    });
    expect(service.diffPayloads('left', 'missing')).toMatchObject({
      ok: false,
      error: { code: 'REQUEST_NOT_FOUND', side: 'b' },
    });
  });
  it('lists compact summaries using composable filters without selecting bodies or headers', () => {
    const body = Buffer.alloc(2 * 1024 * 1024, 0xff);
    repository.insert(
      requestRecord({
        id: 'match',
        path: '/hooks/%stripe',
        provider: 'stripe',
        eventType: 'invoice.failed',
        responseStatus: 500,
        replayedFromId: 'older-capture',
        errorMessage: 'Upstream response was interrupted.',
        requestBody: body,
        requestBodySize: body.length,
        responseBody: body,
        responseBodySize: body.length,
      }),
    );
    repository.insert(
      requestRecord({
        id: 'similar',
        path: '/hooks/stripe',
        provider: 'stripe',
        responseStatus: 500,
      }),
    );
    repository.insert(
      requestRecord({
        id: 'different-provider',
        path: '/hooks/%stripe',
        provider: 'github',
        responseStatus: 500,
      }),
    );
    repository.insert(
      requestRecord({ id: 'different-status', path: '/hooks/%stripe', provider: 'stripe' }),
    );
    repository.insert(requestRecord({ id: 'failure', responseStatus: null }));

    const prepare = vi.spyOn(database, 'prepare');
    expect(
      service.listRequests({ limit: 2, provider: 'stripe', status: 500, pathContains: '%stripe' }),
    ).toEqual([
      {
        id: 'match',
        timestamp: 1_700_000_000_000,
        method: 'POST',
        path: '/hooks/%stripe',
        provider: 'stripe',
        eventType: 'invoice.failed',
        responseStatus: 500,
        durationMs: 12,
        replayedFromId: 'older-capture',
        hasError: true,
        flagged: false,
      },
    ]);
    expect(service.listRequests({ limit: 1 })[0]?.id).toBe('failure');
    expect(service.listRequests({ status: null })).toMatchObject([
      { id: 'failure', hasError: false },
    ]);
    expect(prepare).toHaveBeenCalledTimes(3);
    for (const [sql] of prepare.mock.calls) {
      expect(sql).not.toMatch(
        /\b(?:request_body|response_body|request_headers_json|response_headers_json)\b|SELECT\s+\*/i,
      );
    }
    expect(() => service.listRequests({ limit: 0 })).toThrow();
    expect(() => service.listRequests({ limit: 1.5 })).toThrow();
    expect(() => service.listRequests({ limit: 1001 })).toThrow('at most 1000');
  });

  it('limits the default list to 100 rows and accepts an explicit limit up to 1000', () => {
    database.transaction(() => {
      for (let index = 0; index < 105; index++) {
        repository.insert(requestRecord({ id: `capture-${String(index)}` }));
      }
    })();
    expect(service.listRequests()).toHaveLength(100);
    expect(service.listRequests({ limit: 1000 })).toHaveLength(105);
  });

  it('inspects redacted previews and bounded raw output without updating any column or stored BLOB', async () => {
    const body = Buffer.from(' {\n "token": "test-body-token", "visible": "kept" }\n');
    const html = Buffer.from('<title>Example</title><h1>Server error</h1>');
    const record = requestRecord({
      rawQuery: 'keep=1&%61pi_key=test-query-key',
      requestHeaders: {
        'content-type': 'application/json',
        'accept-language': 'en',
        'x-api-key': 'test-header-key',
      },
      requestBody: body,
      requestBodySize: body.length,
      responseStatus: 500,
      responseHeaders: { 'content-type': 'text/html', 'set-cookie': ['one=1', 'two=2'] },
      responseBody: html,
      responseBodySize: html.length,
    });
    repository.insert(record);
    const select = database.prepare<[string]>('SELECT * FROM requests WHERE id = ?');
    const before = select.get(record.id);
    const totalChanges = database.prepare('SELECT total_changes()').pluck();
    const beforeChanges = totalChanges.get();

    expect(service.inspectRequest(record.id)).toMatchObject({
      ok: true,
      request: {
        mode: 'compressed',
        redacted: true,
        rawQuery: 'keep=1&%61pi_key=%5BREDACTED%5D',
        requestHeaders: { 'content-type': 'application/json', 'x-api-key': '[REDACTED]' },
        requestBody: { format: 'json', value: { token: '[REDACTED]', visible: 'kept' } },
        responseStatus: 500,
        responseBody: { format: 'html-summary', title: 'Example', text: 'Server error' },
      },
    });
    const raw = service.inspectRequest(record.id, { raw: true });
    expect(raw).toMatchObject({
      ok: true,
      request: {
        mode: 'raw',
        redacted: true,
        rawQuery: 'keep=1&%61pi_key=%5BREDACTED%5D',
        requestHeaders: { 'accept-language': 'en', 'x-api-key': '[REDACTED]' },
        requestBody: { format: 'text', value: '{"token":"[REDACTED]","visible":"kept"}' },
        responseHeaders: { 'set-cookie': ['[REDACTED]', '[REDACTED]'] },
        responseBody: { format: 'text', value: html.toString() },
      },
    });
    expect(JSON.stringify(raw)).not.toContain('test-body-token');
    expect(JSON.stringify(raw)).not.toContain('test-query-key');
    expect(JSON.stringify(raw)).not.toContain('test-header-key');

    const config = await loadConfig(
      { dataDir, targetUrl: 'http://127.0.0.1:3000', redactionPolicy: 'allow-unredacted-raw' },
      {},
    );
    const localService = new KeraService(repository, config);
    expect(localService.inspectRequest(record.id)).toEqual(service.inspectRequest(record.id));
    expect(localService.inspectRequest(record.id, { raw: true })).toMatchObject({
      ok: true,
      request: {
        redacted: false,
        rawQuery: record.rawQuery,
        requestHeaders: record.requestHeaders,
        requestBody: { format: 'text', value: body.toString() },
        responseHeaders: record.responseHeaders,
      },
    });
    const override = { raw: true, redactionPolicy: 'allow-unredacted-raw' };
    expect(() => service.inspectRequest(record.id, override)).toThrow('redactionPolicy');
    expect(select.get(record.id)).toEqual(before);
    expect(totalChanges.get()).toBe(beforeChanges);
    expect(repository.getById(record.id)).toEqual({ ...record, flagged: false });
  });

  it('returns a structured not-found result and rejects invalid inspection input', () => {
    expect(service.inspectRequest('missing')).toEqual({
      ok: false,
      error: { code: 'REQUEST_NOT_FOUND', message: 'No captured request found for that ID.' },
    });
    expect(() => service.inspectRequest('')).toThrow();
  });

  it('returns safe service and MCP errors for failed inspection and deletion', async () => {
    const failure = new Error(`Cannot access ${join(dataDir, 'traffic.db')}\n    at fixture`);
    const read = vi.spyOn(repository, 'getById').mockImplementation(() => {
      throw failure;
    });
    const remove = vi.spyOn(repository, 'deleteAll').mockImplementation(() => {
      throw failure;
    });
    const stderr = vi.spyOn(console, 'error').mockImplementation(() => {});
    const inspectionFailure = {
      ok: false,
      error: {
        code: 'OPERATION_FAILED',
        message: 'Could not inspect the capture. Check the local SQLite database.',
      },
    };
    const clearFailure = {
      ok: false,
      error: {
        code: 'OPERATION_FAILED',
        message: 'Could not clear captured traffic. Check the local SQLite database.',
      },
    };
    expect(service.inspectRequest('failed')).toEqual(inspectionFailure);
    expect(service.clearTraffic()).toEqual(clearFailure);
    expect(await inspectRequestTool(service).call({ id: 'failed' })).toEqual({
      isError: true,
      content: [{ type: 'text', text: JSON.stringify(inspectionFailure) }],
      structuredContent: inspectionFailure,
    });
    const clearToolFailure = {
      ...clearFailure,
      scope: { type: 'all' },
      confirmationRequired: false,
    };
    expect(await clearTrafficTool(service).call({ confirm: true })).toEqual({
      isError: true,
      content: [{ type: 'text', text: JSON.stringify(clearToolFailure) }],
      structuredContent: clearToolFailure,
    });
    expect(read).toHaveBeenCalledTimes(2);
    expect(remove).toHaveBeenCalledTimes(2);
    expect(stderr.mock.calls).toEqual([
      ['Kera could not inspect the capture.'],
      ['Kera could not clear captured traffic.'],
      ['Kera could not inspect the capture.'],
      ['Kera could not clear captured traffic.'],
    ]);
  });

  it('clears the requested age window or all remaining rows and returns exact counts', () => {
    const now = 1_700_000_000_000;
    vi.spyOn(Date, 'now').mockReturnValue(now);
    repository.insert(requestRecord({ id: 'old', timestamp: now - 60_001 }));
    repository.insert(requestRecord({ id: 'boundary', timestamp: now - 60_000 }));
    repository.insert(requestRecord({ id: 'new', timestamp: now }));
    expect(() => service.clearTraffic({ olderThanMinutes: -1 })).toThrow();
    expect(() => service.clearTraffic({ olderThanMinutes: 1.5 })).toThrow();
    expect(service.listRequests()).toHaveLength(3);
    expect(service.clearTraffic({ olderThanMinutes: 1 })).toEqual({ deletedCount: 1 });
    expect(service.listRequests().map(({ id }) => id)).toEqual(['new', 'boundary']);
    expect(service.clearTraffic({ olderThanMinutes: 1 })).toEqual({ deletedCount: 0 });
    expect(service.clearTraffic()).toEqual({ deletedCount: 2 });
    expect(service.clearTraffic()).toEqual({ deletedCount: 0 });
  });

  it('deletes one capture by id and reports a missing one', () => {
    repository.insert(requestRecord({ id: 'keep' }));
    repository.insert(requestRecord({ id: 'drop' }));
    expect(service.deleteRequest('drop')).toEqual({ ok: true });
    expect(service.deleteRequest('drop')).toMatchObject({
      ok: false,
      error: { code: 'REQUEST_NOT_FOUND' },
    });
    expect(service.listRequests().map(({ id }) => id)).toEqual(['keep']);
    expect(() => service.deleteRequest('')).toThrow();
  });

  it('flags a capture and reports it in lists and inspections', () => {
    repository.insert(requestRecord({ id: 'first', timestamp: 1 }));
    repository.insert(requestRecord({ id: 'second', timestamp: 2 }));
    expect(service.setRequestFlag('first', true)).toEqual({ ok: true, flagged: true });
    expect(service.listRequests().map(({ id, flagged }) => [id, flagged])).toEqual([
      ['second', false],
      ['first', true],
    ]);
    expect(service.listRequests({ flaggedFirst: true })[0]?.id).toBe('first');
    for (const raw of [false, true]) {
      const result = service.inspectRequest('first', { raw });
      expect(result.ok && result.request.flagged).toBe(true);
    }
    expect(service.setRequestFlag('first', false)).toEqual({ ok: true, flagged: false });
    expect(service.listRequests().some(({ flagged }) => flagged)).toBe(false);
  });

  it('counts flagged captures', () => {
    expect(service.countFlaggedRequests()).toBe(0);
    for (const id of ['a', 'b', 'c']) repository.insert(requestRecord({ id }));
    service.setRequestFlag('a', true);
    service.setRequestFlag('b', true);
    expect(service.countFlaggedRequests()).toBe(2);
    service.setRequestFlag('a', false);
    expect(service.countFlaggedRequests()).toBe(1);
    service.clearTraffic();
    expect(service.countFlaggedRequests()).toBe(0);
  });

  it('reports an unknown capture when flagging and rejects invalid input', () => {
    expect(service.setRequestFlag('missing', true)).toEqual({
      ok: false,
      error: { code: 'REQUEST_NOT_FOUND', message: 'No captured request found for that ID.' },
    });
    expect(() => service.setRequestFlag('', true)).toThrow();
    expect(() => service.setRequestFlag('a', 'yes' as unknown as boolean)).toThrow();
  });

  it('returns a safe error when flagging fails', () => {
    repository.insert(requestRecord({ id: 'first' }));
    vi.spyOn(repository, 'setFlagged').mockImplementation(() => {
      throw new Error(`Cannot access ${join(dataDir, 'traffic.db')}`);
    });
    const stderr = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(service.setRequestFlag('first', true)).toEqual({
      ok: false,
      error: {
        code: 'OPERATION_FAILED',
        message: 'Could not update the capture flag. Check the local SQLite database.',
      },
    });
    expect(stderr.mock.calls).toEqual([['Kera could not update the capture flag.']]);
  });

  it('removes flags together with cleared captures', () => {
    repository.insert(requestRecord({ id: 'first' }));
    service.setRequestFlag('first', true);
    service.clearTraffic();
    repository.insert(requestRecord({ id: 'second' }));
    expect(service.listRequests().some(({ flagged }) => flagged)).toBe(false);
  });
});

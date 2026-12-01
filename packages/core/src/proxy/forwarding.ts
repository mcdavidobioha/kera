import {
  request as httpRequest,
  type ClientRequest,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { KeraConfig } from '../config/config.js';
import { Capture, captureHeaders } from '../capture/capture-service.js';
import { EARLY_UPSTREAM_RESPONSE } from '../capture/request-body.js';
import type { CapturedResponse } from '../capture/types.js';
import type { RequestRepository } from '../db/request-repository.js';
import { forwardHeaders, HOP_HEADER, unsupportedTransferCoding } from './http-headers.js';

export function forward(
  incoming: IncomingMessage,
  outgoing: ServerResponse,
  target: URL,
  config: Pick<KeraConfig, 'maxBodyBytes'>,
  repository: Pick<RequestRepository, 'insert'>,
  timeoutMs: number,
): Promise<void> {
  const method = incoming.method ?? 'GET';
  const requestTarget = incoming.url ?? '/';
  const requestHeaders = captureHeaders(incoming.rawHeaders);
  if (
    !requestTarget.startsWith('/') ||
    requestTarget.includes('#') ||
    unsupportedTransferCoding(requestHeaders)
  ) {
    outgoing
      .writeHead(400, { connection: 'close' })
      .end('Unsupported request target or transfer coding');
    return Promise.resolve();
  }

  const queryStart = requestTarget.indexOf('?');
  const path = queryStart < 0 ? requestTarget : requestTarget.slice(0, queryStart);
  const rawQuery = queryStart < 0 ? '' : requestTarget.slice(queryStart + 1);
  const capture = new Capture({ method, path, rawQuery, requestHeaders }, config.maxBodyBytes);
  const headers = forwardHeaders(requestHeaders, ['host', 'content-length', 'expect']);
  headers.push('host', target.host, HOP_HEADER, '1');
  const uploading =
    requestHeaders['transfer-encoding'] !== undefined ||
    Number(requestHeaders['content-length']) > 0;
  if (uploading) headers.push('transfer-encoding', 'chunked');

  return new Promise<void>((resolve) => {
    let upstream: ClientRequest | undefined;
    let response: IncomingMessage | undefined;
    let responseMeta: CapturedResponse | null = null;
    let errorMessage: string | null = null;

    function stopUpload(): void {
      if (upstream) incoming.unpipe(upstream);
      if (upstream && !upstream.writableFinished) upstream.destroy();
    }

    function fail(status: 502 | 504, message: string): void {
      if (errorMessage || outgoing.writableFinished) return;
      errorMessage = message;
      clearTimeout(deadline);
      if (response) response.unpipe(outgoing).destroy();
      stopUpload();
      upstream?.destroy();
      if (outgoing.headersSent) outgoing.destroy();
      else if (!outgoing.destroyed) {
        outgoing.writeHead(status, { connection: 'close' }).end(message);
      }
    }

    function finish(): void {
      outgoing.off('finish', finish).off('close', finish);
      clearTimeout(deadline);
      incoming.off('data', capture.requestBody.append);
      stopUpload();
      if (response && !response.complete) response.destroy();
      if (!outgoing.writableFinished) {
        upstream?.destroy();
        errorMessage ??= 'Client connection closed before forwarding completed.';
      } else if (uploading && !incoming.readableEnded) {
        errorMessage ??= EARLY_UPSTREAM_RESPONSE;
        incoming.socket.destroySoon();
      }
      capture.persist(repository, responseMeta, errorMessage, {
        requestComplete: !uploading || incoming.readableEnded,
      });
      resolve();
    }

    const deadline = setTimeout(() => {
      fail(504, 'Upstream request timed out.');
    }, timeoutMs);
    outgoing.once('finish', finish).once('close', finish);
    outgoing.on('error', () => outgoing.destroy());
    incoming.on('error', () => outgoing.destroy());

    const send = target.protocol === 'https:' ? httpsRequest : httpRequest;
    try {
      upstream = send(target, { method, path: requestTarget, headers }, (message) => {
        response = message;
        const headers = captureHeaders(message.rawHeaders);
        const status = message.statusCode;
        message.on('error', () => {
          fail(502, 'Upstream response was interrupted.');
        });
        if (status === undefined) {
          fail(502, 'Upstream returned an invalid response.');
          return;
        }
        responseMeta = { status, headers };
        if (unsupportedTransferCoding(headers)) {
          fail(502, 'Upstream used an unsupported transfer coding.');
          return;
        }
        try {
          outgoing.sendDate = false;
          outgoing.writeHead(status, message.statusMessage ?? '', forwardHeaders(headers));
          outgoing.flushHeaders();
        } catch {
          fail(502, 'Upstream returned invalid response headers.');
          return;
        }
        message.once('end', () => {
          clearTimeout(deadline);
        });
        message.on('data', capture.responseBody.append).pipe(outgoing);
      });
      // As on the listener, enforce Node's byte limit without dropping repeated fields.
      upstream.maxHeadersCount = 0;
      upstream.on('error', (error: NodeJS.ErrnoException) => {
        if (error.code === 'ETIMEDOUT') fail(504, 'Upstream request timed out.');
        else if (error.code === 'ECONNREFUSED') fail(502, 'Upstream connection refused.');
        else fail(502, 'Upstream connection failed.');
      });
      upstream.on('upgrade', (_message, socket) => {
        socket.destroy();
        fail(502, 'Upstream protocol upgrades are not supported.');
      });
      if (uploading) {
        incoming.on('data', capture.requestBody.append).pipe(upstream);
        upstream.flushHeaders();
      } else {
        upstream.end();
      }
    } catch {
      fail(502, 'Could not start the upstream request.');
    }
  });
}

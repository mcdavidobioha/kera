import type { RequestRecord } from '../db/request-record.js';

export const INTERRUPTED_UPLOAD = 'The request upload did not finish.';
export const EARLY_UPSTREAM_RESPONSE = 'Upstream responded before the request body finished.';

export function isIncompleteRequestBody(
  record: Pick<
    RequestRecord,
    'requestBody' | 'requestBodySize' | 'requestBodyTruncated' | 'errorMessage' | 'requestHeaders'
  >,
): boolean {
  const { requestBody, requestBodySize, requestBodyTruncated, errorMessage, requestHeaders } =
    record;
  if (requestBodyTruncated || (requestBody?.byteLength ?? 0) !== requestBodySize) return true;
  if (!errorMessage) return false;
  if (errorMessage === EARLY_UPSTREAM_RESPONSE || errorMessage.endsWith(INTERRUPTED_UPLOAD)) {
    return true;
  }
  // Older captures did not always distinguish an interrupted fixed-length upload from an upstream error.
  const length = requestHeaders['content-length'];
  return typeof length === 'string' && /^\d+$/.test(length) && Number(length) > requestBodySize;
}

import { validateHeaderValue } from 'node:http';
import { z } from 'zod';

const headerName = z.string().regex(/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/);
const headerValue = z.string().refine((value) => {
  try {
    validateHeaderValue('header', value);
    return true;
  } catch {
    return false;
  }
});
const headerEntries = z.array(z.tuple([headerName, z.union([headerValue, z.array(headerValue)])]));
export const headerMapSchema = z.unknown().transform((input, context) => {
  if (typeof input === 'object' && input !== null && !Array.isArray(input)) {
    const prototype: unknown = Object.getPrototypeOf(input);
    if (prototype === Object.prototype || prototype === null) {
      const entries = headerEntries.safeParse(Object.entries(input));
      if (entries.success) {
        const headers = new Map<string, string | string[]>();
        for (const [name, value] of entries.data) {
          const key = name.toLowerCase();
          const previous = headers.get(key);
          headers.set(key, previous === undefined ? value : [previous, value].flat());
        }
        return Object.fromEntries(headers);
      }
    }
  }
  context.addIssue({ code: 'custom', message: 'Invalid HTTP header map.' });
  return z.NEVER;
});

export const headerJsonSchema = z
  .string()
  .transform((json, context): unknown => {
    try {
      const decoded: unknown = JSON.parse(json);
      return decoded;
    } catch {
      context.addIssue({ code: 'custom', message: 'Invalid persisted header JSON.' });
      return z.NEVER;
    }
  })
  .pipe(headerMapSchema);

const nonnegativeInteger = z.number().int().nonnegative();
export const requestIdSchema = z.string().min(1);
export const statusSchema = z.number().int().min(100).max(999);
const nullableText = z.string().nullable();
export const bodySchema = z
  .custom<Uint8Array>((value) => value instanceof Uint8Array && ArrayBuffer.isView(value))
  .nullable();
const summarySchema = z.object({
  id: requestIdSchema,
  timestamp: nonnegativeInteger,
  method: headerName,
  path: z.string().min(1),
  rawQuery: z.string(),
  provider: nullableText,
  eventType: nullableText,
  requestBodySize: nonnegativeInteger,
  requestBodyTruncated: z.boolean(),
  responseStatus: statusSchema.nullable(),
  responseBodySize: nonnegativeInteger,
  responseBodyTruncated: z.boolean(),
  durationMs: nonnegativeInteger.nullable(),
  errorMessage: nullableText,
  replayedFromId: requestIdSchema.nullable(),
});

export const requestRecordSchema = summarySchema
  .extend({
    requestHeaders: headerMapSchema,
    requestBody: bodySchema,
    responseHeaders: headerMapSchema.nullable(),
    responseBody: bodySchema,
  })
  .superRefine(validateBodyMetadata);

const storedBoolean = z.union([z.literal(0), z.literal(1)]).transform((value) => value === 1);
export const storedSummarySchema = summarySchema.extend({
  requestBodyTruncated: storedBoolean,
  responseBodyTruncated: storedBoolean,
  flagged: storedBoolean,
});

export const storedRequestSchema = storedSummarySchema
  .extend({
    requestHeaders: headerJsonSchema,
    requestBody: bodySchema,
    responseHeaders: headerJsonSchema.nullable(),
    responseBody: bodySchema,
  })
  .superRefine(validateBodyMetadata);

export type RequestSummary = z.output<typeof summarySchema>;
export type RequestRecord = z.output<typeof requestRecordSchema>;
export type StoredRequest = z.output<typeof storedRequestSchema>;
export type StoredSummary = z.output<typeof storedSummarySchema>;

function validateBodyMetadata(
  record: RequestSummary & { requestBody: Uint8Array | null; responseBody: Uint8Array | null },
  context: z.RefinementCtx,
): void {
  for (const side of ['request', 'response'] as const) {
    const body = record[`${side}Body`];
    if (body === null) continue;
    const size = record[`${side}BodySize`];
    const truncated = record[`${side}BodyTruncated`];
    if (body.byteLength > size || truncated !== body.byteLength < size) {
      context.addIssue({
        code: 'custom',
        path: [`${side}Body`],
        message: 'Stored bytes must match the original body size and truncation flag.',
      });
    }
  }
}

export type HeaderMap = Record<string, string | string[]>;

export interface CapturedRequest {
  method: string;
  path: string;
  rawQuery: string;
  requestHeaders: HeaderMap;
}

export interface CapturedResponse {
  status: number;
  headers: HeaderMap;
}

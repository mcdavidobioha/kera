export const createRequests = `
  CREATE TABLE requests (
    id TEXT NOT NULL PRIMARY KEY,
    timestamp INTEGER NOT NULL,
    method TEXT NOT NULL,
    path TEXT NOT NULL,
    raw_query TEXT NOT NULL,
    provider TEXT,
    event_type TEXT,
    request_headers_json TEXT NOT NULL,
    request_body BLOB,
    request_body_size INTEGER NOT NULL CHECK (request_body_size >= 0),
    request_body_truncated INTEGER NOT NULL CHECK (request_body_truncated IN (0, 1)),
    response_status INTEGER,
    response_headers_json TEXT,
    response_body BLOB,
    response_body_size INTEGER NOT NULL CHECK (response_body_size >= 0),
    response_body_truncated INTEGER NOT NULL CHECK (response_body_truncated IN (0, 1)),
    duration_ms INTEGER,
    error_message TEXT,
    replayed_from_id TEXT
  ) STRICT;

  CREATE INDEX requests_timestamp_idx ON requests (timestamp);
  CREATE INDEX requests_response_status_idx ON requests (response_status);
  CREATE INDEX requests_provider_idx ON requests (provider);
  CREATE INDEX requests_path_idx ON requests (path);
`;

export const addFlagged = `
  ALTER TABLE requests ADD COLUMN flagged INTEGER NOT NULL DEFAULT 0 CHECK (flagged IN (0, 1));
  CREATE INDEX requests_flagged_idx ON requests (flagged) WHERE flagged = 1;
`;

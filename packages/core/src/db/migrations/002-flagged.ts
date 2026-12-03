export const addFlagged = `
  ALTER TABLE requests ADD COLUMN flagged INTEGER NOT NULL DEFAULT 0 CHECK (flagged IN (0, 1));
`;

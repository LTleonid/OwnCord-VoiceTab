-- Server-wide voice soundboard clips managed by MANAGE_SERVER holders.
-- name is case-insensitive unique (COLLATE NOCASE). volume is 10..100 percent
-- and duration_ms is 0..15000 (15 seconds max). filename holds the storage id.
CREATE TABLE soundboard_sounds (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    name        TEXT    NOT NULL UNIQUE COLLATE NOCASE,
    emoji       TEXT,
    volume      INTEGER NOT NULL DEFAULT 100 CHECK (volume BETWEEN 10 AND 100),
    duration_ms INTEGER NOT NULL DEFAULT 0 CHECK (duration_ms BETWEEN 0 AND 15000),
    filename    TEXT    NOT NULL,
    mime_type   TEXT    NOT NULL,
    uploaded_by INTEGER NOT NULL REFERENCES users(id),
    created_at  TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX idx_soundboard_sounds_filename ON soundboard_sounds(filename);

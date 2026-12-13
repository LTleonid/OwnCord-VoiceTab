-- name: ListSoundboardSounds :many
SELECT id, name, emoji, volume, duration_ms, filename, mime_type, uploaded_by, created_at
FROM soundboard_sounds ORDER BY name COLLATE NOCASE ASC, id ASC;

-- name: GetSoundboardSoundByID :one
SELECT id, name, emoji, volume, duration_ms, filename, mime_type, uploaded_by, created_at
FROM soundboard_sounds WHERE id = ?;

-- name: GetSoundboardSoundByName :one
SELECT id, name, emoji, volume, duration_ms, filename, mime_type, uploaded_by, created_at
FROM soundboard_sounds WHERE name = ?;

-- name: CreateSoundboardSound :one
INSERT INTO soundboard_sounds (name, emoji, volume, duration_ms, filename, mime_type, uploaded_by)
VALUES (?, ?, ?, ?, ?, ?, ?)
RETURNING id, name, emoji, volume, duration_ms, filename, mime_type, uploaded_by, created_at;

-- name: UpdateSoundboardSound :one
UPDATE soundboard_sounds SET name = ?, emoji = ?, volume = ? WHERE id = ?
RETURNING id, name, emoji, volume, duration_ms, filename, mime_type, uploaded_by, created_at;

-- name: DeleteSoundboardSound :execresult
DELETE FROM soundboard_sounds WHERE id = ?;

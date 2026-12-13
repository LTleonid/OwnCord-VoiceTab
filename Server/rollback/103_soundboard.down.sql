-- Rollback of migration 103: drop the server soundboard clips table.
--
-- Cost: every uploaded soundboard clip is lost, and stored audio files remain
-- on disk until the storage leftover sweep removes them.
DROP INDEX IF EXISTS idx_soundboard_sounds_filename;
DROP TABLE IF EXISTS soundboard_sounds;

DELETE FROM schema_versions WHERE version = '103_soundboard.sql';

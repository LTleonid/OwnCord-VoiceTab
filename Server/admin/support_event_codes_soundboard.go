package admin

// The soundboard log messages. They live beside support_event_codes.go because
// that table is at the file-size ceiling; init folds them in.
func init() {
	supportEventCodes["failed to clean up orphaned soundboard file"] = "failed_to_clean_up_orphaned_soundboard"
	supportEventCodes["failed to load soundboard for broadcast"] = "failed_to_load_soundboard_for_broadcast"
	supportEventCodes["failed to remove soundboard file"] = "failed_to_remove_soundboard_file"
}

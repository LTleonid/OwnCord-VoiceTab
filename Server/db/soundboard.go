package db

import (
	"context"
	"database/sql"
	"errors"
	"fmt"

	"github.com/J3vb/OwnCord/Server/db/dbgen"
)

// SoundboardSound is one server-wide voice soundboard clip. StoredAs is the
// storage-layer id of the audio bytes (column `filename`); it never reaches a
// client.
type SoundboardSound struct {
	ID         int64
	Name       string
	Emoji      *string
	Volume     int64
	DurationMs int64
	StoredAs   string
	MimeType   string
	UploadedBy int64
	CreatedAt  string
}

func soundboardSoundFromGen(r dbgen.SoundboardSound) *SoundboardSound {
	return &SoundboardSound{
		ID:         r.ID,
		Name:       r.Name,
		Emoji:      r.Emoji,
		Volume:     r.Volume,
		DurationMs: r.DurationMs,
		StoredAs:   r.Filename,
		MimeType:   r.MimeType,
		UploadedBy: r.UploadedBy,
		CreatedAt:  r.CreatedAt,
	}
}

// SoundboardAudioURL is the server-relative path a soundboard clip is served from.
func SoundboardAudioURL(id int64) string {
	return fmt.Sprintf("/api/v1/soundboard/%d/audio", id)
}

// GetSoundboardSound returns the clip with the given id, or (nil, nil).
func (d *DB) GetSoundboardSound(ctx context.Context, id int64) (*SoundboardSound, error) {
	r, err := d.qc.GetSoundboardSoundByID(ctx, id)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("GetSoundboardSound: %w", err)
	}
	return soundboardSoundFromGen(r), nil
}

// GetSoundboardSoundByName returns the clip with the given name (ignoring case), or (nil, nil).
func (d *DB) GetSoundboardSoundByName(ctx context.Context, name string) (*SoundboardSound, error) {
	r, err := d.q.GetSoundboardSoundByName(ctx, name)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("GetSoundboardSoundByName: %w", err)
	}
	return soundboardSoundFromGen(r), nil
}

// ListSoundboardSounds returns every clip ordered by name, ignoring case.
func (d *DB) ListSoundboardSounds(ctx context.Context) ([]*SoundboardSound, error) {
	rows, err := d.q.ListSoundboardSounds(ctx)
	if err != nil {
		return nil, fmt.Errorf("ListSoundboardSounds: %w", err)
	}
	out := make([]*SoundboardSound, 0, len(rows))
	for i := range rows {
		out = append(out, soundboardSoundFromGen(rows[i]))
	}
	return out, nil
}

// CreateSoundboardSound inserts a clip; a name clash returns a unique-constraint error.
func (d *DB) CreateSoundboardSound(ctx context.Context, name string, emoji *string, volume, durationMs int64, storedAs, mimeType string, uploadedBy int64) (*SoundboardSound, error) {
	r, err := d.q.CreateSoundboardSound(ctx, dbgen.CreateSoundboardSoundParams{
		Name:       name,
		Emoji:      emoji,
		Volume:     volume,
		DurationMs: durationMs,
		Filename:   storedAs,
		MimeType:   mimeType,
		UploadedBy: uploadedBy,
	})
	if err != nil {
		return nil, fmt.Errorf("CreateSoundboardSound: %w", err)
	}
	return soundboardSoundFromGen(r), nil
}

// UpdateSoundboardSound edits a clip's name, emoji, and default volume; returns (nil, nil) when absent.
func (d *DB) UpdateSoundboardSound(ctx context.Context, id int64, name string, emoji *string, volume int64) (*SoundboardSound, error) {
	r, err := d.q.UpdateSoundboardSound(ctx, dbgen.UpdateSoundboardSoundParams{
		Name:   name,
		Emoji:  emoji,
		Volume: volume,
		ID:     id,
	})
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("UpdateSoundboardSound: %w", err)
	}
	return soundboardSoundFromGen(r), nil
}

// DeleteSoundboardSound removes a clip and reports whether a row was deleted.
func (d *DB) DeleteSoundboardSound(ctx context.Context, id int64) (bool, error) {
	res, err := d.q.DeleteSoundboardSound(ctx, id)
	if err != nil {
		return false, fmt.Errorf("DeleteSoundboardSound: %w", err)
	}
	n, err := res.RowsAffected()
	if err != nil {
		return false, fmt.Errorf("DeleteSoundboardSound rows affected: %w", err)
	}
	return n > 0, nil
}

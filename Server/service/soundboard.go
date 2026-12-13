package service

import (
	"context"
	"fmt"
	"log/slog"
	"regexp"
	"strings"
	"unicode/utf8"

	"github.com/J3vb/OwnCord/Server/db"
)

// SoundboardStore is the slice of the database the soundboard service uses
// beyond Store; declared here so Store, whose size is pinned, does not grow.
type SoundboardStore interface {
	db.Auditor
	ListSoundboardSounds(ctx context.Context) ([]*db.SoundboardSound, error)
	GetSoundboardSound(ctx context.Context, id int64) (*db.SoundboardSound, error)
	GetSoundboardSoundByName(ctx context.Context, name string) (*db.SoundboardSound, error)
	CreateSoundboardSound(ctx context.Context, name string, emoji *string, volume, durationMs int64, storedAs, mimeType string, uploadedBy int64) (*db.SoundboardSound, error)
	UpdateSoundboardSound(ctx context.Context, id int64, name string, emoji *string, volume int64) (*db.SoundboardSound, error)
	DeleteSoundboardSound(ctx context.Context, id int64) (bool, error)
}

var _ SoundboardStore = (*db.DB)(nil)

// SoundboardSound is a server-wide soundboard clip row.
type SoundboardSound = db.SoundboardSound

// SoundboardService owns the server-wide voice soundboard set: who may change
// it (MANAGE_SERVER via EmojiService's gate), clip metadata validation,
// case-insensitive name uniqueness, and audit entries. Reading is ungated.
type SoundboardService struct {
	st   SoundboardStore
	gate func(ctx context.Context, actorID int64) error
}

// NewSoundboardService creates a SoundboardService whose manage gate is emoji's.
func NewSoundboardService(st SoundboardStore, emoji *EmojiService) *SoundboardService {
	return &SoundboardService{st: st, gate: emoji.RequireManage}
}

const (
	// MinSoundboardNameLen is the minimum rune length of a soundboard clip name.
	MinSoundboardNameLen = 2
	// MaxSoundboardNameLen is the maximum rune length of a soundboard clip name.
	MaxSoundboardNameLen = 32
	// MinSoundboardVolume is the minimum default playback volume percentage.
	MinSoundboardVolume = 10
	// MaxSoundboardVolume is the maximum default playback volume percentage.
	MaxSoundboardVolume = 100
	// DefaultSoundboardVolume is the playback volume percentage used when omitted.
	DefaultSoundboardVolume = 100
	// MaxSoundboardDurationMS caps a soundboard clip at 15 seconds.
	MaxSoundboardDurationMS = 15000
)

// SoundboardAudioURL is the server-relative path a soundboard clip's audio is served from.
func SoundboardAudioURL(id int64) string { return db.SoundboardAudioURL(id) }

// soundboardNameRe matches 2-32 Unicode letters/digits (Latin, Cyrillic, etc.),
// spaces, underscores, or hyphens.
var soundboardNameRe = regexp.MustCompile(`^[\p{L}\p{N} _-]{2,32}$`)

// ValidateSoundboardName trims a clip name and validates its length and allowed runes.
func ValidateSoundboardName(raw string) (string, error) {
	name := strings.TrimSpace(raw)
	n := utf8.RuneCountInString(name)
	if n < MinSoundboardNameLen || n > MaxSoundboardNameLen || !soundboardNameRe.MatchString(name) {
		return "", fmt.Errorf(
			"%w: soundboard name must be %d-%d characters of letters, digits, space, underscore or hyphen",
			ErrBadRequest, MinSoundboardNameLen, MaxSoundboardNameLen)
	}
	return name, nil
}

// ValidateSoundboardVolume checks that volume is within 10..100.
func ValidateSoundboardVolume(v int64) (int64, error) {
	if v < MinSoundboardVolume || v > MaxSoundboardVolume {
		return 0, fmt.Errorf("%w: soundboard volume must be between %d and %d", ErrBadRequest, MinSoundboardVolume, MaxSoundboardVolume)
	}
	return v, nil
}

// ValidateSoundboardDurationMs checks that durationMs is within 0..MaxSoundboardDurationMS.
func ValidateSoundboardDurationMs(d int64) (int64, error) {
	if d < 0 {
		return 0, fmt.Errorf("%w: soundboard duration must be non-negative", ErrBadRequest)
	}
	if d > MaxSoundboardDurationMS {
		return 0, fmt.Errorf("%w: soundboard clip must be at most 15 seconds", ErrBadRequest)
	}
	return d, nil
}

// RequireManage reports whether actorID may add, edit or remove soundboard clips.
// Handlers call it BEFORE reading an upload body.
func (s *SoundboardService) RequireManage(ctx context.Context, actorID int64) error {
	return s.gate(ctx, actorID)
}

// List returns every soundboard clip, ordered by name ignoring case.
func (s *SoundboardService) List(ctx context.Context) ([]*db.SoundboardSound, error) {
	list, err := s.st.ListSoundboardSounds(ctx)
	if err != nil {
		return nil, fmt.Errorf("%w: failed to list soundboard clips: %w", ErrInternal, err)
	}
	return list, nil
}

// Get returns one soundboard clip by id, or ErrNotFound.
func (s *SoundboardService) Get(ctx context.Context, id int64) (*db.SoundboardSound, error) {
	clip, err := s.st.GetSoundboardSound(ctx, id)
	if err != nil {
		return nil, fmt.Errorf("%w: failed to load soundboard clip: %w", ErrInternal, err)
	}
	if clip == nil {
		return nil, fmt.Errorf("%w: soundboard clip not found", ErrNotFound)
	}
	return clip, nil
}

// Create records an already-stored audio file as a soundboard clip. Callers delete
// the orphaned file when this returns an error.
func (s *SoundboardService) Create(ctx context.Context, actorID int64, rawName, rawEmoji string, volume, durationMs int64, storedAs, mimeType string) (*db.SoundboardSound, error) {
	if err := s.gate(ctx, actorID); err != nil {
		return nil, err
	}
	name, err := ValidateSoundboardName(rawName)
	if err != nil {
		return nil, err
	}
	emoji, err := ValidateStickerEmoji(rawEmoji)
	if err != nil {
		return nil, err
	}
	if _, err := ValidateSoundboardVolume(volume); err != nil {
		return nil, err
	}
	if _, err := ValidateSoundboardDurationMs(durationMs); err != nil {
		return nil, err
	}
	if err := s.checkSoundboardNameAvailable(ctx, name, 0); err != nil {
		return nil, err
	}
	created, err := s.st.CreateSoundboardSound(ctx, name, emoji, volume, durationMs, storedAs, mimeType, actorID)
	if err != nil {
		if db.IsUniqueConstraintError(err) {
			return nil, errSoundboardNameTaken(name)
		}
		return nil, fmt.Errorf("%w: failed to create soundboard clip: %w", ErrInternal, err)
	}
	db.WriteAudit(context.WithoutCancel(ctx), s.st, actorID, "soundboard_create", "soundboard", created.ID,
		fmt.Sprintf("uploaded soundboard clip %q (%s)", name, mimeType))
	slog.Info("soundboard clip created", "actor_id", actorID, "soundboard_id", created.ID)
	return created, nil
}

// Update edits a soundboard clip's name, related emoji, and default volume.
func (s *SoundboardService) Update(ctx context.Context, actorID, id int64, rawName, rawEmoji string, volume int64) (*db.SoundboardSound, error) {
	if err := s.gate(ctx, actorID); err != nil {
		return nil, err
	}
	name, err := ValidateSoundboardName(rawName)
	if err != nil {
		return nil, err
	}
	emoji, err := ValidateStickerEmoji(rawEmoji)
	if err != nil {
		return nil, err
	}
	if _, err := ValidateSoundboardVolume(volume); err != nil {
		return nil, err
	}
	if _, err := s.Get(ctx, id); err != nil {
		return nil, err
	}
	if err := s.checkSoundboardNameAvailable(ctx, name, id); err != nil {
		return nil, err
	}
	updated, err := s.st.UpdateSoundboardSound(ctx, id, name, emoji, volume)
	if err != nil {
		if db.IsUniqueConstraintError(err) {
			return nil, errSoundboardNameTaken(name)
		}
		return nil, fmt.Errorf("%w: failed to update soundboard clip: %w", ErrInternal, err)
	}
	if updated == nil {
		return nil, fmt.Errorf("%w: soundboard clip not found", ErrNotFound)
	}
	db.WriteAudit(context.WithoutCancel(ctx), s.st, actorID, "soundboard_update", "soundboard", id,
		fmt.Sprintf("updated soundboard clip %q", name))
	slog.Info("soundboard clip updated", "actor_id", actorID, "soundboard_id", id)
	return updated, nil
}

// Delete removes a soundboard clip and returns the removed row so the caller can
// unlink the stored file.
func (s *SoundboardService) Delete(ctx context.Context, actorID, id int64) (*db.SoundboardSound, error) {
	if err := s.gate(ctx, actorID); err != nil {
		return nil, err
	}
	existing, err := s.Get(ctx, id)
	if err != nil {
		return nil, err
	}
	deleted, err := s.st.DeleteSoundboardSound(ctx, id)
	if err != nil {
		return nil, fmt.Errorf("%w: failed to delete soundboard clip: %w", ErrInternal, err)
	}
	if !deleted {
		return nil, fmt.Errorf("%w: soundboard clip not found", ErrNotFound)
	}
	db.WriteAudit(context.WithoutCancel(ctx), s.st, actorID, "soundboard_delete", "soundboard", id,
		fmt.Sprintf("deleted soundboard clip %q", existing.Name))
	slog.Info("soundboard clip deleted", "actor_id", actorID, "soundboard_id", id)
	return existing, nil
}

// checkSoundboardNameAvailable enforces Unicode case-insensitive uniqueness: SQLite's
// NOCASE handles ASCII, while strings.EqualFold over ListSoundboardSounds catches
// Cyrillic and other Unicode case variants.
func (s *SoundboardService) checkSoundboardNameAvailable(ctx context.Context, name string, excludeID int64) error {
	existing, err := s.st.GetSoundboardSoundByName(ctx, name)
	if err != nil {
		return fmt.Errorf("%w: failed to check soundboard name: %w", ErrInternal, err)
	}
	if existing != nil && existing.ID != excludeID {
		return errSoundboardNameTaken(name)
	}
	list, err := s.st.ListSoundboardSounds(ctx)
	if err != nil {
		return fmt.Errorf("%w: failed to check soundboard name: %w", ErrInternal, err)
	}
	for _, item := range list {
		if item != nil && item.ID != excludeID && strings.EqualFold(item.Name, name) {
			return errSoundboardNameTaken(name)
		}
	}
	return nil
}

func errSoundboardNameTaken(name string) error {
	return fmt.Errorf("%w: a soundboard clip named %q already exists", ErrConflict, name)
}

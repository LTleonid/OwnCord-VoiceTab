package service

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"testing"

	"github.com/J3vb/OwnCord/Server/db"
)

func newSoundboardService(t *testing.T) (*SoundboardService, *db.DB) {
	t.Helper()
	emoji, database := newEmojiService(t)
	return NewSoundboardService(database, emoji), database
}

func TestValidateSoundboardName(t *testing.T) {
	t.Parallel()
	ok := map[string]string{
		"Airhorn":               "Airhorn",
		"  Party Horn  ":        "Party Horn",
		"a_b-c 9":               "a_b-c 9",
		"ab":                    "ab",
		"Звук":                  "Звук",
		"  Горн 123_тест-да  ":  "Горн 123_тест-да",
		strings.Repeat("x", 32): strings.Repeat("x", 32),
		strings.Repeat("я", 32): strings.Repeat("я", 32),
	}
	for in, want := range ok {
		got, err := ValidateSoundboardName(in)
		if err != nil || got != want {
			t.Errorf("ValidateSoundboardName(%q) = %q, %v; want %q", in, got, err, want)
		}
	}
	bad := []string{
		"", " ", "a", "я",
		strings.Repeat("x", 33),
		strings.Repeat("я", 33),
		"dot.name", "tab\tname", "new\nline", "<b>hi</b>", "semi;colon", ":wave:", "hi!",
	}
	for _, in := range bad {
		if got, err := ValidateSoundboardName(in); !errors.Is(err, ErrBadRequest) {
			t.Errorf("ValidateSoundboardName(%q) = %q, %v; want ErrBadRequest", in, got, err)
		}
	}
}

func TestValidateSoundboardVolumeAndDuration(t *testing.T) {
	t.Parallel()
	for _, v := range []int64{10, 50, 100} {
		got, err := ValidateSoundboardVolume(v)
		if err != nil || got != v {
			t.Errorf("ValidateSoundboardVolume(%d) = %d, %v; want %d", v, got, err, v)
		}
	}
	for _, v := range []int64{-1, 0, 9, 101} {
		if _, err := ValidateSoundboardVolume(v); !errors.Is(err, ErrBadRequest) {
			t.Errorf("ValidateSoundboardVolume(%d) = %v, want ErrBadRequest", v, err)
		}
	}
	for _, d := range []int64{0, 1, 15000} {
		got, err := ValidateSoundboardDurationMs(d)
		if err != nil || got != d {
			t.Errorf("ValidateSoundboardDurationMs(%d) = %d, %v; want %d", d, got, err, d)
		}
	}
	if _, err := ValidateSoundboardDurationMs(-1); !errors.Is(err, ErrBadRequest) {
		t.Errorf("negative duration: want ErrBadRequest, got %v", err)
	}
	if _, err := ValidateSoundboardDurationMs(15001); !errors.Is(err, ErrBadRequest) || !strings.Contains(err.Error(), "soundboard clip must be at most 15 seconds") {
		t.Errorf("over-15s duration: got %v, want ErrBadRequest with 15s message", err)
	}
}

func TestSoundboardService_PermissionGate(t *testing.T) {
	t.Parallel()
	svc, _ := newSoundboardService(t)
	ctx := context.Background()
	for _, actor := range []int64{3, 4} {
		if _, err := svc.Create(ctx, actor, "Horn", "", 100, 500, "file-a", "audio/mpeg"); !errors.Is(err, ErrForbidden) {
			t.Errorf("actor %d Create = %v, want ErrForbidden", actor, err)
		}
	}
	created, err := svc.Create(ctx, 2, "Horn", "📯", 80, 1200, "file-a", "audio/mpeg")
	mustDo(t, "admin Create", err)
	if _, err := svc.Update(ctx, 4, created.ID, "Hello", "", 90); !errors.Is(err, ErrForbidden) {
		t.Errorf("member Update = %v, want ErrForbidden", err)
	}
	if _, err := svc.Delete(ctx, 4, created.ID); !errors.Is(err, ErrForbidden) {
		t.Errorf("member Delete = %v, want ErrForbidden", err)
	}
	if got, _ := svc.List(ctx); len(got) != 1 {
		t.Errorf("List after refused writes = %d clips, want 1", len(got))
	}
}

func TestSoundboardService_UnicodeCaseInsensitiveUnique(t *testing.T) {
	t.Parallel()
	svc, _ := newSoundboardService(t)
	ctx := context.Background()
	mustDo(t, "Create Latin", func() error {
		_, err := svc.Create(ctx, 1, "Airhorn", "", 100, 500, "f1", "audio/mpeg")
		return err
	}())
	for _, name := range []string{"Airhorn", "airhorn", "AIRHORN", "  aIrHoRn "} {
		if _, err := svc.Create(ctx, 1, name, "", 100, 500, "f2", "audio/mpeg"); !errors.Is(err, ErrConflict) {
			t.Errorf("Create(%q) = %v, want ErrConflict", name, err)
		}
	}

	mustDo(t, "Create Cyrillic", func() error {
		_, err := svc.Create(ctx, 1, "Сигнал", "", 100, 500, "f3", "audio/ogg")
		return err
	}())
	for _, name := range []string{"сигнал", "СИГНАЛ", "СиГнАл"} {
		if _, err := svc.Create(ctx, 1, name, "", 100, 500, "f4", "audio/ogg"); !errors.Is(err, ErrConflict) {
			t.Errorf("Create(%q) = %v, want ErrConflict for Cyrillic folding", name, err)
		}
	}

	other, err := svc.Create(ctx, 1, "Other", "", 100, 500, "f5", "audio/wav")
	mustDo(t, "Create Other", err)
	if _, err := svc.Update(ctx, 1, other.ID, "СИГНАЛ", "", 50); !errors.Is(err, ErrConflict) {
		t.Errorf("rename onto Cyrillic clash = %v, want ErrConflict", err)
	}
	// Self-rename to a different case is allowed.
	if got, err := svc.Update(ctx, 1, other.ID, "OTHER", "🎉", 55); err != nil || got.Name != "OTHER" || got.Volume != 55 || got.Emoji == nil || *got.Emoji != "🎉" {
		t.Errorf("self rename = %+v, %v", got, err)
	}
}

func TestSoundboardService_NoCountCap(t *testing.T) {
	t.Parallel()
	svc, _ := newSoundboardService(t)
	ctx := context.Background()
	for i := range 75 {
		if _, err := svc.Create(ctx, 1, fmt.Sprintf("Clip %03d", i), "", 100, 200, fmt.Sprintf("f-%d", i), "audio/mpeg"); err != nil {
			t.Fatalf("Create %d failed unexpectedly: %v", i, err)
		}
	}
	list, err := svc.List(ctx)
	mustDo(t, "List", err)
	if len(list) != 75 {
		t.Fatalf("List len = %d, want 75 (no count cap)", len(list))
	}
}

func TestSoundboardService_DeleteAndAudit(t *testing.T) {
	t.Parallel()
	svc, database := newSoundboardService(t)
	ctx := context.Background()
	created, err := svc.Create(ctx, 1, "Bell", "", 100, 500, "stored-1", "audio/wav")
	mustDo(t, "Create", err)
	if _, err := svc.Update(ctx, 1, created.ID, "Big Bell", ":wave:", 75); err != nil {
		t.Fatalf("Update: %v", err)
	}
	removed, err := svc.Delete(ctx, 1, created.ID)
	if err != nil || removed.StoredAs != "stored-1" {
		t.Fatalf("Delete = %+v, %v", removed, err)
	}
	if _, err := svc.Delete(ctx, 1, created.ID); !errors.Is(err, ErrNotFound) {
		t.Errorf("second Delete = %v, want ErrNotFound", err)
	}
	if _, err := svc.Update(ctx, 1, 999, "Nope", "", 100); !errors.Is(err, ErrNotFound) {
		t.Errorf("Update unknown = %v, want ErrNotFound", err)
	}
	if _, err := svc.Get(ctx, 999); !errors.Is(err, ErrNotFound) {
		t.Errorf("Get unknown = %v, want ErrNotFound", err)
	}

	entries := mustGetAuditLog(t, database, 50, 0)
	seen := map[string]bool{}
	for _, e := range entries {
		if e.TargetType == "soundboard" {
			seen[e.Action] = true
		}
	}
	for _, action := range []string{"soundboard_create", "soundboard_update", "soundboard_delete"} {
		if !seen[action] {
			t.Errorf("no %s audit entry (saw %v)", action, seen)
		}
	}
}

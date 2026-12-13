package db_test

import (
	"context"
	"testing"

	"github.com/J3vb/OwnCord/Server/db"
)

func TestSoundboardCRUDRoundTrip(t *testing.T) {
	t.Parallel()
	database := openMigratedMemory(t)
	ctx := context.Background()
	uid := seedUser(t, database, "sound-uploader")

	horn := "📣"
	created, err := database.CreateSoundboardSound(ctx, "Airhorn", &horn, 80, 1200, "uuid-horn", "audio/mpeg", uid)
	if err != nil || created.ID == 0 || created.Name != "Airhorn" || created.Volume != 80 || created.DurationMs != 1200 || created.StoredAs != "uuid-horn" || created.Emoji == nil || *created.Emoji != "📣" {
		t.Fatalf("CreateSoundboardSound = %+v, %v", created, err)
	}
	byName, err := database.GetSoundboardSoundByName(ctx, "aIrHoRn")
	if err != nil || byName == nil || byName.ID != created.ID {
		t.Fatalf("GetSoundboardSoundByName is not case-insensitive: %+v, %v", byName, err)
	}
	if _, err := database.CreateSoundboardSound(ctx, "AIRHORN", nil, 100, 500, "uuid-2", "audio/ogg", uid); !db.IsUniqueConstraintError(err) {
		t.Fatalf("a case-variant name = %v, want unique constraint error", err)
	}
	if _, err := database.CreateSoundboardSound(ctx, "Alpha", nil, 100, 0, "uuid-3", "audio/wav", uid); err != nil {
		t.Fatal(err)
	}
	list, err := database.ListSoundboardSounds(ctx)
	if err != nil || len(list) != 2 || list[0].Name != "Airhorn" || list[1].Name != "Alpha" {
		t.Fatalf("ListSoundboardSounds = %+v, %v; want name order", list, err)
	}

	updated, err := database.UpdateSoundboardSound(ctx, created.ID, "LoudHorn", nil, 55)
	if err != nil || updated == nil || updated.Name != "LoudHorn" || updated.Emoji != nil || updated.Volume != 55 || updated.StoredAs != "uuid-horn" {
		t.Fatalf("UpdateSoundboardSound = %+v, %v", updated, err)
	}
	if missing, err := database.UpdateSoundboardSound(ctx, 999, "Nope", nil, 50); err != nil || missing != nil {
		t.Errorf("UpdateSoundboardSound(missing) = %+v, %v; want nil, nil", missing, err)
	}
	if ok, err := database.DeleteSoundboardSound(ctx, created.ID); err != nil || !ok {
		t.Fatalf("DeleteSoundboardSound = %v, %v", ok, err)
	}
	if ok, err := database.DeleteSoundboardSound(ctx, created.ID); err != nil || ok {
		t.Errorf("second DeleteSoundboardSound = %v, %v; want false", ok, err)
	}
	if got, err := database.GetSoundboardSound(ctx, created.ID); err != nil || got != nil {
		t.Errorf("GetSoundboardSound after delete = %+v, %v", got, err)
	}
}

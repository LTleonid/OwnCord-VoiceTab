package admin_test

import (
	"regexp"
	"strings"
	"testing"
)

func TestAdminPanelSoundboardSectionIsWired(t *testing.T) {
	source := adminPanelSource(t)

	navRe := regexp.MustCompile(`\{id:'soundboard',[^}]*allowed:\(\)=>can\(PERM\.MANAGE_SERVER\)\}`)
	if !navRe.MatchString(source) {
		t.Error("no NAV entry for 'soundboard' gated on PERM.MANAGE_SERVER")
	}
	if !strings.Contains(source, "soundboard:renderSoundboard") {
		t.Error("renderContent dispatch map has no soundboard:renderSoundboard entry")
	}
	if !strings.Contains(source, `<script src="/admin/js/soundboard.js"></script>`) {
		t.Error("index.html does not include /admin/js/soundboard.js")
	}
	for _, audit := range []string{
		"soundboard_create:'added a soundboard clip'",
		"soundboard_update:'updated a soundboard clip'",
		"soundboard_delete:'removed a soundboard clip'",
	} {
		if !strings.Contains(source, audit) {
			t.Errorf("missing audit action label %q", audit)
		}
	}
	for _, fn := range []string{
		"async function renderSoundboard(",
		"async function uploadSoundboard(",
		"function openEditSoundboard(",
		"async function saveSoundboard(",
		"function confirmDeleteSoundboard(",
		"async function deleteSoundboard(",
		"async function previewSoundboard(",
		"async function soundboardApi(",
	} {
		if !strings.Contains(source, fn) {
			t.Errorf("missing %q", fn)
		}
	}
}

func TestAdminPanelSoundboardUsesTheMemberAPI(t *testing.T) {
	source := adminPanelSource(t)
	if !strings.Contains(source, "fetch('/api/v1/soundboard'+path,init)") {
		t.Error("soundboardApi no longer targets /api/v1/soundboard")
	}
	if !strings.Contains(source, `data-action="previewSoundboard"`) {
		t.Error("soundboard rows no longer render the authenticated preview button")
	}
	if !strings.Contains(source, "'Authorization':'Bearer '+state.token") {
		t.Error("soundboard API / preview requests no longer send Bearer authorization")
	}
}

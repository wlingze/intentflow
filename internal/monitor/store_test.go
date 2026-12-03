package monitor

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func newStore(t *testing.T) (*Store, string) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "monitor.json")
	store, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	return store, path
}

var identity = Identity{Repo: "intentflow", Branch: "feat/monitor", Path: "/work/feat-monitor"}

func TestPinPersistsAcrossReopen(t *testing.T) {
	store, path := newStore(t)
	project, err := store.Pin("abc123", true, identity)
	if err != nil {
		t.Fatal(err)
	}
	if !project.Pinned || project.PinnedAt.IsZero() {
		t.Fatalf("pin = %+v, want pinned with timestamp", project)
	}
	if project.Repo != identity.Repo || project.Branch != identity.Branch {
		t.Fatalf("identity = %+v", project)
	}

	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if mode := info.Mode().Perm(); mode != 0o600 {
		t.Fatalf("state mode = %o, want 600", mode)
	}

	reopened, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	loaded, ok := reopened.Project("abc123")
	if !ok || !loaded.Pinned {
		t.Fatalf("reloaded = %+v ok=%v", loaded, ok)
	}

	unpinned, err := reopened.Pin("abc123", false, identity)
	if err != nil {
		t.Fatal(err)
	}
	if unpinned.Pinned || !unpinned.PinnedAt.IsZero() {
		t.Fatalf("unpin = %+v", unpinned)
	}
}

func TestFollowIsUniqueAndRemovable(t *testing.T) {
	store, _ := newStore(t)
	if _, err := store.Follow("abc123", "bot-a", true, identity); err != nil {
		t.Fatal(err)
	}
	project, err := store.Follow("abc123", "bot-a", true, identity)
	if err != nil {
		t.Fatal(err)
	}
	if len(project.Followers) != 1 {
		t.Fatalf("followers = %v, want one", project.Followers)
	}
	project, err = store.Follow("abc123", "bot-b", true, identity)
	if err != nil {
		t.Fatal(err)
	}
	if len(project.Followers) != 2 {
		t.Fatalf("followers = %v, want two", project.Followers)
	}
	project, err = store.Follow("abc123", "bot-a", false, identity)
	if err != nil {
		t.Fatal(err)
	}
	if len(project.Followers) != 1 || project.Followers[0] != "bot-b" {
		t.Fatalf("followers = %v, want bot-b only", project.Followers)
	}
}

func TestFollowRejectsInvalidAuthor(t *testing.T) {
	store, _ := newStore(t)
	for _, name := range []string{"", "   ", strings.Repeat("x", MaxAuthorLength+1), "a\nb"} {
		if _, err := store.Follow("abc123", name, true, identity); !errors.Is(err, ErrInvalidAuthor) {
			t.Fatalf("Follow(%q) err = %v, want ErrInvalidAuthor", name, err)
		}
	}
}

func TestAddNoteValidatesAndPersists(t *testing.T) {
	store, path := newStore(t)
	if _, _, err := store.AddNote("abc123", "bot", "  ", identity); !errors.Is(err, ErrEmptyNote) {
		t.Fatalf("empty note err = %v", err)
	}
	long := strings.Repeat("长", MaxNoteBody+1)
	if _, _, err := store.AddNote("abc123", "bot", long, identity); !errors.Is(err, ErrNoteTooLong) {
		t.Fatalf("long note err = %v", err)
	}
	note, project, err := store.AddNote("abc123", "bot", "  先看权限位。\n再跑冒烟。  ", identity)
	if err != nil {
		t.Fatal(err)
	}
	if note.ID == "" || note.Author != "bot" || note.Body != "先看权限位。\n再跑冒烟。" {
		t.Fatalf("note = %+v", note)
	}
	if len(project.Notes) != 1 {
		t.Fatalf("project = %+v", project)
	}

	reopened, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	notes := reopened.Notes("abc123")
	if len(notes) != 1 || notes[0].Body != note.Body {
		t.Fatalf("reloaded notes = %+v", notes)
	}

	if _, err := reopened.DeleteNote("abc123", note.ID); err != nil {
		t.Fatal(err)
	}
	if notes := reopened.Notes("abc123"); len(notes) != 0 {
		t.Fatalf("notes after delete = %+v", notes)
	}
	if _, err := reopened.DeleteNote("abc123", "missing"); !errors.Is(err, ErrNoteNotFound) {
		t.Fatalf("delete missing err = %v", err)
	}
}

func TestNoteLimit(t *testing.T) {
	store, _ := newStore(t)
	for i := 0; i < MaxNotesPerProject; i++ {
		if _, _, err := store.AddNote("abc123", "bot", "note", identity); err != nil {
			t.Fatalf("note %d: %v", i, err)
		}
	}
	if _, _, err := store.AddNote("abc123", "bot", "one too many", identity); !errors.Is(err, ErrNoteLimit) {
		t.Fatalf("err = %v, want ErrNoteLimit", err)
	}
}

func TestSnapshotIsACopy(t *testing.T) {
	store, _ := newStore(t)
	if _, _, err := store.AddNote("abc123", "bot", "keep", identity); err != nil {
		t.Fatal(err)
	}
	snapshot := store.Snapshot()
	project := snapshot.Projects["abc123"]
	project.Notes[0].Body = "mutated"
	snapshot.Projects["abc123"] = project
	got, _ := store.Project("abc123")
	if got.Notes[0].Body != "keep" {
		t.Fatalf("store mutated through snapshot: %+v", got)
	}
}

func TestCorruptOrNewerStateIsAnError(t *testing.T) {
	dir := t.TempDir()
	corrupt := filepath.Join(dir, "corrupt.json")
	if err := os.WriteFile(corrupt, []byte("{"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := Open(corrupt); err == nil || !strings.Contains(err.Error(), "解析监控状态") {
		t.Fatalf("corrupt err = %v", err)
	}

	newer := filepath.Join(dir, "newer.json")
	if err := os.WriteFile(newer, []byte(`{"version":99,"projects":{}}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := Open(newer); !errors.Is(err, ErrInvalidVersion) {
		t.Fatalf("newer err = %v", err)
	}
}

func TestConcurrentWritesDoNotLoseNotes(t *testing.T) {
	store, path := newStore(t)
	done := make(chan error, 8)
	for i := 0; i < 8; i++ {
		go func() {
			_, _, err := store.AddNote("abc123", "bot", "parallel", identity)
			done <- err
		}()
	}
	for i := 0; i < 8; i++ {
		if err := <-done; err != nil {
			t.Fatal(err)
		}
	}
	reopened, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	if notes := reopened.Notes("abc123"); len(notes) != 8 {
		t.Fatalf("notes = %d, want 8", len(notes))
	}
	// No temp files may survive a successful write.
	entries, err := os.ReadDir(filepath.Dir(path))
	if err != nil {
		t.Fatal(err)
	}
	for _, entry := range entries {
		if strings.HasPrefix(entry.Name(), ".monitor-") {
			t.Fatalf("leftover temp file %s", entry.Name())
		}
	}
}

func TestStoreUsesInjectedClock(t *testing.T) {
	store, _ := newStore(t)
	fixed := time.Date(2026, 12, 4, 9, 0, 0, 0, time.UTC)
	store.now = func() time.Time { return fixed }
	note, _, err := store.AddNote("abc123", "bot", "clock", identity)
	if err != nil {
		t.Fatal(err)
	}
	if !note.CreatedAt.Equal(fixed) {
		t.Fatalf("created_at = %s, want %s", note.CreatedAt, fixed)
	}
}

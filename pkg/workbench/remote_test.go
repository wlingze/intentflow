package workbench

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/wlingze/intentflow/internal/contract"
)

func TestParsePatchPreservesLinePositions(t *testing.T) {
	patch := `diff --git a/a.go b/a.go
index 1111111..2222222 100644
--- a/a.go
+++ b/a.go
@@ -1,4 +1,5 @@
 package a
 
-line2
+line2 changed
+line2b
 line4
`
	files, err := parsePatch(patch)
	if err != nil {
		t.Fatal(err)
	}
	if len(files) != 1 {
		t.Fatalf("files = %d", len(files))
	}
	file := files[0]
	if file.Path != "a.go" || file.Language != "go" || file.Status != contract.CodeStatusModified {
		t.Fatalf("file = %+v", file)
	}
	if file.Before != "package a\n\nline2\nline4" {
		t.Fatalf("before = %q", file.Before)
	}
	if file.After != "package a\n\nline2 changed\nline2b\nline4" {
		t.Fatalf("after = %q", file.After)
	}
}

func TestNewRemotePayload(t *testing.T) {
	patch := `diff --git a/new.md b/new.md
new file mode 100644
--- /dev/null
+++ b/new.md
@@ -0,0 +1,2 @@
+# Title
+
`
	wb, err := NewRemote(RemoteConfig{Repository: "acme/demo", Branch: "feat/x", Base: "main", Head: "feat/x", Patch: patch})
	if err != nil {
		t.Fatal(err)
	}
	defer wb.Close()
	raw, err := wb.Payload()
	if err != nil {
		t.Fatal(err)
	}
	var payload contract.Payload
	if err := json.Unmarshal(raw, &payload); err != nil {
		t.Fatal(err)
	}
	if payload.Review.Comparison.Mode != contract.Git || len(payload.Code.Files) != 1 {
		t.Fatalf("payload = %+v", payload.Review.Comparison)
	}
	if payload.Code.Files[0].After != "# Title\n" || payload.Code.Files[0].Status != contract.CodeStatusAdded {
		t.Fatalf("file = %+v", payload.Code.Files[0])
	}
	if !strings.Contains(payload.Session.Context.Repository, "acme/demo") {
		t.Fatalf("context = %+v", payload.Session.Context)
	}
}

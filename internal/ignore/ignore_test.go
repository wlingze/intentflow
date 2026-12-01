package ignore

import "testing"

func TestPathSkipsBuildAndDependencyDirs(t *testing.T) {
	ignored := []string{
		"node_modules/react/index.js",
		"pkg/build/out.go",
		"dist/app.js",
		"vendor/a/b.go",
		".git/config",
		".github/workflows/ci.yml",
	}
	for _, p := range ignored {
		if !Path(p) {
			t.Errorf("Path(%q) = false, want true", p)
		}
	}
}

func TestPathKeepsFilesAndLookalikeNames(t *testing.T) {
	kept := []string{
		".gitignore",
		"src/build.go",
		"cmd/build.go",
		"docs/out.md",
		"a.go",
	}
	for _, p := range kept {
		if Path(p) {
			t.Errorf("Path(%q) = true, want false", p)
		}
	}
}

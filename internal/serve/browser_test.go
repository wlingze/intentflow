package serve

import (
	"reflect"
	"testing"
)

func TestBrowserCommand(t *testing.T) {
	cases := []struct {
		goos string
		want string
		args []string
	}{
		{"windows", "rundll32.exe", []string{"url.dll,FileProtocolHandler", "http://127.0.0.1:8123"}},
		{"darwin", "open", []string{"http://127.0.0.1:8123"}},
		{"linux", "xdg-open", []string{"http://127.0.0.1:8123"}},
	}
	for _, tc := range cases {
		name, args, ok := browserCommand(tc.goos, "http://127.0.0.1:8123")
		if !ok || name != tc.want || !reflect.DeepEqual(args, tc.args) {
			t.Fatalf("%s: %q %v %v", tc.goos, name, args, ok)
		}
	}
}

// Windows 没有 DISPLAY；旧实现会直接跳过打开浏览器。
func TestBrowserCommandWindowsDoesNotNeedDisplay(t *testing.T) {
	name, _, ok := browserCommand("windows", "http://127.0.0.1:8123")
	if !ok || name != "rundll32.exe" {
		t.Fatalf("windows browser = %q, %v", name, ok)
	}
}

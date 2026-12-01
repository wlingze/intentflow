package diag

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestParseLevel(t *testing.T) {
	cases := map[string]Level{
		"debug": LevelDebug, "DEBUG": LevelDebug,
		"info": LevelInfo, "": LevelInfo,
		"warn": LevelWarn, "warning": LevelWarn,
	}
	for raw, want := range cases {
		got, ok := ParseLevel(raw)
		if !ok || got != want {
			t.Fatalf("ParseLevel(%q) = %v, %v; want %v", raw, got, ok, want)
		}
	}
	if _, ok := ParseLevel("trace"); ok {
		t.Fatal("trace must be rejected")
	}
}

func TestSetupWritesLevelsToFile(t *testing.T) {
	path := filepath.Join(t.TempDir(), "nested", "intentflow.log")
	logger := Setup([]string{"--log-file", path, "--log-level", "debug", "--stuck-after", "1h"})
	t.Cleanup(func() {
		logger.Close()
		current.Store(nil)
	})
	Debugf("debug message")
	Infof("info message 中文")
	Warnf("warn message\nsecond line")

	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	text := string(raw)
	for _, want := range []string{"DEBUG debug message", "INFO info message 中文", "WARN warn message\\nsecond line"} {
		if !strings.Contains(text, want) {
			t.Fatalf("log file missing %q:\n%s", want, text)
		}
	}
}

func TestSanitizeTruncates(t *testing.T) {
	if got := sanitize("a\r\nb"); got != `a\nb` {
		t.Fatalf("sanitize = %q", got)
	}
	long := strings.Repeat("x", 5000)
	got := sanitize(long)
	if len(got) > 2100 || !strings.Contains(got, "截断") {
		t.Fatalf("len = %d", len(got))
	}
}

func TestFromArgs(t *testing.T) {
	opts := defaults()
	fromArgs(&opts, []string{
		"-t", ".", "--log-level=warn", "--log-file", "off",
		"--slow-file", "3s", "--stuck-after=9s", "--debug=false",
	})
	if opts.level != LevelWarn {
		t.Fatalf("level = %v", opts.level)
	}
	if opts.logFile != "off" {
		t.Fatalf("logFile = %q", opts.logFile)
	}
	if opts.slowFile != 3*time.Second || opts.stuckAfter != 9*time.Second {
		t.Fatalf("durations = %s %s", opts.slowFile, opts.stuckAfter)
	}

	opts = defaults()
	fromArgs(&opts, []string{"--debug", "--log-level", "info"})
	if opts.level != LevelInfo {
		t.Fatalf("last flag should win, level = %v", opts.level)
	}
}

func TestTempBase(t *testing.T) {
	t.Setenv("INTENTFLOW_TMPDIR", " D:\\tmp ")
	if got := TempBase(); got != `D:\tmp` {
		t.Fatalf("TempBase = %q", got)
	}
}

// 看门狗必须在没有 Progress 更新时输出阶段、文件和计数。
func TestWatchdogReportsStuck(t *testing.T) {
	var buf syncBuffer
	previous := current.Load()
	current.Store(&Logger{level: LevelInfo, out: &buf})
	defer current.Store(previous)

	progress.mu.Lock()
	progress.last = time.Now()
	progress.stage = "startup"
	progress.reported = false
	progress.mu.Unlock()

	startWatchdog(20 * time.Millisecond)
	time.Sleep(200 * time.Millisecond)
	Progress("extract", "very/long/file.go", 7, 0)
	time.Sleep(1300 * time.Millisecond)
	current.Store(nil)

	text := buf.String()
	if !strings.Contains(text, "看门狗") {
		t.Fatalf("watchdog did not fire:\n%s", text)
	}
	if !strings.Contains(text, `stage=extract`) || !strings.Contains(text, `file="very/long/file.go"`) || !strings.Contains(text, "done=7") {
		t.Fatalf("watchdog context missing:\n%s", text)
	}
	if !strings.Contains(text, "goroutine 堆栈") {
		t.Fatalf("watchdog stack missing:\n%s", text)
	}
}

// 服务启动后进入 idle；等待请求不是卡住，看门狗不能报警。
func TestWatchdogSkipsIdle(t *testing.T) {
	var buf syncBuffer
	previous := current.Load()
	current.Store(&Logger{level: LevelInfo, out: &buf})
	defer current.Store(previous)

	startWatchdog(20 * time.Millisecond)
	Idle("serve")
	time.Sleep(1300 * time.Millisecond)
	current.Store(nil)
	if text := buf.String(); strings.Contains(text, "看门狗") {
		t.Fatalf("watchdog fired while idle:\n%s", text)
	}
}

type syncBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (b *syncBuffer) Write(data []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(data)
}

func (b *syncBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

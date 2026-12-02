// Package diag 提供可选诊断日志、阶段计时与卡住看门狗。
//
// 诊断默认关闭，不写 stderr，也不创建日志文件。只有显式设置
// INTENTFLOW_DIAG / INTENTFLOW_LOG_LEVEL，或传 --log-level / --debug /
// --log-file 时才开启。开启后每个阶段有耗时，单文件有慢阈值告警，
// 长时间没有进度时看门狗输出当前阶段、文件、已处理数量和 goroutine 堆栈。
package diag

import (
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode/utf8"
)

// Level 是日志级别。debug < info < warn。
type Level int

const (
	LevelDebug Level = iota
	LevelInfo
	LevelWarn
)

func (l Level) String() string {
	switch l {
	case LevelDebug:
		return "DEBUG"
	case LevelWarn:
		return "WARN"
	default:
		return "INFO"
	}
}

// ParseLevel 接受 debug、info、warn 三种写法（大小写不敏感）。
func ParseLevel(raw string) (Level, bool) {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "debug":
		return LevelDebug, true
	case "info", "", "notice":
		return LevelInfo, true
	case "warn", "warning", "error":
		return LevelWarn, true
	default:
		return LevelInfo, false
	}
}

// 日志上限。单个文件超过 maxFileBytes 后轮转；只保留一代旧文件，
// 因此最多占用约 16 MiB。单条日志最多 maxEntryBytes，避免堆栈或
// 超长路径把一条记录写爆。
const (
	maxFileBytes  int64 = 8 << 20
	maxEntryBytes       = 2048
	maxRotations        = 1
)

// Logger 同时写 stderr 与文件。零值不可用；用 Setup 创建。
type Logger struct {
	enabled  bool
	level    Level
	out      io.Writer
	file     *os.File
	filePath string
	limit    int64
	size     int64
	mu       sync.Mutex
}

var current atomic.Pointer[Logger]

// Setup 解析命令行与环境变量，创建全局日志。只有显式开启时才启动看门狗
// 并创建日志文件。日志文件打不开不是致命错误：退回只写 stderr。
func Setup(args []string) *Logger {
	opts := defaults()
	logger := &Logger{enabled: false, level: opts.level, out: os.Stderr, limit: maxFileBytes}
	current.Store(logger)
	fromEnv(&opts)
	fromArgs(&opts, args)
	logger.enabled = opts.enabled
	logger.level = opts.level
	if !opts.enabled {
		return logger
	}

	setSlowFile(opts.slowFile)
	startWatchdog(opts.stuckAfter)
	if !strings.EqualFold(opts.logFile, "off") {
		path := opts.logFile
		if path == "" {
			path = DefaultLogPath()
		}
		if err := logger.openFile(path); err != nil {
			Warnf("日志文件打开失败 path=%q err=%v；只写 stderr", path, err)
		}
	}
	Infof("诊断已启用 level=%s file=%q os=%s/%s pid=%d", logger.level, logger.filePath, runtime.GOOS, runtime.GOARCH, os.Getpid())
	return logger
}

// Close 关闭日志文件。进程退出时调用。
func (l *Logger) Close() {
	if l == nil {
		return
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.file != nil {
		_ = l.file.Close()
		l.file = nil
	}
	l.size = 0
}

// Default returns the active logger, or nil.
func Default() *Logger {
	return current.Load()
}

// Enabled 判断某个级别是否会输出；诊断默认关闭。
func Enabled(level Level) bool {
	l := current.Load()
	return l != nil && l.enabled && level >= l.level
}

func (l *Logger) openFile(path string) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	rotate(path, l.effectiveLimit())
	file, err := os.OpenFile(path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	info, _ := file.Stat()
	l.mu.Lock()
	l.file = file
	l.filePath = path
	l.size = 0
	if info != nil {
		l.size = info.Size()
	}
	l.mu.Unlock()
	return nil
}

func (l *Logger) effectiveLimit() int64 {
	if l.limit > 0 {
		return l.limit
	}
	return maxFileBytes
}

// rotate 只保留 maxRotations 代旧日志，避免长跑把磁盘写满。
func rotate(path string, limit int64) {
	info, err := os.Stat(path)
	if err != nil || info.Size() < limit {
		return
	}
	for i := 1; i <= maxRotations; i++ {
		_ = os.Remove(fmt.Sprintf("%s.%d", path, i))
	}
	_ = os.Rename(path, path+".1")
}

func (l *Logger) write(level Level, line string) {
	line = stamp(level, line)
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.out != nil {
		_, _ = fmt.Fprintln(l.out, line)
	}
	if l.file == nil {
		return
	}
	n, _ := fmt.Fprintln(l.file, line)
	l.size += int64(n)
	if l.size >= l.effectiveLimit() {
		l.rotateLocked()
	}
}

// rotateLocked 由 write 在持有 l.mu 时调用。先关闭文件再改名，
// Windows 上打开中的文件不能改名。重开失败时只写 stderr。
func (l *Logger) rotateLocked() {
	path := l.filePath
	if l.file != nil {
		_ = l.file.Close()
		l.file = nil
	}
	l.size = 0
	if path == "" {
		return
	}
	rotate(path, l.effectiveLimit())
	file, err := os.OpenFile(path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		if l.out != nil {
			fmt.Fprintf(l.out, "intentflow: 诊断日志轮转后重开失败 path=%q err=%v\n", path, err)
		}
		return
	}
	l.file = file
}

func stamp(level Level, message string) string {
	prefix := time.Now().Format("2006-01-02T15:04:05.000Z07:00") + " " + level.String() + " "
	return prefix + sanitizeLimit(message, maxEntryBytes-len(prefix))
}

// sanitize 把多行压成一行，并限制单条日志正文长度。
func sanitize(message string) string {
	return sanitizeLimit(message, maxEntryBytes)
}

func sanitizeLimit(message string, limit int) string {
	message = strings.ReplaceAll(message, "\r\n", "\n")
	message = strings.ReplaceAll(message, "\r", "\n")
	message = strings.ReplaceAll(message, "\n", `\n`)
	if limit <= 0 {
		return ""
	}
	if len(message) <= limit {
		return message
	}
	const suffix = "…(截断)"
	if limit <= len(suffix) {
		return suffix[:limit]
	}
	clip := message[:limit-len(suffix)]
	for len(clip) > 0 && !utf8.ValidString(clip) {
		clip = clip[:len(clip)-1]
	}
	return clip + suffix
}

func logf(level Level, format string, args ...any) {
	logger := current.Load()
	if logger == nil || !logger.enabled || level < logger.level {
		return
	}
	logger.write(level, fmt.Sprintf(format, args...))
}

// Debugf 输出调试日志。
func Debugf(format string, args ...any) { logf(LevelDebug, format, args...) }

// Infof 输出信息日志。
func Infof(format string, args ...any) { logf(LevelInfo, format, args...) }

// Warnf 输出告警日志。
func Warnf(format string, args ...any) { logf(LevelWarn, format, args...) }

// Timed 记录阶段耗时。用法：
//
//	done := diag.Timed("walk")
//	...
//	done("files", count)
func Timed(stage string) func(kv ...any) {
	start := time.Now()
	Progress(stage, "", 0, 0)
	return func(kv ...any) {
		Infof("阶段完成 stage=%s elapsed=%s%s", stage, time.Since(start).Round(time.Millisecond), formatKV(kv))
	}
}

// TempBase 返回临时目录的根。INTENTFLOW_TMPDIR 可覆盖系统临时目录，
// 便于把解析临时文件放到非系统盘或排除杀毒扫描的目录。
func TempBase() string {
	return strings.TrimSpace(os.Getenv("INTENTFLOW_TMPDIR"))
}

// DefaultLogPath 返回默认日志路径：用户缓存目录下的 intentflow/logs。
func DefaultLogPath() string {
	dir, err := os.UserCacheDir()
	if err != nil || dir == "" {
		dir = os.TempDir()
	}
	return filepath.Join(dir, "intentflow", "logs", "intentflow.log")
}

type options struct {
	enabled    bool
	level      Level
	logFile    string
	stuckAfter time.Duration
	slowFile   time.Duration
}

func defaults() options {
	return options{enabled: false, level: LevelInfo, stuckAfter: 45 * time.Second, slowFile: 2 * time.Second}
}

// configError 只用于显式配置错误。诊断默认关闭时也要让用户看到拼写错误，
// 所以直接写 stderr，不经过 logger 的 enabled 门。
func configError(format string, args ...any) {
	fmt.Fprintf(os.Stderr, "intentflow: 诊断配置: "+format+"\n", args...)
}

func applyDiag(opts *options, raw string) {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "off", "0", "false", "no":
		opts.enabled = false
	case "1", "true", "on", "yes":
		opts.enabled = true
		opts.level = LevelInfo
	case "debug", "info", "warn":
		if level, ok := ParseLevel(raw); ok {
			opts.enabled = true
			opts.level = level
		}
	default:
		configError("INTENTFLOW_DIAG 无效 value=%q；可选 debug|info|warn|off", raw)
	}
}

func fromEnv(opts *options) {
	// INTENTFLOW_LOG_LEVEL 是旧名字，保留兼容；新文档统一用 INTENTFLOW_DIAG。
	if raw := os.Getenv("INTENTFLOW_LOG_LEVEL"); raw != "" {
		if level, ok := ParseLevel(raw); ok {
			opts.enabled = true
			opts.level = level
		} else {
			configError("INTENTFLOW_LOG_LEVEL 无效 value=%q；可选 debug|info|warn", raw)
		}
	}
	if raw, ok := os.LookupEnv("INTENTFLOW_LOG_FILE"); ok {
		if raw = strings.TrimSpace(raw); raw != "" {
			opts.logFile = raw
			if !strings.EqualFold(raw, "off") {
				opts.enabled = true
			}
		}
	}
	if raw := os.Getenv("INTENTFLOW_STUCK_AFTER"); raw != "" {
		if d, err := time.ParseDuration(raw); err == nil && d > 0 {
			opts.stuckAfter = d
		} else {
			configError("INTENTFLOW_STUCK_AFTER 无效 value=%q；使用 %s", raw, opts.stuckAfter)
		}
	}
	if raw := os.Getenv("INTENTFLOW_SLOW_FILE"); raw != "" {
		if d, err := time.ParseDuration(raw); err == nil && d > 0 {
			opts.slowFile = d
		} else {
			configError("INTENTFLOW_SLOW_FILE 无效 value=%q；使用 %s", raw, opts.slowFile)
		}
	}
	// DIAG 最后应用，优先级高于旧变量和 LOG_FILE。
	if raw := os.Getenv("INTENTFLOW_DIAG"); raw != "" {
		applyDiag(opts, raw)
	}
}

// fromArgs 在子命令解析前先扫一遍日志相关参数。
// 支持 --name=value、--name value、-name=value、-name value。
func fromArgs(opts *options, args []string) {
	for i := 0; i < len(args); i++ {
		if args[i] == "--" {
			break
		}
		name, value, hasValue := splitFlag(args[i])
		take := func() (string, bool) {
			if hasValue {
				return value, true
			}
			if i+1 < len(args) && !strings.HasPrefix(args[i+1], "-") {
				i++
				return args[i], true
			}
			return "", false
		}
		switch name {
		case "debug":
			if hasValue {
				if enabled, err := strconv.ParseBool(value); err == nil && !enabled {
					continue
				}
			}
			opts.enabled = true
			opts.level = LevelDebug
		case "log-level":
			if raw, ok := take(); ok {
				if level, valid := ParseLevel(raw); valid {
					opts.enabled = true
					opts.level = level
				} else {
					configError("--log-level 无效 value=%q；使用 info", raw)
					opts.enabled = true
					opts.level = LevelInfo
				}
			}
		case "log-file":
			if raw, ok := take(); ok {
				opts.logFile = strings.TrimSpace(raw)
				if !strings.EqualFold(opts.logFile, "off") {
					opts.enabled = true
				}
			}
		case "no-log":
			// 只关闭文件，不能单独开启诊断；和 --log-level 同用才写 stderr。
			opts.logFile = "off"
		case "stuck-after":
			if raw, ok := take(); ok {
				if d, err := time.ParseDuration(raw); err == nil && d > 0 {
					opts.stuckAfter = d
				} else {
					configError("--stuck-after 无效 value=%q；使用 %s", raw, opts.stuckAfter)
				}
			}
		case "slow-file":
			if raw, ok := take(); ok {
				if d, err := time.ParseDuration(raw); err == nil && d > 0 {
					opts.slowFile = d
				} else {
					configError("--slow-file 无效 value=%q；使用 %s", raw, opts.slowFile)
				}
			}
		}
	}
}

func splitFlag(arg string) (name, value string, hasValue bool) {
	if !strings.HasPrefix(arg, "-") || arg == "-" || arg == "--" {
		return "", "", false
	}
	trimmed := strings.TrimLeft(arg, "-")
	if index := strings.IndexByte(trimmed, '='); index >= 0 {
		return trimmed[:index], trimmed[index+1:], true
	}
	return trimmed, "", false
}

func formatKV(kv []any) string {
	if len(kv) == 0 {
		return ""
	}
	var out strings.Builder
	for i := 0; i+1 < len(kv); i += 2 {
		key := fmt.Sprint(kv[i])
		value := fmt.Sprint(kv[i+1])
		if key == "" {
			continue
		}
		out.WriteByte(' ')
		out.WriteString(key)
		out.WriteByte('=')
		out.WriteString(quoteValue(value))
	}
	return out.String()
}

func quoteValue(value string) string {
	if value == "" {
		return `""`
	}
	if strings.ContainsAny(value, " \t\"") {
		return strconv.Quote(value)
	}
	return value
}

// ---------- 进度与看门狗 ----------

type progressState struct {
	mu       sync.Mutex
	stage    string
	file     string
	done     int
	total    int
	last     time.Time
	reported bool
	idle     bool
}

var progress progressState

var slowFileNS atomic.Int64

func init() {
	slowFileNS.Store(int64(2 * time.Second))
}

// SlowFile 返回单文件慢阈值。
func SlowFile() time.Duration {
	value := slowFileNS.Load()
	if value <= 0 {
		return 2 * time.Second
	}
	return time.Duration(value)
}

func setSlowFile(d time.Duration) {
	if d > 0 {
		slowFileNS.Store(int64(d))
	}
}

// Progress 上报当前阶段、文件和计数。看门狗据此判断是否卡住。
func Progress(stage, file string, done, total int) {
	progress.mu.Lock()
	defer progress.mu.Unlock()
	if stage != "" {
		progress.stage = stage
	}
	progress.file = file
	progress.done = done
	progress.total = total
	progress.last = time.Now()
	progress.reported = false
	progress.idle = false
}

// Idle 标记进程进入空闲等待（例如 HTTP 服务已启动）。
// 看门狗不会因为「没有请求」而误报卡住；请求内一旦调用 Progress，
// 仍按正常阈值监控。
func Idle(stage string) {
	progress.mu.Lock()
	defer progress.mu.Unlock()
	progress.stage = stage
	progress.file = ""
	progress.done = 0
	progress.total = 0
	progress.last = time.Now()
	progress.reported = false
	progress.idle = true
}

type snapshot struct {
	stage    string
	file     string
	done     int
	total    int
	last     time.Time
	reported bool
	idle     bool
}

func currentProgress() snapshot {
	progress.mu.Lock()
	defer progress.mu.Unlock()
	return snapshot{progress.stage, progress.file, progress.done, progress.total, progress.last, progress.reported, progress.idle}
}

func markReported() {
	progress.mu.Lock()
	progress.reported = true
	progress.mu.Unlock()
}

// startWatchdog 每秒检查一次进度。默认阈值 45 秒，可用 --stuck-after
// 或 INTENTFLOW_STUCK_AFTER 调整。首次超时会附带 goroutine 堆栈。
func startWatchdog(stuckAfter time.Duration) {
	if stuckAfter <= 0 {
		stuckAfter = 45 * time.Second
	}
	progress.mu.Lock()
	progress.last = time.Now()
	progress.stage = "startup"
	progress.idle = false
	progress.mu.Unlock()
	go func() {
		ticker := time.NewTicker(time.Second)
		defer ticker.Stop()
		for range ticker.C {
			state := currentProgress()
			if state.reported || state.idle {
				continue
			}
			idle := time.Since(state.last)
			if idle < stuckAfter {
				continue
			}
			Warnf("看门狗: %s 无进度 stage=%s file=%q done=%d total=%d",
				idle.Round(time.Second), state.stage, state.file, state.done, state.total)
			buf := make([]byte, 32<<10)
			n := runtime.Stack(buf, true)
			Warnf("看门狗: goroutine 堆栈%s\n%s", truncatedNote(n, len(buf)), string(buf[:n]))
			markReported()
		}
	}()
}

func truncatedNote(written, capacity int) string {
	if written >= capacity {
		return fmt.Sprintf("（已截断到 %d 字节）", capacity)
	}
	return ""
}

// ObserveFile 记录单文件处理耗时；超过阈值打 warn，否则打 debug。
func ObserveFile(stage, path string, size int, elapsed time.Duration) {
	if elapsed >= SlowFile() {
		Warnf("慢文件 stage=%s path=%q size=%d elapsed=%s", stage, path, size, elapsed.Round(time.Millisecond))
		return
	}
	Debugf("文件 stage=%s path=%q size=%d elapsed=%s", stage, path, size, elapsed.Round(time.Millisecond))
}

// ObserveOp 记录单个操作耗时（git status 等）。
func ObserveOp(stage, name string, elapsed time.Duration) {
	if elapsed >= SlowFile() {
		Warnf("慢操作 stage=%s name=%q elapsed=%s", stage, name, elapsed.Round(time.Millisecond))
		return
	}
	Debugf("操作 stage=%s name=%q elapsed=%s", stage, name, elapsed.Round(time.Millisecond))
}

// SetForTest 用指定 writer 替换全局日志，返回 logger 与恢复函数。
// 只给测试用。
func SetForTest(level Level, out io.Writer) (*Logger, func()) {
	previous := current.Load()
	logger := &Logger{enabled: true, level: level, out: out, limit: maxFileBytes}
	current.Store(logger)
	return logger, func() { current.Store(previous) }
}

package selfupdate

import (
	"fmt"
	"strings"
)

// Channel 是更新渠道。nightly 只发布 prerelease，stable 只发布正式版；
// 两个渠道的版本号不能互相比较，否则 nightly 会被稳定版降级。
type Channel string

const (
	ChannelAuto    Channel = "auto"
	ChannelStable  Channel = "stable"
	ChannelNightly Channel = "nightly"
)

func (c Channel) String() string { return string(c) }

// ResolveChannel 决定本次检查走哪个渠道。
//
// auto 按当前版本判断：nightly 构建的版本是 4 段（0.4.0.20261204），
// 也可能是 tag 形式（0.4.0-nightly.20261204）。其余都算 stable。
// 显式指定 stable 或 nightly 时以调用方为准。
func ResolveChannel(current, requested string) (Channel, error) {
	switch Channel(strings.ToLower(strings.TrimSpace(requested))) {
	case "", ChannelAuto:
		return channelForVersion(current), nil
	case ChannelStable:
		return ChannelStable, nil
	case ChannelNightly:
		return ChannelNightly, nil
	default:
		return "", fmt.Errorf("未知的更新渠道 %q；可选 auto、stable、nightly", requested)
	}
}

func channelForVersion(current string) Channel {
	version := ReleaseVersion(current)
	if parts := strings.Split(version, "."); len(parts) == 4 {
		return ChannelNightly
	}
	return ChannelStable
}

// isNightlyTag 只认发布流程产出的 nightly tag：带 -nightly. 前缀，
// 或者规范成 4 段版本号。
func isNightlyTag(tag string) bool {
	if strings.Contains(tag, "-nightly.") {
		return true
	}
	return channelForVersion(tag) == ChannelNightly
}

// newerTag 报告 a 是否比 b 新；无法解析时按字符串比较兜底。
func newerTag(a, b string) bool {
	av, aerr := parseVersion(ReleaseVersion(a))
	bv, berr := parseVersion(ReleaseVersion(b))
	if aerr != nil || berr != nil {
		return a > b
	}
	return av.Compare(bv) > 0
}

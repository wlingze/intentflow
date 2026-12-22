// Package ignore 统一工作台不参与比较的目录。
//
// 比较与轮询共用这份规则，避免「页面看不见、轮询却一直触发」。
package ignore

import "strings"

// Dir 报告一个目录名是否应整体跳过。除 .github 外，点开头的目录也跳过。
func Dir(name string) bool {
	if strings.HasPrefix(name, ".") && name != ".github" {
		return true
	}
	switch name {
	case "node_modules", "vendor", "dist", "out", "bin", "build", "target",
		"__pycache__", ".venv", "venv":
		return true
	}
	return false
}

// Path 报告仓库相对路径是否位于被忽略的目录下。
// 只看父目录，所以 .gitignore 这类根文件仍参与比较。
func Path(p string) bool {
	parts := strings.Split(strings.Trim(p, "/"), "/")
	for _, dir := range parts[:len(parts)-1] {
		if Dir(dir) {
			return true
		}
	}
	return false
}

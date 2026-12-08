package main

import (
	"strings"
	"testing"

	"github.com/wlingze/intentflow/internal/contract"
)

// rebase 后 HEAD 与 merge-base 都变了：基线必须重算，
// 否则「全部改动」会混进主分支自己的改动。
func TestPayloadRecomputesBaseAfterRebase(t *testing.T) {
	f := newFixture(t)
	f.write("shared.txt", "base\n")
	f.commit("c1")

	f.git("switch", "-qc", "feature/rebase")
	f.write("feature1.txt", "f1\n")
	f.commit("f1")
	f.write("feature2.txt", "f2\n")
	f.commit("f2")

	f.git("switch", "-q", "main")
	f.write("main1.txt", "m1\n")
	f.commit("m1")
	f.write("main2.txt", "m2\n")
	f.commit("m2")
	f.git("switch", "-q", "feature/rebase")

	a, err := newApp(options{target: f.root})
	if err != nil {
		t.Fatal(err)
	}
	before := a.payload()
	if got := len(before.Code.Files); got != 2 {
		t.Fatalf("rebase 前文件数 = %d，want 2：%v", got, filePaths(before))
	}

	f.git("rebase", "-q", "main")
	tip := strings.TrimSpace(f.git("rev-parse", "main"))
	p := a.payload()
	if want := "merge-base(main@" + shortSHA(tip) + ")"; p.Review.BaseLabel != want {
		t.Fatalf("baseLabel = %q，want %q", p.Review.BaseLabel, want)
	}
	if p.Review.Before != shortSHA(tip) {
		t.Fatalf("beforeLabel = %q，want %q", p.Review.Before, shortSHA(tip))
	}
	if p.Review.After != shortSHA(f.head()) {
		t.Fatalf("afterLabel = %q，want %q", p.Review.After, shortSHA(f.head()))
	}
	if got := len(p.Code.Files); got != 2 {
		t.Fatalf("rebase 后文件数 = %d，want 2：%v", got, filePaths(p))
	}
	for _, path := range filePaths(p) {
		if strings.HasPrefix(path, "main") {
			t.Fatalf("「全部改动」不能包含主分支自己的改动：%v", filePaths(p))
		}
	}
}

// 工作区变干净后不能再把「HEAD → 工作区」当当前范围，
// 否则页面只剩空列表。
func TestPayloadLeavesEmptyWorktreeRange(t *testing.T) {
	f := newFixture(t)
	f.write("shared.txt", "base\n")
	f.commit("c1")

	f.git("switch", "-qc", "feature/worktree")
	f.write("feature.txt", "f1\n")
	f.commit("f1")

	a, err := newApp(options{target: f.root})
	if err != nil {
		t.Fatal(err)
	}
	f.write("shared.txt", "dirty\n")
	if _, err := a.load("worktree"); err != nil {
		t.Fatal(err)
	}
	list, err := a.revisions()
	if err != nil {
		t.Fatal(err)
	}
	if list.Current != "worktree" || !list.Dirty {
		t.Fatalf("有未提交改动时应停在 worktree：%+v", list)
	}

	f.commit("c2")
	p := a.payload()
	if revision := p.Session.Context.Revision; revision != "range" {
		t.Fatalf("工作区干净后 revision = %q，want range", revision)
	}
	if got := len(p.Code.Files); got != 2 {
		t.Fatalf("工作区干净后文件数 = %d，want 2：%v", got, filePaths(p))
	}
	list, err = a.revisions()
	if err != nil {
		t.Fatal(err)
	}
	if list.Current != "range" || list.Dirty {
		t.Fatalf("工作区干净时 Current 必须回落到 range：%+v", list)
	}
	for _, revision := range list.Revisions {
		if revision.Id == "worktree" {
			t.Fatalf("工作区干净时不应提供 worktree 范围：%+v", list.Revisions)
		}
	}
}

func filePaths(p contract.Payload) []string {
	paths := make([]string, 0, len(p.Code.Files))
	for _, file := range p.Code.Files {
		paths = append(paths, file.Path)
	}
	return paths
}

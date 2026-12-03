// Package monitor stores the human annotations for the directory index:
// pins, followers and notes. The data is a small JSON document written with
// an atomic rename, so a crash never leaves a half-written file behind.
package monitor

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

const (
	// Version is the current on-disk schema version.
	Version = 1

	// MaxNoteBody limits one note. Kept small enough for an IM card.
	MaxNoteBody = 4000
	// MaxNotesPerProject keeps one project's history bounded.
	MaxNotesPerProject = 200
	// MaxFollowersPerProject keeps the follower list bounded.
	MaxFollowersPerProject = 100
	// MaxAuthorLength limits both note authors and follower names.
	MaxAuthorLength = 64
)

var (
	ErrNotFound       = errors.New("项目不存在")
	ErrNoteNotFound   = errors.New("备注不存在")
	ErrEmptyNote      = errors.New("备注不能为空")
	ErrNoteTooLong    = fmt.Errorf("备注超过 %d 个字符", MaxNoteBody)
	ErrNoteLimit      = fmt.Errorf("每个项目最多 %d 条备注", MaxNotesPerProject)
	ErrInvalidAuthor  = fmt.Errorf("署名需要 1-%d 个字符", MaxAuthorLength)
	ErrFollowerLimit  = fmt.Errorf("每个项目最多 %d 个关注者", MaxFollowersPerProject)
	ErrInvalidVersion = errors.New("监控状态文件版本过新")
)

// Note is one comment on a project.
type Note struct {
	ID        string    `json:"id"`
	Author    string    `json:"author"`
	Body      string    `json:"body"`
	CreatedAt time.Time `json:"created_at"`
}

// Project is the persisted annotation record for one branch/worktree id.
type Project struct {
	ID        string    `json:"id"`
	Repo      string    `json:"repo,omitempty"`
	Branch    string    `json:"branch,omitempty"`
	Path      string    `json:"path,omitempty"`
	Pinned    bool      `json:"pinned"`
	PinnedAt  time.Time `json:"pinned_at,omitempty"`
	Followers []string  `json:"followers"`
	Notes     []Note    `json:"notes"`
}

// Identity identifies the branch a record belongs to. Every mutation passes
// it so a state file restored on another machine still carries names.
type Identity struct {
	Repo   string
	Branch string
	Path   string
}

type state struct {
	Version   int                 `json:"version"`
	UpdatedAt time.Time           `json:"updated_at"`
	Projects  map[string]*Project `json:"projects"`
}

func emptyState() state {
	return state{Version: Version, Projects: map[string]*Project{}}
}

// Snapshot is a copy of the persisted state. Callers never hold store locks.
type Snapshot struct {
	Version   int                `json:"version"`
	UpdatedAt time.Time          `json:"updated_at"`
	Projects  map[string]Project `json:"projects"`
}

// Store is safe for concurrent use by HTTP handlers.
type Store struct {
	path  string
	now   func() time.Time
	newID func() string

	mu   sync.Mutex
	data state
}

// Open loads path, or starts with empty state when the file does not exist.
// A malformed file is an error: silently discarding pins and notes would lose
// data the user expects to keep.
func Open(path string) (*Store, error) {
	if strings.TrimSpace(path) == "" {
		return nil, errors.New("监控状态文件路径不能为空")
	}
	s := &Store{path: path, now: time.Now, newID: randomID}
	if err := s.load(); err != nil {
		return nil, err
	}
	return s, nil
}

// Path returns the state file this store owns.
func (s *Store) Path() string { return s.path }

func (s *Store) load() error {
	raw, err := os.ReadFile(s.path)
	if errors.Is(err, os.ErrNotExist) {
		s.data = emptyState()
		return nil
	}
	if err != nil {
		return fmt.Errorf("读取监控状态: %w", err)
	}
	var loaded state
	if err := json.Unmarshal(raw, &loaded); err != nil {
		return fmt.Errorf("解析监控状态 %s: %w", s.path, err)
	}
	if loaded.Version > Version {
		return fmt.Errorf("%w: %d > %d", ErrInvalidVersion, loaded.Version, Version)
	}
	if loaded.Projects == nil {
		loaded.Projects = map[string]*Project{}
	}
	for id, project := range loaded.Projects {
		if project == nil {
			delete(loaded.Projects, id)
			continue
		}
		project.ID = id
		if project.Followers == nil {
			project.Followers = []string{}
		}
		if project.Notes == nil {
			project.Notes = []Note{}
		}
	}
	loaded.Version = Version
	s.data = loaded
	return nil
}

func (s *Store) snapshotLocked() Snapshot {
	out := Snapshot{Version: s.data.Version, UpdatedAt: s.data.UpdatedAt, Projects: make(map[string]Project, len(s.data.Projects))}
	for id, project := range s.data.Projects {
		out.Projects[id] = copyProject(project)
	}
	return out
}

// Snapshot returns every persisted record.
func (s *Store) Snapshot() Snapshot {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.snapshotLocked()
}

// Project returns one record. The boolean is false when it was never touched.
func (s *Store) Project(id string) (Project, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	project, ok := s.data.Projects[id]
	if !ok {
		return Project{}, false
	}
	return copyProject(project), true
}

// Notes returns a copy of one project's notes in insertion order.
func (s *Store) Notes(id string) []Note {
	project, ok := s.Project(id)
	if !ok {
		return nil
	}
	return project.Notes
}

// Pin sets the pin flag and records when it was pinned.
func (s *Store) Pin(id string, pinned bool, identity Identity) (Project, error) {
	if strings.TrimSpace(id) == "" {
		return Project{}, ErrNotFound
	}
	var result Project
	err := s.mutate(func(next *state) error {
		project := ensure(next, id, identity)
		if project.Pinned == pinned {
			result = copyProject(project)
			return nil
		}
		project.Pinned = pinned
		if pinned {
			project.PinnedAt = s.now().UTC()
		} else {
			project.PinnedAt = time.Time{}
		}
		result = copyProject(project)
		return nil
	})
	return result, err
}

// Follow adds or removes one follower name.
func (s *Store) Follow(id, follower string, follow bool, identity Identity) (Project, error) {
	name, err := normalizeAuthor(follower)
	if err != nil {
		return Project{}, err
	}
	var result Project
	err = s.mutate(func(next *state) error {
		project := ensure(next, id, identity)
		index := indexOf(project.Followers, name)
		if follow {
			if index >= 0 {
				result = copyProject(project)
				return nil
			}
			if len(project.Followers) >= MaxFollowersPerProject {
				return ErrFollowerLimit
			}
			project.Followers = append(project.Followers, name)
		} else if index >= 0 {
			project.Followers = append(project.Followers[:index], project.Followers[index+1:]...)
		}
		result = copyProject(project)
		return nil
	})
	return result, err
}

// AddNote appends a note and returns it together with the updated project.
func (s *Store) AddNote(id, author, body string, identity Identity) (Note, Project, error) {
	name, err := normalizeAuthor(author)
	if err != nil {
		return Note{}, Project{}, err
	}
	text := strings.TrimSpace(body)
	if text == "" {
		return Note{}, Project{}, ErrEmptyNote
	}
	if utf8.RuneCountInString(text) > MaxNoteBody {
		return Note{}, Project{}, ErrNoteTooLong
	}
	var note Note
	var result Project
	err = s.mutate(func(next *state) error {
		project := ensure(next, id, identity)
		if len(project.Notes) >= MaxNotesPerProject {
			return ErrNoteLimit
		}
		note = Note{ID: s.newID(), Author: name, Body: text, CreatedAt: s.now().UTC()}
		project.Notes = append(project.Notes, note)
		result = copyProject(project)
		return nil
	})
	return note, result, err
}

// DeleteNote removes one note. Notes are addressed by their random id.
func (s *Store) DeleteNote(id, noteID string) (Project, error) {
	var result Project
	err := s.mutate(func(next *state) error {
		project, ok := next.Projects[id]
		if !ok {
			return ErrNotFound
		}
		for i, note := range project.Notes {
			if note.ID == noteID {
				project.Notes = append(project.Notes[:i], project.Notes[i+1:]...)
				result = copyProject(project)
				return nil
			}
		}
		return ErrNoteNotFound
	})
	return result, err
}

func (s *Store) mutate(fn func(state *state) error) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	next := cloneState(s.data)
	if err := fn(&next); err != nil {
		return err
	}
	next.UpdatedAt = s.now().UTC()
	if err := writeState(s.path, next); err != nil {
		return err
	}
	s.data = next
	return nil
}

func ensure(next *state, id string, identity Identity) *Project {
	project := next.Projects[id]
	if project == nil {
		project = &Project{ID: id, Followers: []string{}, Notes: []Note{}}
		next.Projects[id] = project
	}
	if identity.Repo != "" {
		project.Repo = identity.Repo
	}
	if identity.Branch != "" {
		project.Branch = identity.Branch
	}
	if identity.Path != "" {
		project.Path = identity.Path
	}
	return project
}

func normalizeAuthor(value string) (string, error) {
	name := strings.TrimSpace(value)
	if name == "" || utf8.RuneCountInString(name) > MaxAuthorLength {
		return "", ErrInvalidAuthor
	}
	if strings.ContainsAny(name, "\r\n\t") {
		return "", ErrInvalidAuthor
	}
	return name, nil
}

func indexOf(list []string, value string) int {
	for i, item := range list {
		if item == value {
			return i
		}
	}
	return -1
}

func copyProject(project *Project) Project {
	out := *project
	out.Followers = append([]string(nil), project.Followers...)
	out.Notes = append([]Note(nil), project.Notes...)
	if out.Followers == nil {
		out.Followers = []string{}
	}
	if out.Notes == nil {
		out.Notes = []Note{}
	}
	return out
}

func cloneState(source state) state {
	next := state{Version: Version, UpdatedAt: source.UpdatedAt, Projects: make(map[string]*Project, len(source.Projects))}
	for id, project := range source.Projects {
		copied := copyProject(project)
		next.Projects[id] = &copied
	}
	return next
}

// writeState writes to a sibling temp file and renames it over the target.
// The state file contains only public notes, never credentials.
func writeState(path string, data state) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return fmt.Errorf("创建监控状态目录: %w", err)
	}
	raw, err := json.MarshalIndent(data, "", "  ")
	if err != nil {
		return fmt.Errorf("编码监控状态: %w", err)
	}
	raw = append(raw, '\n')
	temp, err := os.CreateTemp(filepath.Dir(path), ".monitor-*.json")
	if err != nil {
		return fmt.Errorf("创建监控状态临时文件: %w", err)
	}
	tempName := temp.Name()
	cleanup := func() {
		_ = temp.Close()
		_ = os.Remove(tempName)
	}
	if _, err := temp.Write(raw); err != nil {
		cleanup()
		return fmt.Errorf("写入监控状态: %w", err)
	}
	if err := temp.Chmod(0o600); err != nil {
		cleanup()
		return fmt.Errorf("设置监控状态权限: %w", err)
	}
	if err := temp.Sync(); err != nil {
		cleanup()
		return fmt.Errorf("同步监控状态: %w", err)
	}
	if err := temp.Close(); err != nil {
		_ = os.Remove(tempName)
		return fmt.Errorf("关闭监控状态临时文件: %w", err)
	}
	if err := os.Rename(tempName, path); err != nil {
		_ = os.Remove(tempName)
		return fmt.Errorf("替换监控状态: %w", err)
	}
	return nil
}

func randomID() string {
	var buf [8]byte
	if _, err := rand.Read(buf[:]); err != nil {
		// crypto/rand failure is unrecoverable; time keeps ids unique enough
		// for one process, and the caller sees no silent data loss.
		return fmt.Sprintf("n%x", time.Now().UnixNano())
	}
	return hex.EncodeToString(buf[:])
}

export interface FileEntry {
  name: string;
  path: string;
  kind: 'file' | 'dir' | string;
  size?: number;
  modified_at?: string;
  modifiedAt?: string;
}

export interface FileContent {
  path: string;
  name?: string;
  kind?: 'text' | 'image' | 'binary' | string;
  content?: string | null;
  base64?: string;
  encoding?: 'base64' | string;
  mime?: string;
  size?: number;
  modified_at?: string;
  modifiedAt?: string;
  truncated?: boolean;
  error?: string;
}

export interface DiffFile {
  path: string;
  old_path?: string;
  status?: string;
  before?: string;
  after?: string;
}

export interface DiffPayload {
  code?: { files?: DiffFile[] };
  review?: { ai?: { summary?: string; risks?: Array<{ title: string; detail: string }>; modules?: Array<{ name: string; change: string }> } };
  session?: { comments?: Array<{ text?: string; path?: string; line?: number }> };
}

/**
 * Structural types the UI package needs. They intentionally describe only the
 * fields the renderers read, so any host application can pass its own richer
 * objects (for example intentflow's generated OpenAPI types) without a cast.
 */

export type Side = 'before' | 'after';

export type CodeStatus = 'added' | 'removed' | 'modified' | 'unchanged' | 'renamed';

export interface CodeFile {
  path: string;
  old_path?: string;
  status: CodeStatus;
  language: string;
  before: string;
  after: string;
}

import './ui.css';
import { createRoot, type Root } from 'react-dom/client';
import type { ReactNode } from 'react';
import { FileBrowser, type FileBrowserProps } from './FileBrowser';
import { Review, type ReviewProps } from './Review';
import { EmbeddedTool, type EmbeddedToolProps } from './EmbeddedTool';
import { ResizeHandle, type ResizeHandleProps } from './ResizeHandle';
import { applyHostTheme } from './theme';
import { renderMarkdown } from './renderMarkdown';

const roots = new WeakMap<Element, Root>();

function mount(element: Element, node: ReactNode): Root {
  roots.get(element)?.unmount();
  const root = createRoot(element);
  roots.set(element, root);
  root.render(node);
  return root;
}

export interface MountFileOptions extends Omit<FileBrowserProps, 'className'> {}
export interface MountReviewOptions extends Omit<ReviewProps, 'className'> {}
export interface MountResizeOptions extends ResizeHandleProps {}
export interface MountEmbeddedToolOptions extends EmbeddedToolProps {}

function mountFileBrowser(element: Element, options: MountFileOptions): Root {
  applyHostTheme();
  return mount(element, <div className="if-ui"><FileBrowser {...options} /></div>);
}

function mountEmbeddedTool(element: Element, options: MountEmbeddedToolOptions): Root {
  return mount(element, <EmbeddedTool {...options} />);
}

function mountResizeHandle(element: Element, options: MountResizeOptions): Root {
  return mount(element, <ResizeHandle {...options} />);
}

function mountReview(element: Element, options: MountReviewOptions): Root {
  applyHostTheme();
  return mount(element, <div className="if-ui"><Review {...options} /></div>);
}

declare global {
  interface Window {
    IntentflowUI: {
      version: string;
      applyHostTheme: typeof applyHostTheme;
      renderMarkdown: typeof renderMarkdown;
      mountFileBrowser: typeof mountFileBrowser;
      mountReview: typeof mountReview;
      mountResizeHandle: typeof mountResizeHandle;
      mountEmbeddedTool: typeof mountEmbeddedTool;
    };
  }
}

window.IntentflowUI = {
  version: '0.2.0',
  mountEmbeddedTool,
  applyHostTheme,
  renderMarkdown,
  mountFileBrowser,
  mountReview,
  mountResizeHandle,
};

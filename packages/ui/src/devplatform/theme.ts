export type ThemeMode = 'light' | 'dark';

export interface HostThemeOptions {
  theme?: string | null;
  accent?: string | null;
}

/** Apply ?theme= and ?accent= from the host, keeping the host page's palette. */
export function applyHostTheme(options: HostThemeOptions = {}): ThemeMode {
  const params = new URLSearchParams(window.location.search);
  const requested = (options.theme || params.get('theme') || '').toLowerCase();
  const host = document.documentElement.dataset.hostTheme;
  const current = document.documentElement.dataset.theme;
  const system: ThemeMode = window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  if (!requested && !host) {
    // Standalone tool pages keep their own default (system preference).
    return current === 'dark' || current === 'light' ? current : system;
  }
  const mode: ThemeMode = requested === 'light' || requested === 'dark'
    ? requested
    : requested === 'auto'
      ? system
      : host === 'light' || host === 'dark'
        ? host
        : current === 'dark' ? 'dark' : 'light';
  document.documentElement.dataset.theme = mode;
  const accent = options.accent || params.get('accent');
  if (accent && /^#[0-9a-f]{3,8}$/i.test(accent)) {
    document.documentElement.style.setProperty('--accent', accent);
    document.documentElement.style.setProperty('--color-accent', accent);
    document.documentElement.style.setProperty('--ui-accent', accent);
  }
  return mode;
}

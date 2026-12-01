import { closeInspector, openInspector } from './inspector.js';
import { byId, pressed } from './shared.js';
import { startStream } from './stream.js';

const system = matchMedia('(prefers-color-scheme: dark)');
const themes = byId('themes');
let preference = 'system';
try {
  const stored = localStorage.getItem('kera-theme');
  if (stored === 'light' || stored === 'dark') preference = stored;
} catch {
  // The theme still works for this page when browser storage is disabled.
}

function applyTheme() {
  const theme = preference === 'system' ? (system.matches ? 'dark' : 'light') : preference;
  document.documentElement.dataset.theme = theme;
  const mark = `/kera-icon-${theme}.svg`;
  byId('logo').src = mark;
  byId('favicon').href = mark;
  document.querySelector('meta[name="theme-color"]').content =
    theme === 'dark' ? '#111413' : '#f5f6f5';
  pressed(themes, themes.querySelector(`[data-theme="${preference}"]`));
}

themes.addEventListener('click', (event) => {
  const option = event.target.closest('button[data-theme]');
  if (!option) return;
  preference = option.dataset.theme;
  try {
    localStorage.setItem('kera-theme', preference);
  } catch {
    // Keeping the preference in memory is enough to switch themes.
  }
  applyTheme();
});
system.addEventListener('change', applyTheme);
applyTheme();

const { step } = startStream(openInspector);
const search = byId('filters').elements.search;
document.addEventListener('keydown', (event) => {
  if (event.defaultPrevented || document.querySelector('dialog[open]') || event.isComposing) return;
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault();
    search.focus();
    search.select();
    return;
  }
  if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
  if (event.target.closest('input, textarea, select, [contenteditable="true"]')) return;
  switch (event.key) {
    case '/':
      event.preventDefault();
      search.focus();
      search.select();
      break;
    case 'j':
    case 'ArrowDown':
    case 'k':
    case 'ArrowUp':
      event.preventDefault();
      step(event.key === 'j' || event.key === 'ArrowDown' ? 1 : -1);
      break;
    case 'r':
    case 'c':
      if (!event.repeat && !byId('inspect-tools').hidden) {
        byId(event.key === 'r' ? 'replay' : 'copy-curl').click();
      }
      break;
    case 'Escape':
      closeInspector();
      break;
  }
});

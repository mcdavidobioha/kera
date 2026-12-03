import { renderAddressPill } from './address-pill.js';
import { renderFirstRun } from './first-run.js';
import { icon } from './icons.js';
import { closeInspector, openInspector, setInspectorTarget, toggleAdvanced } from './inspector.js';
import { byId } from './shared.js';
import { initSession, renderSession } from './session.js';
import {
  initTunnelSwitch,
  refresh as refreshTunnel,
  renderTunnelWarning,
} from './tunnel-switch.js';
import { startStream } from './stream.js';

const system = matchMedia('(prefers-color-scheme: dark)');
const themeToggle = byId('theme-toggle');
const themeCycle = ['light', 'dark', 'system'];
const themeIcons = { light: 'sun', dark: 'moon', system: 'monitor' };
const themeColors = { light: '#f6f5f1', dark: '#151412' };
const label = (value) => value[0].toUpperCase() + value.slice(1);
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
  byId('logo').src = `/kera-logo-${theme}.svg`;
  byId('favicon').href = `/kera-icon-${theme}.svg`;
  document.querySelector('meta[name="theme-color"]').content = themeColors[theme];
  const next = themeCycle[(themeCycle.indexOf(preference) + 1) % themeCycle.length];
  themeToggle.setAttribute('aria-label', `Theme: ${label(preference)}. Switch to ${label(next)}`);
  themeToggle.replaceChildren(icon(themeIcons[preference]));
}

themeToggle.addEventListener('click', () => {
  preference = themeCycle[(themeCycle.indexOf(preference) + 1) % themeCycle.length];
  try {
    if (preference === 'system') localStorage.removeItem('kera-theme');
    else localStorage.setItem('kera-theme', preference);
  } catch {
    // Keeping the preference in memory is enough to switch themes.
  }
  applyTheme();
});
system.addEventListener('change', applyTheme);
applyTheme();

let context;
let tunnelUrl = null;
let total = 0;
let flagged = 0;
let tunnel = { available: false, state: 'off', url: null };
let totalKnown = false;
function renderChrome() {
  const empty = totalKnown && total === 0 && context !== undefined;
  byId('first-run').hidden = !empty;
  document.querySelector('.workspace').hidden = empty;
  if (!context) return;
  // When this dashboard can control the tunnel, the polled state is the truth, even for a tunnel
  // another Kera process owns.
  const current = { ...context, tunnelUrl: tunnel.available ? tunnel.url : tunnelUrl };
  renderFirstRun(byId('first-run'), current, tunnel);
  const pill = byId('address-pill');
  renderAddressPill(pill, current, tunnel);
  renderTunnelWarning(byId('tunnel-warning'), current.tunnelUrl, tunnel.available);
  // The first-run guide already shows these addresses with copy buttons.
  pill.hidden = empty || !pill.dataset.reach;
  renderSession(current, total, flagged);
  setInspectorTarget(context.targetUrl);
  byId('footer-version').textContent = `Kera v${context.version} · MIT License`;
}

byId('session-button').prepend(icon('server'));
for (const link of document.querySelectorAll('.footer-links [data-icon]')) {
  link.prepend(icon(link.dataset.icon, 16));
}
byId('star-link').append(icon('star', 16));
const sessionButton = byId('session-button');
initTunnelSwitch((next) => {
  tunnel = next;
  renderChrome();
});
const { step, reload } = startStream(openInspector, {
  onConnection(live) {
    sessionButton.dataset.connection = live ? 'live' : 'offline';
    sessionButton.setAttribute('aria-label', live ? 'Session' : 'Session, disconnected');
  },
  onReady(data) {
    context = data;
    tunnelUrl = data.tunnelUrl;
    renderChrome();
    void refreshTunnel();
  },
  onTunnel(url) {
    tunnelUrl = url;
    renderChrome();
    void refreshTunnel();
  },
  onTotal(value, flaggedCount) {
    total = value;
    flagged = flaggedCount;
    totalKnown = true;
    renderChrome();
  },
});
initSession({ onCleared: reload });
document.addEventListener('kera:flag-changed', (event) => {
  flagged = Math.max(0, flagged + (event.detail.flagged ? 1 : -1));
  renderChrome();
});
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
      if (!event.repeat && !byId('detail-card').hidden) {
        byId(event.key === 'r' ? 'replay' : 'copy-curl').click();
      }
      break;
    case 'a':
      toggleAdvanced();
      break;
    case 'Escape':
      closeInspector();
      break;
  }
});

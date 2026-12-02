import { api, byId, copyIconButton, element, mutation, notice } from './shared.js';

const format = (value) => value.toLocaleString('en-US');
let renderedKey;

export function renderSession(context, total) {
  const key = JSON.stringify([context, total]);
  if (key === renderedKey) return;
  renderedKey = key;
  const where = context.dataDir ? ` · ${context.dataDir}` : '';
  byId('session-count').textContent =
    `${format(total)} of ${format(context.maxStoredRequests)} kept${where}`;
  byId('session-limit').textContent =
    `Kera keeps the newest ${format(context.maxStoredRequests)} requests. ` +
    'Change it with --max-requests.';
  const local = byId('session-local');
  if (context.tunnelUrl && context.proxyAddress) {
    const address = `http://${context.proxyAddress}`;
    const line = element('div', undefined, 'session-address');
    line.append(
      element('code', address),
      copyIconButton('Copy local address', () => address),
    );
    local.replaceChildren(
      element('strong', 'Local address'),
      line,
      element('span', 'For curl and tools on this machine', 'muted small'),
    );
  } else {
    local.replaceChildren();
  }
}

function openSessionPanel() {
  byId('session-panel').hidden = false;
  byId('session-button').setAttribute('aria-expanded', 'true');
}

function closeSessionPanel({ restoreFocus = false } = {}) {
  byId('session-panel').hidden = true;
  byId('session-button').setAttribute('aria-expanded', 'false');
  if (restoreFocus) byId('session-button').focus();
}

export function initSession({ onCleared }) {
  const toggle = byId('session-button');
  const panel = byId('session-panel');
  toggle.addEventListener('click', () => {
    if (panel.hidden) openSessionPanel();
    else closeSessionPanel();
  });
  document.addEventListener(
    'keydown',
    (event) => {
      if (event.key !== 'Escape' || panel.hidden) return;
      event.preventDefault();
      closeSessionPanel({ restoreFocus: true });
    },
    true,
  );
  document.addEventListener('click', (event) => {
    if (!panel.hidden && !panel.contains(event.target) && !toggle.contains(event.target)) {
      closeSessionPanel();
    }
  });
  const clear = byId('session-clear');
  clear.addEventListener('click', async () => {
    if (!window.confirm('Delete all captures from the shared Kera database?')) return;
    clear.disabled = true;
    try {
      const { deletedCount } = await api(
        '/api/requests',
        mutation('DELETE', { confirm: true }, { 'X-Kera-Confirm': 'clear' }),
      );
      notice(
        'announcement',
        `Deleted ${deletedCount} ${deletedCount === 1 ? 'capture' : 'captures'}.`,
      );
      const shown = byId('announcement').textContent;
      setTimeout(() => {
        if (byId('announcement').textContent === shown) notice('announcement', '');
      }, 5000);
      onCleared();
    } catch (error) {
      notice('announcement', error.message, true);
    } finally {
      clear.disabled = false;
    }
  });
}

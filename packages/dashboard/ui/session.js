import { api, button, byId, copyIconButton, element, mutation, notice } from './shared.js';

const format = (value) => value.toLocaleString('en-US');
const names = { listen: 'Proxy', mcp: 'MCP server', ui: 'Dashboard' };
const stopMessages = {
  STOP_TIMEOUT: 'Kera asked it to stop, but it is still shutting down. Check kera status.',
  STOP_UNAVAILABLE: 'Kera could not reach that process. Check kera status.',
};
const stoppedMessage = 'Kera stopped. Start it again with kera listen or kera ui.';
let renderedKey;
let runtimeSupported = true;
let loadCount = 0;

export function renderSession(context, total, flagged) {
  const key = JSON.stringify([context, total, flagged]);
  if (key === renderedKey) return;
  renderedKey = key;
  const where = context.dataDir ? ` · ${context.dataDir}` : '';
  byId('session-count').textContent =
    `${format(total)} of ${format(context.maxStoredRequests)} kept${where}`;
  const flaggedLine = byId('session-flagged');
  flaggedLine.hidden = flagged === 0;
  flaggedLine.textContent = `${format(flagged)} flagged for your agent`;
  byId('session-limit').textContent =
    `Kera keeps the newest ${format(context.maxStoredRequests)} requests. ` +
    'Change it with --max-requests.';
}

function addressLine(url, copyLabel) {
  const line = element('div', undefined, 'running-address');
  line.append(element('code', url));
  if (copyLabel) line.append(copyIconButton(copyLabel, () => url));
  return line;
}

function runningRow(instance, refresh) {
  const name = names[instance.mode];
  const row = element('li', undefined, 'running-row');
  const head = element('div', undefined, 'running-head');
  const stop = button('Stop', async () => {
    const question =
      instance.mode === 'mcp'
        ? 'Stop the MCP server? Your editor loses its Kera tools until it restarts the server.'
        : instance.current
          ? 'Stop this Kera process? This page stops working.'
          : `Stop this Kera ${name.toLowerCase()}?`;
    if (!window.confirm(question)) return;
    stop.disabled = true;
    try {
      const result = await api(
        `/api/instances/${instance.pid}/stop`,
        mutation('POST', { confirm: true }, { 'X-Kera-Confirm': 'stop' }),
      );
      if (result.current) showStopped();
      else await refresh();
    } catch (error) {
      notice('announcement', stopMessages[error.result?.error?.code] ?? error.message, true);
      stop.disabled = false;
    }
  });
  stop.setAttribute('aria-label', `Stop ${name}`);
  head.append(element('strong', instance.current ? `${name} (this page)` : name), stop);
  row.append(head);
  if (instance.mode === 'listen') {
    row.append(
      addressLine(instance.proxyUrl, 'Copy local address'),
      element('span', 'Local address, for curl and tools on this machine', 'muted small'),
    );
    if (instance.dashboardUrl) {
      row.append(element('span', `Dashboard ${instance.dashboardUrl}`, 'muted small'));
    }
  } else {
    row.append(addressLine(instance.mode === 'mcp' ? instance.proxyUrl : instance.dashboardUrl));
  }
  return row;
}

function showStopped() {
  const panel = byId('session-panel');
  panel.removeAttribute('aria-labelledby');
  panel.setAttribute('aria-label', 'Session');
  panel.replaceChildren(element('p', stoppedMessage));
  notice('announcement', stoppedMessage);
}

async function loadInstances() {
  if (!runtimeSupported) return;
  const section = byId('session-running');
  const list = byId('running-list');
  const current = ++loadCount;
  if (list.childElementCount === 0) {
    section.hidden = false;
    list.replaceChildren(element('li', 'Checking…', 'muted small'));
  }
  try {
    const { instances } = await api('/api/instances');
    if (current !== loadCount) return;
    list.replaceChildren(...instances.map((instance) => runningRow(instance, loadInstances)));
    section.hidden = instances.length === 0;
  } catch (error) {
    if (current !== loadCount) return;
    if (error.result?.error?.code === 'NOT_FOUND') {
      runtimeSupported = false;
      section.hidden = true;
      return;
    }
    list.replaceChildren(element('li', 'Could not list running Kera processes.', 'muted small'));
  }
}

function openSessionPanel() {
  byId('session-panel').hidden = false;
  byId('session-button').setAttribute('aria-expanded', 'true');
  void loadInstances();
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

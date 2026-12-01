import {
  api,
  badge,
  button,
  byId,
  elapsed,
  element,
  mutation,
  notice,
  statusLabel,
} from './shared.js';

const filters = byId('filters');
const rows = byId('requests');
const clock = new Intl.DateTimeFormat(undefined, { timeStyle: 'medium' });
const providers = new Map(
  [...filters.elements.provider.options].map(({ value, label }) => [value, label]),
);
let currentRequests = [];

export function visibleRequests() {
  return currentRequests;
}

export function startStream(openInspector) {
  let listController;
  let refreshTimer;

  async function loadRequests() {
    listController?.abort();
    const controller = new AbortController();
    listController = controller;
    const params = new URLSearchParams();
    for (const [key, value] of new FormData(filters)) {
      if (value.trim()) params.set(key, value.trim());
    }
    try {
      const { requests, replayEnabled } = await api(`/api/requests?${params}`, {
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      currentRequests = requests;
      renderRows(requests, (id) => openInspector(id, replayEnabled));
      const filtered = [...params.keys()].some((key) => key !== 'limit');
      const empty = byId('empty');
      empty.hidden = requests.length !== 0;
      empty.querySelector('h2').textContent = filtered
        ? 'No matching requests'
        : 'No captured requests';
      empty.querySelector('p').textContent = filtered
        ? 'Try changing the filters.'
        : 'Send a request through the Kera proxy.';
      byId('request-count').textContent =
        `${requests.length} ${requests.length === 1 ? 'exchange' : 'exchanges'}`;
      notice('list-error', '');
    } catch (error) {
      if (!controller.signal.aborted) notice('list-error', error.message, true);
    }
  }

  filters.addEventListener('input', () => {
    listController?.abort();
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(loadRequests, 160);
  });
  filters.addEventListener('submit', (event) => {
    event.preventDefault();
    clearTimeout(refreshTimer);
    void loadRequests();
  });
  byId('clear').addEventListener('click', async () => {
    if (!window.confirm('Delete all captures from the shared Kera database?')) return;
    const clear = byId('clear');
    clear.disabled = true;
    try {
      const { deletedCount } = await api(
        '/api/requests',
        mutation(
          'DELETE',
          { confirm: true },
          {
            'X-Kera-Confirm': 'clear',
          },
        ),
      );
      notice(
        'announcement',
        `Deleted ${deletedCount} ${deletedCount === 1 ? 'capture' : 'captures'}.`,
      );
      void loadRequests();
    } catch (error) {
      notice('announcement', error.message, true);
    } finally {
      clear.disabled = false;
    }
  });

  const events = new EventSource('/api/events');
  events.addEventListener('ready', () => {
    connectionStatus(true);
    void loadRequests();
  });
  events.addEventListener('traffic', () => void loadRequests());
  events.addEventListener('error', () => connectionStatus(false));
  window.addEventListener('pagehide', (event) => {
    if (!event.persisted) events.close();
  });
  void loadRequests();
}

function connectionStatus(live) {
  const connection = byId('connection');
  connection.classList.toggle('live', live);
  connection.querySelector('span').textContent = live ? 'Live' : 'Reconnecting';
}

function renderRows(requests, open) {
  const focusedId = rows.contains(document.activeElement)
    ? document.activeElement.dataset.id
    : null;
  rows.replaceChildren(...requests.map((item) => requestRow(item, open)));
  if (focusedId) {
    [...rows.querySelectorAll('button')].find((node) => node.dataset.id === focusedId)?.focus();
  }
}

function statusTone(status) {
  if (status === null || status >= 500) return 'bad';
  if (status >= 400) return 'warn';
  if (status >= 200 && status < 300) return 'good';
  return '';
}

function requestRow(item, open) {
  const tr = element('tr');
  const path = button(item.path, () => open(item.id));
  path.dataset.id = item.id;
  path.title = item.path;
  const status = badge(statusLabel(item.responseStatus), statusTone(item.responseStatus));
  const provider = item.provider
    ? badge(
        providers.get(item.provider) ?? item.provider,
        providers.has(item.provider) ? item.provider : '',
      )
    : element('span', '—', 'muted');
  const captured = new Date(item.timestamp);
  const time = Number.isNaN(captured.valueOf()) ? '—' : clock.format(captured);
  const cells = [badge(item.method), path, status, provider, elapsed(item.durationMs), time].map(
    (child) => {
      const td = element('td');
      td.append(child);
      return td;
    },
  );
  cells[1].className = 'path';
  if (item.replayedFromId) {
    const lineage = badge(`Replay · ${item.replayedFromId.slice(0, 8)}`, 'replay');
    lineage.title = `Replayed from ${item.replayedFromId}`;
    cells[1].append(lineage);
  }
  if (item.hasError && item.responseStatus !== null) cells[2].append(' ', badge('Error', 'bad'));
  if (item.eventType) {
    const event = element('span', item.eventType, 'event-type');
    event.title = item.eventType;
    cells[3].append(event);
  }
  tr.append(...cells);
  tr.addEventListener('click', (event) => {
    if (event.target !== path) open(item.id);
  });
  return tr;
}

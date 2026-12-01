import {
  api,
  badge,
  button,
  byId,
  copyText,
  elapsed,
  element,
  mutation,
  notice,
  pressed,
  statusLabel,
} from './shared.js';
import { providerLabel, providers } from './providers.js';

const filters = byId('filters');
const rows = byId('requests');
const clock = new Intl.DateTimeFormat(undefined, { timeStyle: 'medium' });
let currentRequests = [];
let selected;

function rowButton(id) {
  return [...rows.querySelectorAll('button')].find((button) => button.dataset.id === id);
}

export function selectRequest(id) {
  selected = id;
  for (const button of rows.querySelectorAll('button')) {
    if (button.dataset.id === id) button.setAttribute('aria-current', 'true');
    else button.removeAttribute('aria-current');
  }
}

export function visibleRequests() {
  return currentRequests;
}

export function startStream(openInspector) {
  let listController;
  let refreshPending = false;
  let refreshTimer;
  let status = 'all';
  let replayEnabled = false;
  let paused = false;
  let queued = 0;
  let connected = false;
  let tunnelUrl;
  const scroll = rows.closest('.table-scroll');

  for (const [slug, [label]] of [...providers].sort(([, [a]], [, [b]]) => a.localeCompare(b))) {
    const option = element('option', label);
    option.value = slug;
    filters.elements.provider.append(option);
  }

  function open(id) {
    openInspector(id, replayEnabled);
  }

  function openLinkedCapture() {
    const id = new URLSearchParams(location.hash.slice(1)).get('request');
    if (id) open(id);
  }

  let initialLinkHandled = false;
  window.addEventListener('hashchange', openLinkedCapture);

  function refreshFromStream() {
    if (paused) return;
    // Keep the current snapshot moving under sustained traffic, then fetch the latest one.
    if (listController) refreshPending = true;
    else void loadRequests({ fromStream: true });
  }

  async function loadRequests({ fromStream = false } = {}) {
    listController?.abort();
    const controller = new AbortController();
    listController = controller;
    refreshPending = false;
    const params = new URLSearchParams();
    for (const [key, value] of new FormData(filters)) {
      if (value.trim()) params.set(key, value.trim());
    }
    if (status === 'replays') params.set('replays', 'true');
    else if (status !== 'all') params.set('status', status);
    try {
      const result = await api(`/api/requests?${params}`, {
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      if (fromStream && paused) return;
      const { requests } = result;
      replayEnabled = result.replayEnabled;
      currentRequests = requests;
      const follow = fromStream && byId('auto-scroll').checked;
      const top = scroll.getBoundingClientRect().top;
      const anchor =
        !follow && scroll.scrollTop > 0
          ? [...rows.rows].find((row) => row.getBoundingClientRect().bottom > top)
          : undefined;
      const anchorTop = anchor?.getBoundingClientRect().top;
      renderRows(requests, open);
      const sameRow = anchor && rowButton(anchor.dataset.id)?.closest('tr');
      if (follow) scroll.scrollTop = 0;
      else if (sameRow && anchorTop !== undefined) {
        scroll.scrollTop += sameRow.getBoundingClientRect().top - anchorTop;
      }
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
      if (!initialLinkHandled) {
        initialLinkHandled = true;
        openLinkedCapture();
      }
    } catch (error) {
      if (!controller.signal.aborted) notice('list-error', error.message, true);
    } finally {
      if (listController === controller) {
        listController = undefined;
        if (refreshPending) refreshFromStream();
      }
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
  const quickFilters = byId('quick-filters');
  quickFilters.addEventListener('click', (event) => {
    const control = event.target.closest('button[data-filter]');
    if (!control) return;
    status = control.dataset.filter;
    pressed(quickFilters, control);
    clearTimeout(refreshTimer);
    void loadRequests();
  });
  byId('pause').addEventListener('click', () => {
    paused = !paused;
    byId('pause-label').textContent = paused ? 'Resume' : 'Pause';
    connectionStatus(connected, paused);
    if (!paused) {
      queued = 0;
      updateQueue();
      refreshFromStream();
    }
  });
  byId('auto-scroll').addEventListener('change', (event) => {
    if (event.target.checked && !paused) scroll.scrollTop = 0;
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
  events.addEventListener('ready', (event) => {
    connected = true;
    connectionStatus(connected, paused);
    setTunnel(JSON.parse(event.data).tunnelUrl);
    refreshFromStream();
  });
  events.addEventListener('traffic', (event) => {
    if (!paused) {
      refreshFromStream();
      return;
    }
    const { captures, replays } = JSON.parse(event.data);
    queued += captures.length + replays.length;
    updateQueue();
  });
  events.addEventListener('tunnel', (event) => setTunnel(JSON.parse(event.data).url));
  events.addEventListener('error', () => {
    connected = false;
    connectionStatus(connected, paused);
    setTunnel(null);
  });
  window.addEventListener('pagehide', (event) => {
    if (!event.persisted) events.close();
  });
  byId('tunnel').addEventListener('click', async () => {
    try {
      if (tunnelUrl) await copyText(byId('tunnel'), tunnelUrl, () => tunnelUrl);
    } catch {
      notice('announcement', 'Clipboard access failed. The tunnel URL is in the toolbar.', true);
    }
  });
  refreshFromStream();

  function setTunnel(url) {
    tunnelUrl = url;
    const control = byId('tunnel');
    control.hidden = !url;
    control.textContent = url ?? '';
    control.title = url ? `Copy tunnel URL: ${url}` : '';
  }

  function updateQueue() {
    const badge = byId('queue');
    badge.hidden = !paused || queued === 0;
    badge.textContent = `${queued} queued`;
  }

  return {
    step(direction) {
      if (!currentRequests.length) return;
      const current = currentRequests.findIndex(({ id }) => id === selected);
      const index =
        current < 0 ? 0 : Math.min(Math.max(current + direction, 0), currentRequests.length - 1);
      const { id } = currentRequests[index];
      open(id);
      const target = rowButton(id);
      target?.focus({ preventScroll: true });
      target?.scrollIntoView({ block: 'nearest' });
    },
  };
}

function connectionStatus(live, paused) {
  const connection = byId('connection');
  connection.classList.toggle('live', live && !paused);
  connection.querySelector('span').textContent = paused ? 'Paused' : live ? 'Live' : 'Reconnecting';
}

function renderRows(requests, open) {
  const focusedId = rows.contains(document.activeElement)
    ? document.activeElement.dataset.id
    : null;
  rows.replaceChildren(...requests.map((item) => requestRow(item, open)));
  selectRequest(selected);
  if (focusedId) rowButton(focusedId)?.focus({ preventScroll: true });
}

function statusTone(status) {
  if (status === null || status >= 500) return 'bad';
  if (status >= 400) return 'warn';
  if (status >= 200 && status < 300) return 'good';
  return '';
}

function requestRow(item, open) {
  const tr = element('tr');
  tr.dataset.id = item.id;
  const path = button(item.path, () => open(item.id));
  path.dataset.id = item.id;
  path.title = item.path;
  const status = badge(statusLabel(item.responseStatus), statusTone(item.responseStatus));
  const provider = providerLabel(item.provider);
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
  cells[4].className = cells[5].className = 'numeric';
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

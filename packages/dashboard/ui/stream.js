import { icon } from './icons.js';
import { providers } from './providers.js';
import { buildList, mergeRequests, olderThanPage } from './request-list-model.js';
import { api, byId, element, notice, statusLabel } from './shared.js';

const PAGE_SIZE = 1000;
const filters = byId('filters');
const list = byId('request-list');
const clock = new Intl.DateTimeFormat(undefined, {
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});
const groupTitles = { attention: 'Needs attention', working: 'Working' };
let loaded = [];
let selected;

export function selectRequest(id) {
  selected = id;
  applySelection();
}

export function visibleRequests() {
  return loaded;
}

function applySelection() {
  for (const item of list.querySelectorAll('.request-item')) {
    const row = item.querySelector('.request-row');
    if (selected !== undefined && item.dataset.ids.split(' ').includes(selected)) {
      row.setAttribute('aria-current', 'true');
    } else {
      row.removeAttribute('aria-current');
    }
  }
}

export function startStream(openInspector, { onReady, onTunnel, onTotal, onConnection }) {
  let listController;
  let refreshPending = false;
  let refreshTimer;
  let replayEnabled = false;
  let paused = false;
  let queued = 0;
  let hasMore = false;
  let loadingOlder = false;
  let generation = 0;
  let total = 0;
  const view = { tab: 'all', provider: '', statusFamily: 'all', replaysOnly: false };

  const providerSelect = byId('filter-provider');
  for (const [slug, [label]] of [...providers].sort(([, [a]], [, [b]]) => a.localeCompare(b))) {
    const option = element('option', label);
    option.value = slug;
    providerSelect.append(option);
  }
  byId('filter-button').prepend(icon('filter', 16));
  filters.querySelector('.search').prepend(icon('search', 18));
  byId('load-older').prepend(icon('chevron-down', 16));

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

  function pageParams(before) {
    const params = new URLSearchParams({ limit: String(PAGE_SIZE) });
    const search = new FormData(filters).get('search')?.trim();
    if (search) params.set('search', search);
    if (before) {
      params.set('before_timestamp', String(before.timestamp));
      params.set('before_id', before.id);
    }
    return params;
  }

  async function loadRequests({ fromStream = false, reset = false } = {}) {
    listController?.abort();
    const controller = new AbortController();
    listController = controller;
    refreshPending = false;
    if (reset) generation += 1;
    try {
      const result = await api(`/api/requests?${pageParams()}`, { signal: controller.signal });
      if (controller.signal.aborted) return;
      if (fromStream && paused) return;
      replayEnabled = result.replayEnabled;
      total = result.total;
      onTotal(total, result.flagged);
      const fresh = result.requests;
      // A full newest page keeps the older pages already loaded; a short one is the whole store.
      const older = reset || fresh.length < PAGE_SIZE ? [] : olderThanPage(loaded, fresh);
      hasMore = older.length > 0 ? hasMore : fresh.length === PAGE_SIZE;
      loaded = mergeRequests(older, fresh);
      settlePaging();
      render({ follow: fromStream && byId('auto-scroll').checked });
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

  // Without a search the stored total is exact: rows past it were pruned, and nothing older
  // remains once everything is loaded. A search only knows whether its last page was full.
  function settlePaging() {
    if (filters.elements.search.value.trim() !== '') return;
    loaded = loaded.slice(0, total);
    hasMore = loaded.length < total;
  }

  async function loadOlder() {
    const last = loaded.at(-1);
    if (loadingOlder || !hasMore || !last) return;
    loadingOlder = true;
    const started = generation;
    try {
      const result = await api(`/api/requests?${pageParams(last)}`);
      if (started !== generation) return;
      hasMore = result.requests.length === PAGE_SIZE;
      loaded = mergeRequests(loaded, result.requests);
      total = result.total;
      settlePaging();
      render({ follow: false });
    } catch (error) {
      notice('list-error', error.message, true);
    } finally {
      loadingOlder = false;
    }
  }

  function render({ follow }) {
    const focused = list.contains(document.activeElement) ? document.activeElement : null;
    const focusedKey = focused && [focused.className, focused.dataset.id];
    const top = list.getBoundingClientRect().top;
    const anchor =
      !follow && list.scrollTop > 0
        ? [...list.querySelectorAll('.request-row')].find(
            (row) => row.getBoundingClientRect().bottom > top,
          )
        : undefined;
    const anchorTop = anchor?.getBoundingClientRect().top;

    // The model counts "+" from the stored total; with a search the stored total is not the match
    // count, so the last page's fullness decides whether more exists.
    const model = buildList(loaded, {
      ...view,
      total: hasMore ? loaded.length + 1 : loaded.length,
    });
    const groups = [];
    for (const [group, entries] of [
      ['attention', model.attention],
      ['working', model.working],
    ]) {
      if (entries.length === 0) continue;
      const section = element('section');
      section.dataset.group = group;
      section.append(element('h2', groupTitles[group]), ...entries.map(entryRow));
      groups.push(section);
    }
    list.replaceChildren(...groups);
    applySelection();

    for (const tab of document.querySelectorAll('.request-tabs [role=tab]')) {
      tab.querySelector('.count').textContent = model.counts[tab.dataset.tab];
    }
    byId('request-count').textContent = total.toLocaleString('en-US');
    byId('load-older').hidden = !hasMore;
    const empty = byId('empty');
    empty.hidden = groups.length !== 0;
    const filtered = loaded.length > 0 || filters.elements.search.value.trim() !== '' || hasMore;
    empty.querySelector('h2').textContent = filtered
      ? 'No matching requests'
      : 'No captured requests';
    empty.querySelector('p').textContent = filtered
      ? 'Try changing the filters.'
      : 'Send a request through the Kera proxy.';

    if (focusedKey) {
      const [className, id] = focusedKey;
      [...list.querySelectorAll(`.${className.split(' ')[0]}`)]
        .find((node) => node.dataset.id === id)
        ?.focus({ preventScroll: true });
    }
    if (follow) list.scrollTop = 0;
    else {
      const sameRow =
        anchor &&
        [...list.querySelectorAll('.request-row')].find(
          (row) => row.dataset.id === anchor.dataset.id,
        );
      if (sameRow && anchorTop !== undefined) {
        list.scrollTop += sameRow.getBoundingClientRect().top - anchorTop;
      }
    }
  }

  function entryRow(entry) {
    const item = element('div', undefined, 'request-item');
    item.dataset.ids = [entry.item.id, ...entry.replays.map(({ id }) => id)].join(' ');
    const row = element('button', undefined, 'request-row');
    row.type = 'button';
    row.dataset.id = entry.item.id;
    const mark = element('span', undefined, 'mark');
    mark.dataset.mark = entry.mark;
    mark.setAttribute('aria-hidden', 'true');
    const name = element('span', entry.name.text, entry.name.mono ? 'name mono' : 'name');
    name.title = entry.name.text;
    const code = element('span', String(statusLabel(entry.latest.responseStatus)), 'code');
    code.dataset.mark = entry.mark;
    const captured = new Date(entry.item.timestamp);
    const time = element(
      'span',
      Number.isNaN(captured.valueOf()) ? '—' : clock.format(captured),
      'time',
    );
    row.append(mark, name, code, time);
    row.addEventListener('click', () => {
      open(entry.item.id);
    });
    item.append(row);
    if (entry.note) {
      const note = element('button', entry.note, 'replay-note');
      note.type = 'button';
      note.dataset.id = entry.latest.id;
      note.addEventListener('click', () => {
        open(entry.latest.id);
      });
      item.append(note);
    } else if (entry.replayOf) {
      item.append(element('span', `Replay of ${entry.replayOf}`, 'replay-note replay-of'));
    }
    return item;
  }

  filters.addEventListener('input', (event) => {
    if (event.target.name !== 'search') return;
    listController?.abort();
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
      void loadRequests({ reset: true });
    }, 160);
  });
  filters.addEventListener('submit', (event) => {
    event.preventDefault();
    clearTimeout(refreshTimer);
    void loadRequests({ reset: true });
  });

  const tabs = document.querySelector('.request-tabs');
  const tabButtons = [...tabs.querySelectorAll('[role=tab]')];
  function selectTab(tab) {
    view.tab = tab.dataset.tab;
    for (const other of tabButtons) {
      other.setAttribute('aria-selected', String(other === tab));
      other.tabIndex = other === tab ? 0 : -1;
    }
    render({ follow: false });
  }
  tabs.addEventListener('click', (event) => {
    const tab = event.target.closest('[role=tab]');
    if (tab) selectTab(tab);
  });
  tabs.addEventListener('keydown', (event) => {
    const current = tabButtons.indexOf(event.target.closest('[role=tab]'));
    if (current < 0) return;
    const target = {
      ArrowRight: (current + 1) % tabButtons.length,
      ArrowLeft: (current + tabButtons.length - 1) % tabButtons.length,
      Home: 0,
      End: tabButtons.length - 1,
    }[event.key];
    if (target === undefined) return;
    event.preventDefault();
    selectTab(tabButtons[target]);
    tabButtons[target].focus();
  });

  const menu = byId('filter-menu');
  const menuButton = byId('filter-button');
  function setMenu(openMenu, { restoreFocus = false } = {}) {
    menu.hidden = !openMenu;
    menuButton.setAttribute('aria-expanded', String(openMenu));
    if (!openMenu && restoreFocus) menuButton.focus();
  }
  menuButton.addEventListener('click', () => {
    setMenu(menu.hidden);
  });
  document.addEventListener(
    'keydown',
    (event) => {
      if (event.key !== 'Escape' || menu.hidden) return;
      event.preventDefault();
      setMenu(false, { restoreFocus: true });
    },
    true,
  );
  document.addEventListener('click', (event) => {
    if (!menu.hidden && !menu.contains(event.target) && !menuButton.contains(event.target)) {
      setMenu(false);
    }
  });
  menu.addEventListener('change', (event) => {
    if (event.target === providerSelect) view.provider = providerSelect.value;
    else if (event.target.name === 'status-family') view.statusFamily = event.target.value;
    else if (event.target === byId('replays-only')) view.replaysOnly = event.target.checked;
    else return;
    render({ follow: false });
  });

  const liveToggle = byId('live-toggle');
  function renderLiveToggle() {
    liveToggle.replaceChildren(
      icon(paused ? 'play' : 'pause', 16),
      element('span', paused ? `Paused · ${queued} new` : 'Live', 'live-label'),
    );
    liveToggle.setAttribute(
      'aria-label',
      paused ? `Paused, ${queued} new. Resume live updates` : 'Live. Pause updates',
    );
    liveToggle.title = paused ? 'Resume live updates' : 'Pause live updates';
  }
  liveToggle.addEventListener('click', () => {
    paused = !paused;
    queued = 0;
    renderLiveToggle();
    if (!paused) refreshFromStream();
  });
  renderLiveToggle();

  byId('auto-scroll').addEventListener('change', (event) => {
    if (event.target.checked && !paused) list.scrollTop = 0;
  });
  const listToggle = byId('list-toggle');
  listToggle.addEventListener('click', () => {
    const stream = listToggle.closest('.stream');
    const collapsed = stream.toggleAttribute('data-collapsed');
    listToggle.setAttribute('aria-expanded', String(!collapsed));
    listToggle.textContent = collapsed ? 'Show list' : 'Hide list';
  });
  byId('load-older').addEventListener('click', () => {
    void loadOlder();
  });
  list.addEventListener('scroll', () => {
    if (list.scrollTop + list.clientHeight >= list.scrollHeight - 48) void loadOlder();
  });

  const events = new EventSource('/api/events');
  events.addEventListener('ready', (event) => {
    onConnection(true);
    onReady(JSON.parse(event.data));
    refreshFromStream();
  });
  events.addEventListener('traffic', (event) => {
    if (!paused) {
      refreshFromStream();
      return;
    }
    const { captures, replays } = JSON.parse(event.data);
    queued += captures.length + replays.length;
    renderLiveToggle();
  });
  events.addEventListener('tunnel', (event) => {
    onTunnel(JSON.parse(event.data).url);
  });
  events.addEventListener('error', () => {
    onConnection(false);
    onTunnel(null);
  });
  window.addEventListener('pagehide', (event) => {
    if (!event.persisted) events.close();
  });
  refreshFromStream();

  return {
    reload() {
      void loadRequests({ reset: true });
    },
    step(direction) {
      const rows = [...list.querySelectorAll('.request-row')];
      if (rows.length === 0) return;
      const current = rows.findIndex((row) => row.getAttribute('aria-current') === 'true');
      const index = current < 0 ? 0 : Math.min(Math.max(current + direction, 0), rows.length - 1);
      const target = rows[index];
      open(target.dataset.id);
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: 'nearest' });
    },
  };
}

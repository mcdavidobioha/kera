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
import { openDiff } from './diff.js';

const inspector = byId('inspector');
const replayEditor = byId('replay-editor');
const tabs = [...inspector.querySelectorAll('[role="tab"]')];
const content = byId('inspect-content');

let replayEnabled = false;
let selectedId;
let inspection;
let replaying = false;
let detailController;

const capturePath = (id) => `/api/requests/${encodeURIComponent(id)}`;

function resetEditor() {
  replayEditor.reset();
  replayEditor.hidden = true;
  byId('body-editor').hidden = true;
  byId('edit').setAttribute('aria-expanded', 'false');
}

export function openInspector(id, canReplay = replayEnabled) {
  replayEnabled = canReplay;
  selectedId = id;
  inspection = undefined;
  byId('inspect-title').textContent = 'Exchange';
  byId('inspect-meta').textContent = id;
  byId('inspect-tools').hidden = true;
  byId('inspect-view').hidden = true;
  byId('raw').checked = false;
  selectTab(tabs[0]);
  resetEditor();
  byId('replay-result').hidden = true;
  byId('replay-result').replaceChildren();
  if (!inspector.open) inspector.showModal();
  void loadInspection();
}

async function loadInspection() {
  detailController?.abort();
  const controller = new AbortController();
  detailController = controller;
  const raw = byId('raw').checked;
  notice('inspect-message', 'Loading exchange…');
  content.replaceChildren();
  byId('view-badge').textContent = 'Loading…';
  try {
    const { request } = await api(`${capturePath(selectedId)}${raw ? '?raw=true' : ''}`, {
      signal: controller.signal,
    });
    if (controller.signal.aborted) return;
    inspection = request;
    byId('inspect-title').textContent = `${request.method} ${request.path}`;
    byId('inspect-meta').textContent =
      `${selectedId} · ${statusLabel(request.responseStatus)} · ${elapsed(request.durationMs)}`;
    byId('inspect-view').hidden = false;
    byId('inspect-tools').hidden = false;
    byId('view-original').hidden = request.replayedFromId === null;
    const view = byId('view-badge');
    view.textContent = [request.mode, request.redacted ? 'redacted' : 'unredacted'].join(' · ');
    view.className = `badge ${request.redacted ? 'good' : 'warn'}`;
    updateReplayControls();
    selectTab(tabs.find((tab) => tab.getAttribute('aria-selected') === 'true'));
    notice('inspect-message', '');
  } catch (error) {
    if (controller.signal.aborted) return;
    inspection = undefined;
    byId('inspect-tools').hidden = true;
    byId('inspect-view').hidden = true;
    notice('inspect-message', error.message, true);
  }
}

inspector.addEventListener('close', () => {
  detailController?.abort();
  inspection = undefined;
  content.replaceChildren();
  resetEditor();
});
byId('raw').addEventListener('change', () => void loadInspection());
byId('view-original').addEventListener('click', () => openInspector(inspection.replayedFromId));

function selectTab(tab) {
  for (const candidate of tabs) {
    candidate.setAttribute('aria-selected', String(candidate === tab));
    candidate.tabIndex = candidate === tab ? 0 : -1;
  }
  content.setAttribute('aria-labelledby', tab.id);
  if (inspection) renderInspection(tab.id, inspection);
}

for (const tab of tabs) {
  tab.addEventListener('click', () => selectTab(tab));
  tab.addEventListener('keydown', (event) => {
    const index = tabs.indexOf(tab);
    const keys = {
      ArrowLeft: (index + tabs.length - 1) % tabs.length,
      ArrowRight: (index + 1) % tabs.length,
      Home: 0,
      End: tabs.length - 1,
    };
    if (!Object.hasOwn(keys, event.key)) return;
    event.preventDefault();
    const next = tabs[keys[event.key]];
    selectTab(next);
    next.focus();
  });
}

function section(title, ...children) {
  const container = element('section', undefined, 'detail');
  container.append(element('h3', title), ...children);
  return container;
}

function pairs(entries) {
  if (!entries.length) return element('p', 'None captured.', 'muted');
  const list = element('dl', undefined, 'pairs');
  for (const [key, values] of entries) {
    const value = element('dd');
    for (const entry of Array.isArray(values) ? values : [values]) {
      const row = element('span');
      row.append(entry === '[REDACTED]' ? badge('Redacted', 'warn') : String(entry));
      value.append(row);
    }
    list.append(element('dt', key), value);
  }
  return list;
}

function bodyText(body) {
  switch (body?.format) {
    case 'json':
      return JSON.stringify(body.value, null, 2);
    case 'text': {
      try {
        return byId('raw').checked ? body.value : JSON.stringify(JSON.parse(body.value), null, 2);
      } catch {
        return body.value;
      }
    }
    case 'json-preview':
    case 'base64':
      return body.value;
    default:
      return undefined;
  }
}

function bodyDetail(title, body, size) {
  const value =
    bodyText(body) ??
    (body?.format === 'omitted'
      ? body.reason
      : body?.format === 'html-summary'
        ? [body.title, body.text].filter(Boolean).join('\n\n')
        : 'No body captured.');
  return section(
    `${title} · ${size} bytes${body ? ` · ${body.format}` : ''}`,
    element('pre', value, 'code'),
  );
}

function renderInspection(tab, request) {
  let sections;
  switch (tab) {
    case 'tab-query':
      sections = [section('Query parameters', pairs([...new URLSearchParams(request.rawQuery)]))];
      break;
    case 'tab-body':
      sections = [
        bodyDetail('Request', request.requestBody, request.requestBodySize),
        bodyDetail('Response', request.responseBody, request.responseBodySize),
      ];
      break;
    case 'tab-timing':
      sections = [
        section(
          'Exchange details',
          pairs([
            ['Captured', new Date(request.timestamp).toLocaleString()],
            ['Duration', elapsed(request.durationMs)],
            ['Upstream status', statusLabel(request.responseStatus)],
            ['Error', request.errorMessage ?? '—'],
            ['Replayed from', request.replayedFromId ?? '—'],
            [
              'Capture truncated',
              request.requestBodyTruncated || request.responseBodyTruncated ? 'Yes' : 'No',
            ],
          ]),
        ),
      ];
      break;
    default:
      sections = [
        section('Request headers', pairs(Object.entries(request.requestHeaders))),
        section('Response headers', pairs(Object.entries(request.responseHeaders ?? {}))),
      ];
  }
  if (request.truncations.length) {
    const fields = request.truncations.map(({ field }) => field).join(', ');
    sections.push(element('p', `Shortened for display: ${fields}`, 'notice warning small'));
  }
  content.replaceChildren(...sections);
}

function updateReplayControls() {
  byId('replay').disabled = !replayEnabled || replaying;
  byId('edit').disabled = !replayEnabled || replaying;
  byId('submit-replay').disabled = !replayEnabled || replaying;
  byId('replay-target').hidden = replayEnabled;
  const body = inspection?.requestBody;
  byId('copy-preview').disabled = !body || !['json', 'json-preview', 'text'].includes(body.format);
}

byId('edit').addEventListener('click', () => {
  replayEditor.hidden = !replayEditor.hidden;
  byId('edit').setAttribute('aria-expanded', String(!replayEditor.hidden));
});
byId('body-mode').addEventListener('change', (event) => {
  byId('body-editor').hidden = event.target.value !== 'replace';
});
byId('copy-preview').addEventListener('click', () => {
  byId('override-body').value = bodyText(inspection?.requestBody) ?? '';
});
byId('replay').addEventListener('click', () => void replay({}));
replayEditor.addEventListener('submit', (event) => {
  event.preventDefault();
  const options = {};
  const mode = byId('body-mode').value;
  if (mode === 'replace') options.overrideBody = byId('override-body').value;
  if (mode === 'remove') options.overrideBody = null;
  const headers = byId('override-headers').value.trim();
  if (headers) {
    try {
      const parsed = JSON.parse(headers);
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error();
      options.overrideHeaders = parsed;
    } catch {
      notice('replay-result', 'Header overrides must be a JSON object.', true);
      return;
    }
  }
  void replay(options);
});

async function replay(options) {
  if (replaying || !replayEnabled) return;
  const original = selectedId;
  replaying = true;
  updateReplayControls();
  notice('replay-result', 'Waiting for upstream response…');
  try {
    const result = await api(`${capturePath(original)}/replay`, mutation('POST', options));
    showReplay(result, original);
  } catch (error) {
    showReplay(error.result ?? { error: { message: error.message } }, original);
  } finally {
    replaying = false;
    updateReplayControls();
  }
}

function showReplay(result, original) {
  const stillInspecting = inspector.open && selectedId === original;
  const outcome = result.ok
    ? `Replay recorded · upstream ${result.responseStatus} · ${elapsed(result.durationMs)}`
    : result.error.message;
  if (!stillInspecting) {
    notice(
      'announcement',
      [outcome, ...(result.warnings ?? []).map(({ message }) => message)].join(' '),
      !result.ok,
    );
    return;
  }
  notice('replay-result', outcome, !result.ok);
  const panel = byId('replay-result');
  for (const warning of result.warnings ?? [])
    panel.append(element('p', warning.message, 'warning'));
  if (result.id) {
    const actions = element('div', undefined, 'actions');
    actions.append(
      button('Open replay', () => openInspector(result.id)),
      button('Compare original & replay', () => openDiff(original, result.id)),
    );
    panel.append(actions);
  }
}

byId('compare-selected').addEventListener('click', () => {
  const original = inspection.replayedFromId;
  openDiff(original ?? selectedId, original ? selectedId : '');
});

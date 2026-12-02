import {
  api,
  badge,
  button,
  byId,
  copyButton,
  copyText,
  elapsed,
  element,
  mutation,
  notice,
  statusLabel,
} from './shared.js';
import { openDiff } from './diff.js';
import { icon } from './icons.js';
import { agentPrompt } from './agent-prompt.js';
import { outcomeCopy } from './outcome-copy.js';
import { providers } from './providers.js';
import { outcome } from './request-list-model.js';
import { selectRequest } from './stream.js';

const inspector = byId('inspector');
const replayEditor = byId('replay-editor');
const editDrawer = byId('edit-drawer');
const tabs = [...inspector.querySelectorAll('[role="tab"]')];
const content = byId('inspect-content');

let replayEnabled = false;
let selectedId;
let inspection;
let replaying = false;
let detailController;
let targetUrl = null;
const detailCard = byId('detail-card');
const clock = new Intl.DateTimeFormat(undefined, { timeStyle: 'medium', hour12: false });

export function setInspectorTarget(url) {
  targetUrl = url;
}

function targetHost() {
  try {
    return new URL(targetUrl).host;
  } catch {
    return null;
  }
}

function shortAgent(headers) {
  const value = [headers['user-agent']].flat()[0];
  return value ? value.split(/[/\s]/)[0] || 'unknown' : 'unknown';
}

function journeyStep(name, label, title, detail, tone) {
  const step = element('li', undefined, 'step');
  step.dataset.step = name;
  if (tone) step.dataset.tone = tone;
  step.append(element('span', label, 'step-label'), element('strong', title));
  if (detail)
    step.append(element('span', detail, name === 'result' ? 'error-line' : 'step-detail'));
  return step;
}

function renderCard(request) {
  const kind = outcome(request);
  const host = targetHost();
  const copy = outcomeCopy(kind, { status: request.responseStatus, target: host });
  const identity = byId('detail-identity');
  identity.querySelector('.method').textContent = request.method;
  identity.querySelector('.path').textContent = request.path;
  const captured = new Date(request.timestamp);
  const meta = identity.querySelector('.meta');
  meta.textContent = [
    Number.isNaN(captured.valueOf()) ? '—' : clock.format(captured),
    elapsed(request.durationMs),
    `ID ${request.id.slice(0, 8)}`,
  ].join(' · ');
  meta.title = request.id;
  const replayOf = byId('replay-of');
  replayOf.hidden = request.replayedFromId === null;
  replayOf.textContent = `Replay of ${request.replayedFromId?.slice(0, 8) ?? ''}`;
  byId('detail-headline').textContent = copy.headline;
  byId('detail-guidance').textContent = copy.guidance;
  const [providerName] = providers.get(request.provider) ?? [];
  byId('journey').replaceChildren(
    journeyStep(
      'sent',
      '1 · Sent by',
      providerName ?? 'A client',
      providerName ? (request.eventType ?? '') : shortAgent(request.requestHeaders),
    ),
    journeyStep('caught', '2 · Caught by', 'Kera', 'Saved, secrets hidden'),
    journeyStep(
      'handled',
      '3 · Handled by',
      'Your app',
      kind === 'no-response'
        ? `${host ?? 'your app'} · no answer`
        : `${host ?? 'your app'} · ${elapsed(request.durationMs)}`,
    ),
    journeyStep('result', '4 · Result', copy.result, request.failureHint?.errorLine, copy.tone),
  );
  byId('agent-panel').querySelector('pre').textContent = agentPrompt(request);
}

const capturePath = (id) => `/api/requests/${encodeURIComponent(id)}`;

function resetEditor() {
  replayEditor.reset();
  byId('body-editor').hidden = true;
  notice('editor-message', '');
}

export function openInspector(id, canReplay = replayEnabled) {
  if (!inspector.hidden && selectedId === id) return;
  replayEnabled = canReplay;
  selectedId = id;
  selectRequest(id);
  inspection = undefined;
  detailCard.hidden = true;
  byId('inspect-view').hidden = true;
  byId('raw').checked = false;
  selectTab(tabs[0]);
  resetEditor();
  byId('replay-result').hidden = true;
  byId('replay-result').replaceChildren();
  inspector.hidden = false;
  void loadInspection();
}

export function closeInspector() {
  if (inspector.hidden) return;
  detailController?.abort();
  inspection = undefined;
  inspector.hidden = true;
  selectRequest(undefined);
}

byId('close-inspector').addEventListener('click', closeInspector);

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
    renderCard(request);
    byId('inspect-view').hidden = false;
    detailCard.hidden = false;
    const view = byId('view-badge');
    view.textContent = [request.mode, request.redacted ? 'redacted' : 'unredacted'].join(' · ');
    view.className = `badge ${request.redacted ? '' : 'warn'}`;
    updateReplayControls();
    selectTab(tabs.find((tab) => tab.getAttribute('aria-selected') === 'true'));
    notice('inspect-message', '');
  } catch (error) {
    if (controller.signal.aborted) return;
    inspection = undefined;
    detailCard.hidden = true;
    byId('inspect-view').hidden = true;
    notice('inspect-message', error.message, true);
  }
}

editDrawer.addEventListener('close', resetEditor);
byId('raw').addEventListener('change', () => void loadInspection());
byId('replay-of').addEventListener('click', () => openInspector(inspection.replayedFromId));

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

function section(title, child, action) {
  const container = element('section', undefined, 'detail');
  const heading = element('div', undefined, 'detail-heading');
  heading.append(element('h3', title));
  if (action) heading.append(action);
  container.append(heading, child);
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

function bodyDetail(title, body, size, copyLabel) {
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
    body && body.format !== 'omitted' ? copyButton(copyLabel, value) : undefined,
  );
}

function headerDetail(title, headers) {
  return section(
    title,
    pairs(Object.entries(headers)),
    copyButton('Copy headers', JSON.stringify(headers, null, 2)),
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
        bodyDetail('Request payload', request.requestBody, request.requestBodySize, 'Copy payload'),
      ];
      break;
    case 'tab-response':
      sections = [
        headerDetail('Response headers', request.responseHeaders ?? {}),
        bodyDetail(
          `Upstream response · ${statusLabel(request.responseStatus)}`,
          request.responseBody,
          request.responseBodySize,
          'Copy response body',
        ),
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
      sections = [headerDetail('Request headers', request.requestHeaders)];
  }
  if (request.truncations.length) {
    const fields = request.truncations.map(({ field }) => field).join(', ');
    sections.push(element('p', `Shortened for display: ${fields}`, 'notice warning small'));
  }
  content.replaceChildren(...sections);
}

function updateReplayControls() {
  byId('replay').disabled = !replayEnabled || replaying;
  byId('edit-replay').disabled = !replayEnabled || replaying;
  byId('submit-replay').disabled = !replayEnabled || replaying;
  for (const id of ['replay', 'edit-replay']) {
    byId(id).title = replayEnabled ? '' : 'Set a target with --target to enable replay.';
  }
  const body = inspection?.requestBody;
  byId('copy-preview').disabled = !body || !['json', 'json-preview', 'text'].includes(body.format);
}

byId('edit-replay').addEventListener('click', () => {
  editDrawer.showModal();
});
byId('copy-path').append(icon('copy', 16));
byId('copy-path').setAttribute('aria-label', 'Copy path');
byId('copy-path').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(inspection.path);
  } catch {
    notice('inspect-message', 'Clipboard access failed. Copy the displayed value manually.', true);
  }
});
byId('ask-agent').addEventListener('click', () => {
  const panel = byId('agent-panel');
  panel.hidden = !panel.hidden;
  byId('ask-agent').setAttribute('aria-expanded', String(!panel.hidden));
});
byId('agent-copy').addEventListener('click', async () => {
  try {
    await copyText(byId('agent-copy'), agentPrompt(inspection), () => 'Copy');
  } catch {
    notice('inspect-message', 'Clipboard access failed. Copy the displayed prompt manually.', true);
  }
});
byId('copy-curl').addEventListener('click', async () => {
  const id = selectedId;
  try {
    const { command, bodyOmitted } = await api(`${capturePath(id)}/curl`);
    await copyText(byId('copy-curl'), command, () => 'Copy as curl');
    if (bodyOmitted)
      notice('inspect-message', 'Copied curl with the incomplete or unsupported body omitted.');
  } catch (error) {
    notice('inspect-message', error.message, true);
  }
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
      notice('editor-message', 'Header overrides must be a JSON object.', true);
      return;
    }
  }
  editDrawer.close();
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
  const stillInspecting = !inspector.hidden && selectedId === original;
  const outcome = result.ok
    ? `Replay recorded · upstream ${result.responseStatus} · ${elapsed(result.durationMs)}`
    : result.error.message;
  const panelId = stillInspecting ? 'replay-result' : 'announcement';
  notice(panelId, outcome, !result.ok);
  const panel = byId(panelId);
  for (const warning of result.warnings ?? [])
    panel.append(element('p', warning.message, 'warning'));
  if (result.id) {
    const actions = element('div', undefined, 'actions');
    const link = element('a', 'Open replay');
    link.href = `#request=${encodeURIComponent(result.id)}`;
    link.addEventListener('click', (event) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      openInspector(result.id);
    });
    actions.append(
      link,
      button('Compare original & replay', () => openDiff(original, result.id)),
    );
    panel.append(actions);
  }
}

byId('compare').addEventListener('click', () => {
  const original = inspection.replayedFromId;
  openDiff(original ?? selectedId, original ? selectedId : '');
});

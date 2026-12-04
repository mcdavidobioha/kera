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
} from './shared.js';
import { openDiff } from './diff.js';
import { icon } from './icons.js';
import { renderJson } from './json-view.js';
import { agentPrompt } from './agent-prompt.js';
import { outcomeCopy } from './outcome-copy.js';
import { providerLabel, providers } from './providers.js';
import { outcome } from './request-list-model.js';
import { selectRequest, visibleRequests } from './stream.js';

const inspector = byId('inspector');
const replayEditor = byId('replay-editor');
const editDrawer = byId('edit-drawer');
const advancedTabs = [...inspector.querySelectorAll('[data-advanced-tab]')];
const advanced = /** @type {HTMLDetailsElement} */ (byId('advanced'));
const advancedContent = byId('advanced-content');
const possibleCause = byId('possible-cause');
possibleCause.remove();

let replayEnabled = false;
let selectedId;
let inspection;
let loadFailed = false;
let replaying = false;
let detailController;
let advancedTab = 'headers';
let rawInspection;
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
  const heading = element('strong');
  heading.append(title);
  step.append(element('span', label, 'step-label'), heading);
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
      providerName ? providerLabel(request.provider) : 'A client',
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
  byId('agent-flag').checked = request.flagged === true;
}

const capturePath = (id) => `/api/requests/${encodeURIComponent(id)}`;

function resetEditor() {
  replayEditor.reset();
  byId('body-editor').hidden = true;
  notice('editor-message', '');
}

export function openInspector(id, canReplay = replayEnabled) {
  if (!inspector.hidden && selectedId === id && !loadFailed) return;
  replayEnabled = canReplay;
  selectedId = id;
  selectRequest(id);
  inspection = undefined;
  detailCard.hidden = true;
  byId('inspect-view').hidden = true;
  rawInspection = undefined;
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
  detailCard.hidden = true;
  selectedId = undefined;
  selectRequest(undefined);
}

byId('close-inspector').addEventListener('click', closeInspector);

async function loadInspection() {
  detailController?.abort();
  const controller = new AbortController();
  detailController = controller;
  notice('inspect-message', 'Loading exchange…');
  loadFailed = false;
  try {
    const { request } = await api(capturePath(selectedId), { signal: controller.signal });
    if (controller.signal.aborted) return;
    inspection = request;
    renderCard(request);
    byId('inspect-view').hidden = false;
    detailCard.hidden = false;
    updateReplayControls();
    renderBodies(request);
    renderAdvanced();
    if (advancedTab === 'raw' && !rawInspection) void loadRaw();
    notice('inspect-message', '');
  } catch (error) {
    if (controller.signal.aborted) return;
    loadFailed = true;
    inspection = undefined;
    detailCard.hidden = true;
    byId('inspect-view').hidden = true;
    notice('inspect-message', error.message, true);
  }
}

editDrawer.addEventListener('close', resetEditor);
byId('replay-of').addEventListener('click', () => openInspector(inspection.replayedFromId));

function section(title, child, action) {
  const container = element('section', undefined, 'detail');
  const heading = element('div', undefined, 'detail-heading');
  heading.append(element('h3', title));
  if (action) heading.append(action);
  container.append(heading, child);
  return container;
}

function copyControl(label, text) {
  const control = copyButton(label, text);
  control.dataset.copy = '';
  return control;
}

const REDACTED = '[REDACTED]';
const formatNames = {
  json: 'JSON',
  'json-preview': 'JSON',
  text: 'TEXT',
  base64: 'BASE64',
  'html-summary': 'HTML',
  omitted: 'OMITTED',
};

function bodyText(body, raw = false) {
  switch (body?.format) {
    case 'json':
      return JSON.stringify(body.value, null, 2);
    case 'text': {
      try {
        return raw ? body.value : JSON.stringify(JSON.parse(body.value), null, 2);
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

function truncationNotes(fields) {
  return (inspection?.truncations ?? [])
    .filter(({ field }) => fields.includes(field))
    .map(({ field }) => element('p', `Shortened for display: ${field}`, 'notice warning small'));
}

function fillBodyPanel(panel, { body, size, copyLabel, marks, fallback, field }) {
  const text =
    bodyText(body) ??
    (body?.format === 'omitted'
      ? body.reason
      : body?.format === 'html-summary'
        ? [body.title, body.text].filter(Boolean).join('\n\n')
        : fallback);
  const view = element('pre', undefined, 'code');
  if (body?.format === 'json') view.append(renderJson(body.value, marks));
  else view.textContent = text;
  const slot = panel.querySelector('.body-slot');
  slot.replaceChildren(view);
  if (body && body.format !== 'omitted') slot.append(copyControl(copyLabel, text));
  slot.append(...truncationNotes([field]));
  panel.querySelector('.size').textContent =
    `${size} bytes${body ? ` · ${formatNames[body.format] ?? body.format}` : ''}`;
}

function renderBodies(request) {
  const hint = request.failureHint;
  const marks = new Set(hint?.possibleCausePaths ?? []);
  const [sender] = providers.get(request.provider) ?? [];
  byId('request-heading').textContent = `What ${sender ?? 'the client'} sent`;
  fillBodyPanel(byId('request-panel'), {
    body: request.requestBody,
    size: request.requestBodySize,
    copyLabel: 'Copy payload',
    marks,
    fallback: 'No body captured.',
    field: 'requestBody',
  });
  const key = hint?.possibleCausePaths.at(0)?.split('/').at(-1);
  if (marks.size === 0) possibleCause.remove();
  else {
    byId('request-panel').append(possibleCause);
    possibleCause.hidden = false;
    possibleCause.textContent =
      hint.reason === 'null-access'
        ? "Possible cause: your app's error mentions reading a property of null."
        : `Possible cause: your app's error mentions \`${key?.replaceAll('~1', '/').replaceAll('~0', '~')}\`.`;
  }
  const response = byId('response-panel');
  response.dataset.tone =
    request.responseStatus === null || request.responseStatus >= 500
      ? 'fail'
      : request.responseStatus >= 400
        ? 'warn'
        : 'neutral';
  fillBodyPanel(response, {
    body: request.responseBody,
    size: request.responseBodySize,
    copyLabel: 'Copy response body',
    marks: new Set(),
    fallback: request.errorMessage ?? 'No body captured.',
    field: 'responseBody',
  });
}

function headerGrid(title, headers) {
  const entries = Object.entries(headers);
  const grid = element('div', undefined, 'header-grid');
  grid.append(element('h4', `${title} · ${entries.length}`));
  if (entries.length === 0) {
    grid.append(element('p', 'None captured.', 'muted'));
    return grid;
  }
  const list = element('dl', undefined, 'pairs');
  for (const [key, values] of entries) {
    const value = element('dd');
    for (const entry of [values].flat()) {
      const row = element('span');
      row.append(entry === REDACTED ? element('span', 'Hidden', 'pill') : String(entry));
      value.append(row);
    }
    list.append(element('dt', key), value);
  }
  grid.append(list);
  return grid;
}

function advancedPanel(request) {
  const panel = element('div');
  switch (advancedTab) {
    case 'query': {
      const pairs = [...new URLSearchParams(request.rawQuery)];
      if (pairs.length === 0) {
        panel.append(element('p', 'No query parameters', 'muted'));
        break;
      }
      const list = element('dl', undefined, 'pairs');
      for (const [key, value] of pairs) {
        const entry = element('dd');
        entry.append(value === REDACTED ? element('span', 'Hidden', 'pill') : value);
        list.append(element('dt', key), entry);
      }
      panel.append(list, ...truncationNotes(['rawQuery']));
      break;
    }
    case 'timing': {
      const list = element('dl', undefined, 'pairs');
      const add = (key, value) => list.append(element('dt', key), element('dd', value));
      add('Received', new Date(request.timestamp).toLocaleString());
      add('Duration', elapsed(request.durationMs));
      if (request.replayedFromId) {
        const original = visibleRequests().find(({ id }) => id === request.replayedFromId);
        add(
          'Original received',
          original ? new Date(original.timestamp).toLocaleString() : request.replayedFromId,
        );
      }
      if (request.errorMessage) add('Error', request.errorMessage);
      add(
        'Capture truncated',
        request.requestBodyTruncated || request.responseBodyTruncated ? 'Yes' : 'No',
      );
      panel.append(
        list,
        ...truncationNotes(
          request.truncations
            .map(({ field }) => field)
            .filter((field) => !/Headers$|^rawQuery$|Body$/.test(field)),
        ),
      );
      break;
    }
    case 'raw':
      return rawPanel();
    default: {
      const grids = element('div', undefined, 'header-grids');
      grids.append(
        headerGrid('Request', request.requestHeaders),
        headerGrid('Response', request.responseHeaders ?? {}),
      );
      panel.append(
        element('div', undefined, 'advanced-actions'),
        grids,
        ...truncationNotes(['requestHeaders', 'responseHeaders']),
      );
      panel
        .querySelector('.advanced-actions')
        .append(
          copyControl(
            'Copy headers',
            JSON.stringify(
              { request: request.requestHeaders, response: request.responseHeaders ?? {} },
              null,
              2,
            ),
          ),
        );
    }
  }
  return panel;
}

function rawPanel() {
  const panel = element('div', undefined, 'raw-view');
  if (!rawInspection) {
    panel.append(element('p', 'Loading raw exchange…', 'muted'));
    return panel;
  }
  panel.append(
    rawInspection.redacted ? badge('Redacted') : badge('Unredacted', 'warn'),
    rawInspection.redacted
      ? element('p', 'Larger bounded preview. Secrets stay hidden.', 'muted small')
      : element('p', 'May show secrets. Do not share this view.', 'muted small'),
  );
  for (const [title, value] of [
    ['Request headers', JSON.stringify(rawInspection.requestHeaders, null, 2)],
    ['Request body', bodyText(rawInspection.requestBody, true) ?? 'No body captured.'],
    ['Response headers', JSON.stringify(rawInspection.responseHeaders ?? {}, null, 2)],
    [
      'Response body',
      bodyText(rawInspection.responseBody, true) ??
        rawInspection.errorMessage ??
        'No body captured.',
    ],
  ]) {
    panel.append(
      section(
        title,
        element('pre', value, 'code'),
        copyControl(`Copy ${title.toLowerCase()}`, value),
      ),
    );
  }
  return panel;
}

function renderAdvanced() {
  if (!inspection) return;
  for (const tab of advancedTabs) {
    const active = tab.dataset.advancedTab === advancedTab;
    tab.setAttribute('aria-selected', String(active));
    tab.tabIndex = active ? 0 : -1;
    if (active) advancedContent.setAttribute('aria-labelledby', tab.id);
  }
  advancedContent.replaceChildren(advancedPanel(inspection));
}

async function loadRaw() {
  const id = selectedId;
  try {
    const { request } = await api(`${capturePath(id)}?raw=true`);
    if (id !== selectedId) return;
    rawInspection = request;
  } catch (error) {
    if (id !== selectedId) return;
    rawInspection = undefined;
    advancedTab = 'headers';
    renderAdvanced();
    notice('inspect-message', error.message, true);
    return;
  }
  if (advancedTab === 'raw') renderAdvanced();
}

function selectAdvancedTab(tab) {
  advancedTab = tab.dataset.advancedTab;
  renderAdvanced();
  if (advancedTab === 'raw' && !rawInspection) void loadRaw();
}

for (const tab of advancedTabs) {
  tab.addEventListener('click', () => selectAdvancedTab(tab));
  tab.addEventListener('keydown', (event) => {
    const index = advancedTabs.indexOf(tab);
    const keys = {
      ArrowLeft: (index + advancedTabs.length - 1) % advancedTabs.length,
      ArrowRight: (index + 1) % advancedTabs.length,
      Home: 0,
      End: advancedTabs.length - 1,
    };
    if (!Object.hasOwn(keys, event.key)) return;
    event.preventDefault();
    const next = advancedTabs[keys[event.key]];
    selectAdvancedTab(next);
    next.focus();
  });
}

try {
  advanced.open = localStorage.getItem('kera-advanced') === 'true';
} catch {
  advanced.open = false;
}
advanced.addEventListener('toggle', () => {
  try {
    localStorage.setItem('kera-advanced', String(advanced.open));
  } catch {
    // Storage can be unavailable in private windows; the card still works for this visit.
  }
});

export function toggleAdvanced() {
  advanced.open = !advanced.open;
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
let flagInFlight = false;
byId('agent-flag').addEventListener('change', async (event) => {
  const checkbox = event.currentTarget;
  if (flagInFlight) {
    checkbox.checked = !checkbox.checked;
    return;
  }
  const id = selectedId;
  const flagged = checkbox.checked;
  flagInFlight = true;
  checkbox.setAttribute('aria-busy', 'true');
  try {
    await api(`${capturePath(id)}/flag`, mutation('POST', { flagged }));
    if (selectedId === id) {
      if (inspection) inspection.flagged = flagged;
      checkbox.checked = flagged;
      notice('inspect-message', '');
    }
    document.dispatchEvent(new CustomEvent('kera:flag-changed', { detail: { flagged } }));
  } catch {
    if (selectedId === id) {
      checkbox.checked = !flagged;
      notice('inspect-message', 'Could not update the flag. Try again.', true);
    }
  } finally {
    flagInFlight = false;
    checkbox.removeAttribute('aria-busy');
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
function download(filename, text, type) {
  const link = element('a');
  link.href = URL.createObjectURL(new Blob([text], { type }));
  link.download = filename;
  link.click();
  URL.revokeObjectURL(link.href);
}

async function exportCapture(action) {
  const id = selectedId;
  if (action !== 'copy') byId('export-menu').open = false;
  try {
    if (action === 'curl') {
      const { command } = await api(`${capturePath(id)}/curl`);
      download(`kera-${id}.sh`, `#!/bin/sh\n${command}\n`, 'text/x-shellscript');
      return;
    }
    if (!inspection || inspection.id !== id) throw new Error('This capture is still loading.');
    const json = JSON.stringify(inspection, null, 2);
    if (action === 'download') download(`kera-${id}.json`, json, 'application/json');
    else await copyText(byId('copy-json'), json, () => 'Copy as JSON');
  } catch (error) {
    notice('inspect-message', error.message, true);
  }
}
byId('copy-json').addEventListener('click', () => void exportCapture('copy'));
byId('download-json').addEventListener('click', () => void exportCapture('download'));
byId('download-curl').addEventListener('click', () => void exportCapture('curl'));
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
  openDiff(selectedId, inspection.replayedFromId ?? '');
});

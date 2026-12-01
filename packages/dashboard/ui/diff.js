import { api, badge, byId, element, pressed } from './shared.js';
import { visibleRequests } from './stream.js';

const dialog = byId('diff-dialog');
const output = byId('diff-result');
let pending;
let result;
let layout = 'split';

export function openDiff(a = '', b = '') {
  byId('capture-ids').replaceChildren(
    ...visibleRequests().map((item) => {
      const option = element('option', `${item.method} ${item.path}`);
      option.value = item.id;
      return option;
    }),
  );
  byId('diff-a').value = a;
  byId('diff-b').value = b;
  result = undefined;
  pending?.abort();
  output.replaceChildren();
  if (!dialog.open) dialog.showModal();
  if (a && b) void loadDiff();
}

byId('compare').addEventListener('click', () => openDiff());
dialog.addEventListener('close', () => pending?.abort());
const layoutControl = byId('diff-layout');
layoutControl.addEventListener('click', (event) => {
  const option = event.target.closest('button[data-layout]');
  if (!option) return;
  layout = option.dataset.layout;
  pressed(layoutControl, option);
  if (result) renderDiff(result);
});
byId('diff-form').addEventListener('submit', (event) => {
  event.preventDefault();
  void loadDiff();
});

async function loadDiff() {
  pending?.abort();
  const controller = new AbortController();
  pending = controller;
  result = undefined;
  const params = new URLSearchParams({ id_a: byId('diff-a').value, id_b: byId('diff-b').value });
  output.textContent = 'Comparing payloads…';
  try {
    const diff = await api(`/api/diff?${params}`, { signal: controller.signal });
    if (!controller.signal.aborted) {
      result = diff;
      renderDiff(diff);
    }
  } catch (error) {
    if (!controller.signal.aborted) {
      const side = error.result?.error?.side;
      output.replaceChildren(
        element(
          'p',
          `${side ? `Side ${side.toUpperCase()}: ` : ''}${error.message}`,
          'notice error',
        ),
      );
    }
  }
}

function renderDiff(diff) {
  const total = diff.added.length + diff.removed.length + diff.changed.length;
  if (total === 0 && !diff.truncated) {
    output.textContent = 'No JSON changes.';
    return;
  }
  const columns = element('div', undefined, 'diff-columns muted');
  columns.append(element('strong', 'A · Original'), element('strong', 'B · Comparison'));
  const summary = element(
    'p',
    `${diff.added.length} added · ${diff.removed.length} removed · ${diff.changed.length} changed`,
    'muted',
  );
  const entries = [];
  const markers = { added: '+', removed: '−', changed: '~' };
  for (const type of ['added', 'removed', 'changed']) {
    for (const item of diff[type]) {
      const entry = element('div', undefined, 'diff-entry');
      const values = element('div', undefined, layout === 'split' ? 'diff-columns' : 'diff-inline');
      const before =
        type === 'added'
          ? '—'
          : JSON.stringify(type === 'changed' ? item.before : item.value, null, 2);
      const after =
        type === 'removed'
          ? '—'
          : JSON.stringify(type === 'changed' ? item.after : item.value, null, 2);
      if (layout === 'split' || type !== 'added') {
        values.append(element('pre', layout === 'inline' ? `− ${before}` : before, 'code before'));
      }
      if (layout === 'split' || type !== 'removed') {
        values.append(element('pre', layout === 'inline' ? `+ ${after}` : after, 'code after'));
      }
      entry.append(
        badge(`${markers[type]} ${type}`, type),
        element('code', item.path || '(root)'),
        values,
      );
      entries.push(entry);
    }
  }
  output.replaceChildren(summary, ...(layout === 'split' ? [columns] : []), ...entries);
  if (diff.truncated)
    output.append(
      element('p', 'Additional changes were omitted by the diff limit.', 'notice warning'),
    );
}

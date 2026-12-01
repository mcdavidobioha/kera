import { api, badge, byId, element } from './shared.js';
import { visibleRequests } from './stream.js';

const dialog = byId('diff-dialog');
const output = byId('diff-result');
let pending;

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
  output.replaceChildren();
  if (!dialog.open) dialog.showModal();
  if (a && b) void loadDiff();
}

byId('compare').addEventListener('click', () => openDiff());
dialog.addEventListener('close', () => pending?.abort());
byId('diff-form').addEventListener('submit', (event) => {
  event.preventDefault();
  void loadDiff();
});

async function loadDiff() {
  pending?.abort();
  const controller = new AbortController();
  pending = controller;
  const params = new URLSearchParams({ id_a: byId('diff-a').value, id_b: byId('diff-b').value });
  output.textContent = 'Comparing payloads…';
  try {
    const diff = await api(`/api/diff?${params}`, { signal: controller.signal });
    if (!controller.signal.aborted) renderDiff(diff);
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
  for (const type of ['added', 'removed', 'changed']) {
    for (const item of diff[type]) {
      const entry = element('div', undefined, 'diff-entry');
      const values = element('div', undefined, 'diff-columns');
      const before =
        type === 'added'
          ? '—'
          : JSON.stringify(type === 'changed' ? item.before : item.value, null, 2);
      const after =
        type === 'removed'
          ? '—'
          : JSON.stringify(type === 'changed' ? item.after : item.value, null, 2);
      values.append(element('pre', before, 'code before'), element('pre', after, 'code after'));
      entry.append(badge(type, type), element('code', item.path || '(root)'), values);
      entries.push(entry);
    }
  }
  output.replaceChildren(summary, columns, ...entries);
  if (diff.truncated)
    output.append(
      element('p', 'Additional changes were omitted by the diff limit.', 'notice warning'),
    );
}

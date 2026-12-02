import { icon } from './icons.js';

export const byId = (id) => document.getElementById(id);
export const elapsed = (ms) => (ms === null ? '—' : `${ms} ms`);
export const statusLabel = (status) => status ?? 'No response';

export function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

export function button(text, action) {
  const node = element('button', text);
  node.type = 'button';
  node.addEventListener('click', action);
  return node;
}

export function badge(text, tone = '') {
  return element('span', text, `badge ${tone}`);
}

export function notice(id, message, error = false) {
  const node = byId(id);
  node.textContent = message;
  node.hidden = !message;
  node.classList.toggle('error', error);
  if (id === 'announcement' && message) {
    const dismiss = element('button', undefined, 'icon-button dismiss');
    dismiss.type = 'button';
    dismiss.dataset.dismiss = '';
    dismiss.setAttribute('aria-label', 'Dismiss');
    dismiss.append(icon('x', 16));
    dismiss.addEventListener('click', () => {
      notice('announcement', '');
    });
    node.append(dismiss);
  }
}

export function pressed(group, selected) {
  for (const option of group.querySelectorAll('button')) {
    option.setAttribute('aria-pressed', String(option === selected));
  }
}

const copyTimers = new WeakMap();
export async function copyText(control, text, label) {
  await navigator.clipboard.writeText(text);
  clearTimeout(copyTimers.get(control));
  control.textContent = 'Copied';
  copyTimers.set(
    control,
    setTimeout(() => {
      control.textContent = label();
      copyTimers.delete(control);
    }, 1200),
  );
}

export function copyIconButton(label, getText) {
  const control = element('button', undefined, 'icon-button');
  control.type = 'button';
  control.setAttribute('aria-label', label);
  control.title = label;
  control.append(icon('copy', 16));
  let timer;
  control.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(getText());
      clearTimeout(timer);
      control.replaceChildren(icon('check', 16));
      timer = setTimeout(() => control.replaceChildren(icon('copy', 16)), 1200);
    } catch {
      notice('announcement', 'Clipboard access failed. Copy the displayed value manually.', true);
    }
  });
  return control;
}

export function copyButton(label, text) {
  const control = button(label, async () => {
    try {
      await copyText(control, text, () => label);
    } catch {
      notice('announcement', 'Clipboard access failed. Copy the displayed value manually.', true);
    }
  });
  return control;
}

export async function api(path, options) {
  const response = await fetch(path, options);
  const result = await response.json();
  if (!response.ok) {
    throw Object.assign(
      new Error(result.error?.message ?? 'Kera could not complete the request.'),
      {
        result,
      },
    );
  }
  return result;
}

export function mutation(method, body, headers) {
  return {
    method,
    headers: { 'Content-Type': 'application/json', 'X-Kera-UI': '1', ...headers },
    body: JSON.stringify(body),
  };
}

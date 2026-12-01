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

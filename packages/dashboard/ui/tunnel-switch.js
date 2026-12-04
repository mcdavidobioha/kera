import { api, button, element, mutation, notice } from './shared.js';

const confirmText = 'Anyone with the link can call every route of your app through Kera.';
const failedText = 'Public URL could not start. Check the kera listen output.';
const unavailable = { available: false, state: 'off', url: null };
let status = unavailable;
let timer;
let waitingForOff = 0;
let onChange = () => {};
let pageClosed = false;

window.addEventListener('pagehide', (event) => {
  if (event.persisted) return;
  // Once the page is going away, a poll that fails or finishes late has nothing left to draw into.
  pageClosed = true;
  clearTimeout(timer);
});

function publish(next) {
  const failedNow = next.state === 'failed' && status.state !== 'failed';
  status = next;
  clearTimeout(timer);
  if (status.state === 'off') waitingForOff = 0;
  // The control reply comes before the tunnel finishes closing, so keep checking for a moment.
  const settling = status.state === 'starting' || waitingForOff > 0;
  if (status.available && settling) {
    waitingForOff = Math.max(0, waitingForOff - 1);
    timer = setTimeout(refresh, 1000);
  }
  if (failedNow) notice('announcement', failedText, true);
  onChange(status);
}

export async function refresh() {
  try {
    const next = await api('/api/tunnel');
    if (!pageClosed) publish(next);
  } catch {
    if (pageClosed) return;
    publish(unavailable);
  }
}

export function initTunnelSwitch(handler) {
  onChange = handler;
}

export async function setPublicUrl(enabled) {
  if (enabled && !window.confirm(confirmText)) return;
  try {
    await api(
      '/api/tunnel',
      mutation('POST', { enabled }, enabled ? { 'X-Kera-Confirm': 'public' } : undefined),
    );
  } catch (error) {
    notice('announcement', error.message, true);
    return;
  }
  if (enabled) publish({ ...status, state: 'starting' });
  else {
    waitingForOff = 10;
    await refresh();
  }
}

let warningKey;

export function renderTunnelWarning(root, url, available) {
  const key = JSON.stringify([url, available]);
  if (key === warningKey) return;
  warningKey = key;
  root.hidden = !url;
  if (!url) {
    root.replaceChildren();
    return;
  }
  const head = element('div', undefined, 'tunnel-warning-head');
  head.append(element('strong', 'Public URL is on'), element('code', url));
  if (available) head.append(button('Turn off', () => void setPublicUrl(false)));
  root.replaceChildren(
    head,
    element(
      'p',
      "Anyone with the link can call every route of your app. Paste the URL plus your route, such as /webhooks/stripe, into your provider's webhook settings.",
      'tunnel-warning-note',
    ),
  );
}

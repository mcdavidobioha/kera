import { api, byId, button, element, mutation, notice } from './shared.js';

const confirmText = 'Anyone with the link can call every route of your app through Kera.';
const failedText = 'Public URL could not start. Check the kera listen output.';
const unavailable = { available: false, state: 'off', url: null };
let status = unavailable;
let timer;
let waitingForOff = 0;
let onChange = () => {};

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
    publish(await api('/api/tunnel'));
  } catch {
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

export function renderTunnelWarning(root, url, available) {
  root.hidden = !url;
  if (!url) {
    root.replaceChildren();
    return;
  }
  const copy = element('span');
  copy.append(
    element('strong', 'Public URL is on. '),
    `${confirmText} Paste `,
    element('code', url),
    " plus your route (for example …/webhooks/stripe) into the provider's webhook settings.",
  );
  root.replaceChildren(copy);
  if (available) root.append(button('Turn off', () => void setPublicUrl(false)));
}

export const tunnelWarning = () => byId('tunnel-warning');

import { icon } from './icons.js';
import { copyIconButton, element } from './shared.js';
import { setPublicUrl } from './tunnel-switch.js';

let renderedKey;

function targetPort(targetUrl) {
  try {
    const url = new URL(targetUrl);
    return url.port || (url.protocol === 'https:' ? '443' : '80');
  } catch {
    return null;
  }
}

function badge(label, iconName, title) {
  const node = element('span', undefined, 'reach-badge');
  node.append(icon(iconName, 14), label);
  if (title) node.title = title;
  return node;
}

// The pill shows the one address that can work: a public URL hides the local one, because
// services on the internet cannot reach 127.0.0.1.
function publicSwitch(tunnel, on) {
  const starting = tunnel.state === 'starting';
  const control = element('button', undefined, 'public-switch');
  control.type = 'button';
  control.setAttribute('role', 'switch');
  control.setAttribute('aria-checked', String(on));
  control.setAttribute('aria-label', 'Public URL');
  if (starting) control.setAttribute('aria-busy', 'true');
  control.append(icon('globe', 14), starting ? 'Starting…' : 'Public URL');
  control.addEventListener('click', () => {
    // aria-busy rather than disabled: a disabled button cannot keep keyboard focus.
    if (!starting) void setPublicUrl(!on);
  });
  return control;
}

const switchAfterDivider = (tunnel, on) =>
  tunnel.available ? [element('span', undefined, 'pill-divider'), publicSwitch(tunnel, on)] : [];

export function renderAddressPill(pill, { proxyAddress, targetUrl, tunnelUrl }, tunnel) {
  const key = JSON.stringify([proxyAddress, targetUrl, tunnelUrl, tunnel]);
  if (key === renderedKey) return;
  renderedKey = key;
  const switchHadFocus =
    document.activeElement?.closest('[role=switch]') !== null &&
    pill.contains(document.activeElement);
  const port = targetUrl ? targetPort(targetUrl) : null;
  const toApp = [];
  if (port) {
    const target = element('span', undefined, 'pill-target');
    target.append(icon('arrow-right', 14), `your app :${port}`);
    toApp.push(target);
  }
  const address = (text) => element('code', text);
  if (tunnelUrl) {
    pill.dataset.reach = 'public';
    pill.replaceChildren(
      badge('Public', 'globe'),
      address(tunnelUrl),
      copyIconButton('Copy public URL', () => tunnelUrl),
      ...toApp,
      ...switchAfterDivider(tunnel, true),
    );
  } else if (proxyAddress) {
    const local = `http://${proxyAddress}`;
    pill.dataset.reach = 'local';
    pill.replaceChildren(
      badge('Local only', 'monitor', 'Only this computer can reach this address'),
      address(local),
      copyIconButton('Copy local address', () => local),
      ...toApp,
      ...switchAfterDivider(tunnel, false),
    );
  } else if (targetUrl) {
    pill.dataset.reach = 'app-only';
    pill.replaceChildren(
      element('span', 'Your app', 'pill-target'),
      address(targetUrl),
      ...switchAfterDivider(tunnel, false),
    );
  } else if (tunnel.available) {
    // A standalone dashboard with no app of its own can still control another process's tunnel.
    pill.dataset.reach = 'switch-only';
    pill.replaceChildren(publicSwitch(tunnel, false));
  } else {
    delete pill.dataset.reach;
    pill.replaceChildren();
  }
  pill.hidden = !pill.dataset.reach;
  if (switchHadFocus) pill.querySelector('[role=switch]')?.focus();
}

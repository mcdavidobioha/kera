import { icon } from './icons.js';
import { copyIconButton, element } from './shared.js';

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
export function renderAddressPill(pill, { proxyAddress, targetUrl, tunnelUrl }) {
  const key = JSON.stringify([proxyAddress, targetUrl, tunnelUrl]);
  if (key === renderedKey) return;
  renderedKey = key;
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
    );
  } else if (proxyAddress) {
    const local = `http://${proxyAddress}`;
    pill.dataset.reach = 'local';
    pill.replaceChildren(
      badge('Local only', 'monitor', 'Only this computer can reach this address'),
      address(local),
      copyIconButton('Copy local address', () => local),
      ...toApp,
    );
  } else if (targetUrl) {
    pill.dataset.reach = 'app-only';
    pill.replaceChildren(element('span', 'Your app', 'pill-target'), address(targetUrl));
  } else {
    delete pill.dataset.reach;
    pill.replaceChildren();
  }
  pill.hidden = !pill.dataset.reach;
}

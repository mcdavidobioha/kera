import { button, copyButton, element } from './shared.js';
import { setPublicUrl } from './tunnel-switch.js';

let renderedKey;

function urlParts(targetUrl) {
  try {
    const { host, port, protocol } = new URL(targetUrl);
    return { host, port: port || (protocol === 'https:' ? '443' : '80') };
  } catch {
    return { host: null, port: null };
  }
}

function copyControl(label, text, id, primary = false) {
  const control = copyButton(label, text);
  control.dataset.copy = id;
  if (primary) control.classList.add('primary');
  return control;
}

function codeRow(content, control) {
  const row = element('div', undefined, 'code-row');
  row.append(content, control);
  return row;
}

function stepCard(id, number, title, ...children) {
  const card = element('section', undefined, 'first-run-step');
  card.dataset.stepCard = id;
  const heading = element('div', undefined, 'step-heading');
  heading.append(element('span', String(number), 'step-number'), element('h2', title));
  card.append(heading, ...children);
  return card;
}

function journeyStep(name, label, title, detail, lit = false) {
  const step = element('li', undefined, 'step');
  step.dataset.step = name;
  if (lit) step.dataset.lit = 'true';
  step.append(element('span', label, 'step-label'), element('strong', title));
  if (detail) step.append(element('span', detail, 'step-detail'));
  return step;
}

function servicesCard(tunnelUrl, port, tunnel) {
  const intro = element(
    'p',
    "They run on the internet and can't reach this computer. Turn on a public URL, then paste it with your webhook route into the provider's webhook settings.",
  );
  if (tunnelUrl) {
    const address = element('code', tunnelUrl);
    address.append(element('strong', '/webhooks/stripe'));
    return stepCard(
      'services',
      1,
      'From Stripe, GitHub and other services',
      intro,
      codeRow(address, copyControl('Copy', tunnelUrl, 'public-url', true)),
    );
  }
  const example = element('code', 'https://<public-url>');
  example.append(element('strong', '/webhooks/stripe'));
  const command = `kera listen ${port} --tunnel`;
  const note = element('p', undefined, 'small');
  note.append(
    'Turn it on by restarting with ',
    element('code', command),
    '. The public URL lets anyone call every route of your app, so keep signature checks on.',
  );
  const controls = [];
  if (tunnel.available) {
    const starting = tunnel.state === 'starting';
    const turnOn = button(starting ? 'Starting…' : 'Turn on public URL', () => {
      void setPublicUrl(true);
    });
    turnOn.dataset.turnOn = '';
    turnOn.classList.add('primary');
    turnOn.disabled = starting;
    controls.push(turnOn);
  }
  return stepCard(
    'services',
    1,
    'From Stripe, GitHub and other services',
    intro,
    codeRow(example, element('span')),
    ...controls,
    codeRow(note, copyControl('Copy', command, 'tunnel-command')),
  );
}

function localCard(proxyAddress, port) {
  if (!proxyAddress) {
    // A standalone `kera ui` already owns the dashboard port; `kera listen` shares its store.
    const command = `kera listen ${port}`;
    return stepCard(
      'local',
      2,
      'From this computer',
      element(
        'p',
        'Start a Kera proxy to get a local address for curl and your tests. It shares this store, so requests appear here live.',
      ),
      codeRow(element('code', command), copyControl('Copy', command, 'listen-command')),
    );
  }
  const address = `http://${proxyAddress}`;
  const curl = `curl -X POST ${address}/webhooks/test -H 'content-type: application/json' -d '{"hello":"kera"}'`;
  const intro = element('p');
  intro.append(
    'For curl, your tests, or ',
    element('code', 'stripe listen --forward-to'),
    ', use the local address.',
  );
  return stepCard(
    'local',
    2,
    'From this computer',
    intro,
    codeRow(element('code', address), copyControl('Copy', address, 'local-address')),
    codeRow(element('pre', curl), copyControl('Copy', curl, 'curl')),
  );
}

export function renderFirstRun(root, { proxyAddress, targetUrl, tunnelUrl }, tunnel) {
  const key = JSON.stringify([proxyAddress, targetUrl, tunnelUrl, tunnel]);
  if (key === renderedKey) return;
  renderedKey = key;
  const { host, port: targetPort } = urlParts(targetUrl);
  const listenPort = targetPort ?? '3000';
  const proxyPort = proxyAddress?.split(':').at(-1);
  const lede = element(
    'p',
    `Kera sits in front of your app. Anything sent to it is passed along to ${host ?? 'your app'}, and Kera keeps a copy you can inspect and replay.`,
    'first-run-lede',
  );
  const journey = element('ol', undefined, 'journey dashed');
  journey.setAttribute('aria-label', 'Request journey');
  journey.append(
    journeyStep('sent', '1 · Sent by', 'A service or you'),
    journeyStep(
      'caught',
      '2 · Caught by',
      'Kera',
      `${proxyPort ? `:${proxyPort} · ` : ''}ready`,
      true,
    ),
    journeyStep('handled', '3 · Handled by', 'Your app', host),
    journeyStep('result', '4 · Result', 'Shown here'),
  );
  const watch = stepCard(
    'watch',
    3,
    'Watch it appear here',
    element(
      'p',
      'The list updates live. Pick a request to see what came in, what your app answered, and replay it after a fix.',
    ),
  );
  const card = element('div', undefined, 'first-run-card');
  card.append(
    servicesCard(tunnelUrl, listenPort, tunnel),
    localCard(proxyAddress, listenPort),
    watch,
  );
  root.replaceChildren(element('h1', 'Waiting for your first request'), lede, journey, card);
}

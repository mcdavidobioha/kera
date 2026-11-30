import { parse, type DefaultTreeAdapterTypes } from 'parse5';

type Node = DefaultTreeAdapterTypes.Node;

const hidden = new Set(['script', 'style', 'template', 'noscript']);
const blocks = new Set([
  'address',
  'article',
  'blockquote',
  'br',
  'div',
  'dl',
  'dt',
  'dd',
  'footer',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'header',
  'hr',
  'li',
  'main',
  'ol',
  'p',
  'pre',
  'section',
  'table',
  'td',
  'th',
  'tr',
  'ul',
]);

export function summarizeHtml(html: string): { title: string | null; text: string } {
  const body: string[] = [];
  const title: string[] = [];
  const stack: { node: Node | null; target: string[] | null }[] = [
    { node: parse(html), target: null },
  ];
  while (stack.length) {
    const entry = stack.pop();
    if (!entry) break;
    const { node } = entry;
    let { target } = entry;
    if (node === null) {
      target?.push(' ');
      continue;
    }
    if ('tagName' in node) {
      if (hidden.has(node.tagName) || node.attrs.some(({ name }) => name === 'hidden')) continue;
      if (node.tagName === 'title' && target === null) target = title;
      if (node.tagName === 'body') target = body;
      if (target === body && blocks.has(node.tagName)) {
        body.push(' ');
        stack.push({ node: null, target: body });
      }
    }
    if ('value' in node) target?.push(node.value);
    if (!('childNodes' in node)) continue;
    for (let index = node.childNodes.length - 1; index >= 0; index--) {
      const child = node.childNodes[index];
      if (child) stack.push({ node: child, target });
    }
  }

  const clean = (parts: string[]) => parts.join('').replace(/\s+/g, ' ').trim();
  return { title: clean(title) || null, text: clean(body) };
}

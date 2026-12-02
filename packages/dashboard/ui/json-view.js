const unescapePointer = (segment) => segment.replaceAll('~1', '/').replaceAll('~0', '~');

/**
 * Pretty-prints JSON as text nodes, wrapping each value whose JSON Pointer is in `marks`.
 * Content never reaches innerHTML, so payload strings cannot create elements.
 * @param {unknown} value
 * @param {Set<string>} marks
 * @returns {DocumentFragment}
 */
export function renderJson(value, marks) {
  const marked = new Set(
    [...marks].map((pointer) => pointer.split('/').slice(1).map(unescapePointer).join('\u0000')),
  );
  const root = document.createDocumentFragment();

  function write(target, current, path, indent) {
    const key = path.join('\u0000');
    let container = target;
    if (path.length > 0 && marked.has(key)) {
      container = document.createElement('mark');
      container.className = 'cause';
      target.append(container);
    }
    if (current === null || typeof current !== 'object') {
      container.append(JSON.stringify(current) ?? 'null');
      return;
    }
    const entries = Array.isArray(current)
      ? current.map((entry, index) => [String(index), entry])
      : Object.entries(current);
    const [open, close] = Array.isArray(current) ? ['[', ']'] : ['{', '}'];
    if (entries.length === 0) {
      container.append(open + close);
      return;
    }
    const inner = `${indent}  `;
    container.append(`${open}\n`);
    entries.forEach(([name, entry], index) => {
      container.append(Array.isArray(current) ? inner : `${inner}${JSON.stringify(name)}: `);
      write(container, entry, [...path, name], inner);
      container.append(index < entries.length - 1 ? ',\n' : '\n');
    });
    container.append(`${indent}${close}`);
  }

  write(root, value, [], '');
  return root;
}

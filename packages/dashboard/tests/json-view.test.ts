import { Window } from 'happy-dom';
import { expect, it } from 'vitest';
import { renderJson } from '../ui/json-view.js';

function render(value: unknown, marks: string[] = []) {
  const window = new Window();
  Object.assign(globalThis, { document: window.document });
  const pre = window.document.createElement('pre');
  pre.append(renderJson(value, new Set(marks)) as never);
  return pre;
}

it('wraps only marked pointers in mark.cause', () => {
  const pre = render({ data: { customer: null, id: 'x' } }, ['/data/customer']);
  const marks = pre.querySelectorAll('mark.cause');
  expect(marks).toHaveLength(1);
  expect(marks[0]?.textContent).toBe('null');
  expect(pre.textContent).toBe(JSON.stringify({ data: { customer: null, id: 'x' } }, null, 2));
});

it('handles arrays, escaped keys and missing pointers', () => {
  const value = { 'a/b': [1, { 'c~d': null }], plain: true };
  const pre = render(value, ['/a~1b/1/c~0d', '/a~1b/0', '/nope/0', '/a~1b/9']);
  expect([...pre.querySelectorAll('mark')].map((mark) => mark.textContent)).toEqual(['1', 'null']);
  expect(pre.textContent).toBe(JSON.stringify(value, null, 2));
});

it('wraps a whole object or array when its own pointer is marked', () => {
  const pre = render({ a: { b: [1, 2] } }, ['/a']);
  expect(pre.querySelector('mark')?.textContent).toBe(
    JSON.stringify({ b: [1, 2] }, null, 2).replace(/\n/g, '\n  '),
  );
});

it('never creates elements from string content', () => {
  const pre = render({ note: '<img src=x onerror=alert(1)>' }, ['/note']);
  expect(pre.querySelector('img')).toBeNull();
  expect(pre.textContent).toContain('<img src=x onerror=alert(1)>');
});

it('renders scalars and empty containers', () => {
  expect(render(5).textContent).toBe('5');
  expect(render({ a: [], b: {} }).textContent).toBe(JSON.stringify({ a: [], b: {} }, null, 2));
});

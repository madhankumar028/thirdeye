import assert from 'node:assert/strict';
import { test } from 'node:test';
import { analyzeFrontend } from './frontend.js';

const BEFORE = `
import { forwardRef, memo } from 'react';
import { cn } from './cn';

interface BaseProps { id?: string }
interface ButtonProps extends BaseProps {
  kind: 'primary' | 'ghost';
  onClick(): void;
}

export function Button({ kind, onClick, children }: ButtonProps & { children: React.ReactNode }) {
  return (
    <button className={cn('rounded-md px-3 py-2', kind === 'primary' ? 'bg-blue-600' : 'bg-transparent')} onClick={onClick}>
      <span className="font-medium">{children}</span>
    </button>
  );
}

export const Card: React.FC<{ title: string }> = ({ title }) => <div className="p-4 shadow">{title}</div>;

export const Legacy = memo(function Legacy(props: { a: number }) {
  return <p className="text-sm">{props.a}</p>;
});

export function formatPrice(n: number) {
  return n.toFixed(2);
}

const Same = () => <i className="x" />;
`;

const AFTER = `
import { forwardRef, memo } from 'react';
import { cn } from './cn';

interface BaseProps { id?: string }
interface ButtonProps extends BaseProps {
  variant: 'primary' | 'ghost';
  size?: 'sm' | 'md';
  onClick(): void;
}

export function Button({ variant, size = 'md', onClick, children }: ButtonProps & { children: React.ReactNode }) {
  return (
    <button
      className={cn('rounded-lg px-3 py-2', variant === 'primary' ? 'bg-blue-600' : 'bg-transparent', { 'text-sm': size === 'sm' })}
      onClick={onClick}
    >
      <span className="font-medium">{children}</span>
    </button>
  );
}

export const Card: React.FC<{ title: string }> = ({ title }) => <div className="p-4 shadow">{title}</div>;

export const Input = forwardRef<HTMLInputElement, { label: string; error?: string }>(({ label, ...rest }, ref) => (
  <label className={\`block gap-1 text-\${rest.error ? 'red' : 'gray'}-700\`}>{label}<input ref={ref} {...rest} /></label>
));

export function formatPrice(n: number) {
  return n.toFixed(2) + '!';
}

const Same = () => <i className="x" />;
`;

test('finds added, removed and modified components with prop changes', () => {
  const r = analyzeFrontend('src/ui.tsx', BEFORE, AFTER);
  assert.ok(r && !r.error);
  const byName = Object.fromEntries(r.components.map((c) => [c.name, c]));
  assert.deepEqual(Object.keys(byName).sort(), ['Button', 'Input', 'Legacy']);
  assert.equal(byName.Button!.status, 'modified');
  assert.deepEqual(byName.Button!.propsAdded, ['variant', 'size?']);
  assert.deepEqual(byName.Button!.propsRemoved, ['kind']);
  assert.deepEqual(byName.Button!.props, ['id?', 'variant', 'size?', 'onClick', 'children']);
  assert.equal(byName.Input!.status, 'added');
  assert.deepEqual(byName.Input!.props, ['label', 'error?', '...rest']);
  assert.equal(byName.Legacy!.status, 'removed');
  assert.deepEqual(byName.Legacy!.props, ['a']);
});

test('diffs classes per element, including cn() args, objects and templates', () => {
  const r = analyzeFrontend('src/ui.tsx', BEFORE, AFTER);
  assert.ok(r);
  const changes = r.classChanges.map((c) => [c.component, c.element, c.kind, c.added, c.removed]);
  assert.deepEqual(changes, [
    ['Button', 'button', 'changed', ['rounded-lg', 'text-sm'], ['rounded-md']],
    ['Input', 'label', 'added', ['block', 'gap-1'], []],
    ['Legacy', 'p', 'removed', [], ['text-sm']],
  ]);
  const button = r.classChanges[0]!;
  assert.equal(button.line, 14);
  assert.equal(button.side, 'new');
});

test('class components and default exports', () => {
  const before = `export default class Panel extends React.Component<{ open: boolean }> { render() { return <div className="a" /> } }`;
  const after = `export default class Panel extends React.Component<{ open: boolean; onClose: () => void }> { render() { return <div className="a b" /> } }`;
  const r = analyzeFrontend('Panel.tsx', before, after);
  assert.ok(r);
  assert.deepEqual(r.components.map((c) => [c.name, c.status, c.propsAdded]), [['Panel', 'modified', ['onClose']]]);
  assert.deepEqual(r.classChanges[0]?.added, ['b']);
  const anon = analyzeFrontend('Page.jsx', null, 'export default () => <main className="grid" />;');
  assert.deepEqual(anon?.components.map((c) => c.name), ['default export']);
});

test('plain .js with JSX, non-frontend files and no-op changes', () => {
  const r = analyzeFrontend('a.js', null, 'export function Hello({ name }) { return <h1 className="text-xl">{name}</h1>; }');
  assert.deepEqual(r?.components.map((c) => [c.name, c.status, c.props]), [['Hello', 'added', ['name']]]);
  assert.equal(analyzeFrontend('a.css', 'a{}', 'b{}'), null);
  assert.equal(analyzeFrontend('util.ts', 'x', 'y'), null);
  assert.equal(analyzeFrontend('x.tsx', 'const a = 1;', 'const a = 2;'), null);
});

test('unparseable source reports an error instead of throwing', () => {
  const r = analyzeFrontend('bad.jsx', null, 'export function X( { return <div className="a"> }');
  assert.match(r?.error ?? '', /^Could not parse/);
  assert.deepEqual(r?.components, []);
});

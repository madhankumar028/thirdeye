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
  const changes = r.classChanges.map((c) => [c.component, c.element, c.kind, c.added, c.removed, c.replaced]);
  assert.deepEqual(changes, [
    ['Button', 'button', 'changed', ['text-sm'], [], [{ from: 'rounded-md', to: 'rounded-lg' }]],
    ['Input', 'label', 'added', ['block', 'gap-1'], [], []],
    ['Legacy', 'p', 'removed', [], ['text-sm'], []],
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

const one = (before: string, after: string) => analyzeFrontend('x.tsx', before, after)?.classChanges ?? [];

test('tailwind: same utility and variant is one replacement; other variants stay separate', () => {
  const [c] = one(
    'export const A = () => <b className="p-2 md:p-4 text-sm text-gray-600 hover:bg-gray-100" />',
    'export const A = () => <b className="p-2 md:p-6 text-base text-gray-700 hover:bg-gray-200 lg:p-8" />',
  );
  assert.deepEqual(c?.replaced, [
    { from: 'md:p-4', to: 'md:p-6' },
    { from: 'text-sm', to: 'text-base' },
    { from: 'text-gray-600', to: 'text-gray-700' },
    { from: 'hover:bg-gray-100', to: 'hover:bg-gray-200' },
  ]);
  assert.deepEqual(c?.added, ['lg:p-8']);
  assert.deepEqual(c?.removed, []);
});

test('tailwind: text size vs colour and border width vs colour are different properties', () => {
  const [c] = one(
    'export const A = () => <b className="text-sm border border-gray-200" />',
    'export const A = () => <b className="text-red-500 border-2 border-gray-200" />',
  );
  assert.deepEqual(c?.replaced, [{ from: 'border', to: 'border-2' }]);
  assert.deepEqual(c?.added, ['text-red-500']);
  assert.deepEqual(c?.removed, ['text-sm']);
});

test('tailwind: flags conflicts the change introduced, but not conditional alternatives', () => {
  const [c] = one(
    'export const A = ({ s }) => <b className={cn("p-2", s ? "text-xs" : "text-sm")} />',
    'export const A = ({ s }) => <b className={cn("p-2 p-4 md:p-2", s ? "text-xs" : "text-sm")} />',
  );
  assert.deepEqual(c?.conflicts, [['p-2', 'p-4']]);
  const [d] = one(
    'export const A = () => <b className="p-2 p-4" />',
    'export const A = () => <b className="p-2 p-4 mt-1" />',
  );
  assert.deepEqual(d?.conflicts, [], 'pre-existing conflict is not reported again');
});

test('tailwind: flags newly added arbitrary values', () => {
  const [c] = one(
    'export const A = () => <b className="p-4 w-[200px]" />',
    'export const A = () => <b className="p-[13px] w-[200px] bg-[#ff0000] md:[&>*]:mt-2" />',
  );
  assert.deepEqual(c?.arbitrary, ['p-[13px]', 'bg-[#ff0000]']);
  assert.deepEqual(c?.replaced, [{ from: 'p-4', to: 'p-[13px]' }]);
});

test('cva(): diffs base, each variant option and compound variants', () => {
  const before = `
import { cva } from 'class-variance-authority';
export const buttonVariants = cva('inline-flex rounded-md', {
  variants: {
    size: { sm: 'h-8 text-xs', md: 'h-10 text-sm' },
    intent: { primary: ['bg-blue-600', 'text-white'] },
  },
  compoundVariants: [{ size: 'sm', intent: 'primary', class: 'uppercase' }],
  defaultVariants: { size: 'md' },
});
export const Button = ({ size }) => <button className={buttonVariants({ size })} />;
`;
  const after = before
    .replace("'inline-flex rounded-md'", "'inline-flex rounded-lg'")
    .replace("sm: 'h-8 text-xs'", "sm: 'h-8 text-sm'")
    .replace("class: 'uppercase'", "class: 'uppercase tracking-wide'")
    .replace("intent: { primary: ['bg-blue-600', 'text-white'] }", "intent: { primary: ['bg-blue-600', 'text-white'], danger: 'bg-red-600 text-white' }");
  const changes = one(before, after);
  assert.deepEqual(
    changes.map((c) => [c.element, c.variant, c.kind, c.replaced.map((r) => `${r.from}>${r.to}`), c.added, c.removed]),
    [
      ['buttonVariants', 'base', 'changed', ['rounded-md>rounded-lg'], [], []],
      ['buttonVariants', 'size=sm', 'changed', ['text-xs>text-sm'], [], []],
      ['buttonVariants', 'intent=danger', 'added', [], ['bg-red-600', 'text-white'], []],
      ['buttonVariants', 'compound #1', 'changed', [], ['tracking-wide'], []],
    ],
  );
});

test('object keys only count as classes inside class joiners', () => {
  // button({ size }) and styles.x are not class lists: no bogus "size" or "variants" classes.
  assert.deepEqual(
    one(
      'export const A = ({ size }) => <b className={button({ size: "sm" })} />',
      'export const A = ({ size }) => <b className={button({ size: "md", tone })} />',
    ),
    [],
  );
  const [c] = one(
    'export const A = ({ on }) => <b className={clsx("p-2", { "font-bold": on })} />',
    'export const A = ({ on }) => <b className={clsx("p-2", { "font-semibold": on, [x]: y })} />',
  );
  assert.deepEqual(c?.replaced, [{ from: 'font-bold', to: 'font-semibold' }]);
});

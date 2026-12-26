/**
 * jsdom 31 internals lite builds on (dom.ts, html-pi.ts): the wrapper/impl utilities, tree and mutation helpers, and
 * custom element reactions. They are loaded from jsdom's own files, so they are the modules jsdom uses. jsdom is
 * pinned (package.json), and the tests cover every behaviour built on these.
 */
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);

// biome-ignore lint/suspicious/noExplicitAny: jsdom's internal objects are untyped.
export type Impl = any;

export interface JsdomInternals {
  utils: {
    implForWrapper(wrapper: unknown): Impl | null;
    wrapperForImpl(impl: Impl): unknown;
    tryImplForWrapper(value: unknown): Impl;
  };
  Node: {
    convert(globalObject: unknown, value: unknown, opts: { context: string }): Impl;
    isImpl(v: unknown): boolean;
  };
  DOMException: { create(globalObject: unknown, args: [string, string]): Error };
  ProcessingInstruction: { createImpl(globalObject: unknown, args: [], data: Record<string, unknown>): Impl };
  NODE_TYPE: Record<string, number>;
  treeHelpers: {
    appendChild(parent: Impl, node: Impl): void;
    insertBefore(reference: Impl, node: Impl): void;
    remove(node: Impl): void;
  };
  mutation: {
    MUTATION_TYPE: { CHARACTER_DATA: string; CHILD_LIST: string };
    queueMutationRecord(...args: unknown[]): void;
    queueTreeMutationRecord(target: Impl, added: Impl[], removed: Impl[], prev: Impl, next: Impl): void;
  };
  customElements: {
    ceReactionsPreSteps(): void;
    ceReactionsPostSteps(): void;
    enqueueCECallbackReaction(element: Impl, name: string, args: unknown[]): void;
  };
  shadow: {
    isShadowRoot(node: Impl): boolean;
    shadowIncludingRoot(node: Impl): Impl;
    assignSlot(node: Impl): void;
    assignSlotableForTree(root: Impl): void;
    assignSlotable(slot: Impl): void;
    signalSlotChange(slot: Impl): void;
    isSlot(node: Impl): boolean;
  };
  formControls: { updateRadioButtonGroupsForTreeChange(node: Impl, parent: Impl): void };
  windowProperties: { elementAttached(el: Impl): void; elementDetached(el: Impl): void };
  namedProperties: { isNamedPropertyElement(el: Impl): boolean };
  registryImpl: { prototype: Record<string, unknown> };
  functionConverter: { convert(globalObject: unknown, value: unknown, opts: { context: string }): unknown };
  /** jsdom's package root. */
  root: string;
}

let cached: JsdomInternals | undefined;

/** Loads the internals once. Throws when jsdom's layout is not the expected one. */
export function jsdomInternals(): JsdomInternals {
  if (cached) return cached;
  // jsdom's own entry first, so its internal modules initialise in their usual order.
  require('jsdom');
  const root = path.dirname(require.resolve('jsdom/package.json'));
  const lib = (p: string) => require(path.join(root, 'lib', p));
  cached = {
    utils: lib('generated/idl/webidl2js-internals.js'),
    Node: lib('generated/idl/Node.js'),
    DOMException: lib('generated/idl/DOMException.js'),
    ProcessingInstruction: lib('generated/idl/ProcessingInstruction.js'),
    NODE_TYPE: lib('jsdom/living/node-type.js'),
    treeHelpers: lib('jsdom/living/helpers/dom-tree.js'),
    mutation: lib('jsdom/living/helpers/mutation-observers.js'),
    customElements: lib('jsdom/living/helpers/custom-elements.js'),
    shadow: lib('jsdom/living/helpers/shadow-dom.js'),
    formControls: lib('jsdom/living/helpers/form-controls.js'),
    windowProperties: lib('jsdom/living/window-properties.js'),
    namedProperties: lib('jsdom/living/helpers/document-named-properties.js'),
    registryImpl: lib('jsdom/living/custom-elements/CustomElementRegistry-impl.js').implementation,
    functionConverter: lib('generated/idl/Function.js'),
    root,
  };
  return cached;
}

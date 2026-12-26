/**
 * HTML parsing and serialization methods jsdom 31 lacks or gets wrong, on a window before any page script runs
 * (install.ts), each for the browser versions that have it by compatibility data:
 *
 * - **Unclosed `<script>` from the fragment parser** (every version): the HTML parser's end-of-file step marks a
 *   `script` element that is still open as already started, so it never runs. jsdom does this for documents but not
 *   for `Range.createContextualFragment()`, whose scripts are otherwise runnable once inserted. Lite marks it.
 * - **`setHTMLUnsafe()`** on Element and ShadowRoot (`api.Element.setHTMLUnsafe`, `api.ShadowRoot.setHTMLUnsafe`,
 *   Chromium 124+): the HTML fragment parsing algorithm with the element (or the shadow host) as context, in HTML and
 *   XML documents alike, replacing the children of the element, its template contents or the shadow root. With
 *   `runScripts: true` (`..._options_runscripts_parameter`, Chromium 157+) the parsed scripts run once connected, as
 *   `createContextualFragment()`'s do (an unclosed one never runs); without it they are inert.
 * - **`Document.parseHTMLUnsafe()`** (`api.Document.parseHTMLUnsafe_static`, Chromium 124+): a new HTML document
 *   (`about:blank`, the caller's origin, scripting disabled) the markup is parsed into.
 * - **`getHTML()`** on Element and ShadowRoot (`api.Element.getHTML`, `api.ShadowRoot.getHTML`, Chromium 125+): the
 *   HTML fragment serialization, with the shadow roots named in `shadowRoots` written as `<template shadowrootmode>`.
 *
 * Not in lite: the Sanitizer API, so a `sanitizer` option (`..._options_sanitizer_parameter`, Chromium 146+) throws
 * a NotSupportedError instead of being ignored; Trusted Types; declarative shadow roots in the parser (jsdom's
 * parser makes a plain `template`); and jsdom's shadow roots have no `serializable` flag, so
 * `serializableShadowRoots: true` writes no shadow root by itself.
 */
import { available, type CompatTable } from './compat.js';
import { type Impl, type JsdomInternals, jsdomInternals } from './jsdom-internals.js';

type Win = Window & typeof globalThis;
type Fn = (...args: never[]) => unknown;

const HTML_NS = 'http://www.w3.org/1999/xhtml';
const ELEMENT = 1;
const DOCUMENT_FRAGMENT = 11;

export interface HtmlParsingFixes {
  /** Whether `createContextualFragment()` marks an unclosed script as already started. */
  unclosedScripts: boolean;
  /** Interfaces that got `setHTMLUnsafe()`. */
  setHTMLUnsafe: string[];
  /** Whether `Document.parseHTMLUnsafe()` was installed. */
  parseHTMLUnsafe: boolean;
  /** Interfaces that got `getHTML()`. */
  getHTML: string[];
}

const supported = (table: CompatTable | undefined, id: string) => !!table && available(table.support.get(id) ?? 'no');

/** A method of the window realm. */
function defineMethod(win: Win, target: object, name: string, fn: Fn, length: number): void {
  Object.defineProperty(fn, 'length', { value: length });
  Object.setPrototypeOf(fn, win.Function.prototype);
  Object.defineProperty(target, name, { value: fn, writable: true, enumerable: true, configurable: true });
}

function argCount(win: Win, iface: string, op: string, need: number, got: number): void {
  if (got < need) {
    throw new win.TypeError(
      `Failed to execute '${op}' on '${iface}': ${need} argument${need === 1 ? '' : 's'} required, but only ${got} present.`,
    );
  }
}

function domString(win: Win, v: unknown): string {
  if (typeof v === 'symbol') throw new win.TypeError('Cannot convert a Symbol value to a string');
  return String(v);
}

/** A Web IDL dictionary argument: undefined and null are empty; other non-objects are a TypeError. */
function dictionary(win: Win, iface: string, op: string, type: string, v: unknown): Record<string, unknown> {
  if (v === undefined || v === null) return {};
  if (typeof v !== 'object' && typeof v !== 'function') {
    throw new win.TypeError(`Failed to execute '${op}' on '${iface}': The provided value is not of type '${type}'.`);
  }
  return v as Record<string, unknown>;
}

const isHtmlTemplate = (n: Impl) => n._localName === 'template' && n._namespaceURI === HTML_NS;
const isHtmlScript = (n: Impl) => n.nodeType === ELEMENT && n._localName === 'script' && n._namespaceURI === HTML_NS;

// ---------------------------------------------------------------------------------------------------------------
// Unclosed scripts
// ---------------------------------------------------------------------------------------------------------------

/**
 * The tree-order index (template contents included) of the HTML `script` element still open at the end of the
 * markup when it is fragment-parsed in `context`, or -1. jsdom's tree adapter does not report script end tags in
 * fragments, so the markup is parsed a second time with parse5's default tree adapter, which does.
 */
function unclosedScriptIndex(js: JsdomInternals, markup: string, context: Impl): number {
  if (!/<script/i.test(markup)) return -1;
  const ta = js.parse5.defaultTreeAdapter as unknown as {
    createElement(tag: string, ns: string, attrs: []): Impl;
  };
  const ctx = ta.createElement(context._localName, context._namespaceURI, []);
  const scriptingEnabled = context._ownerDocument?._parseOptions?.scriptingEnabled !== false;
  const parser = js.parse5.Parser.getFragmentParser(ctx, { treeAdapter: ta, scriptingEnabled });
  const closed = new Set<unknown>();
  parser.scriptHandler = (el: unknown) => closed.add(el);
  parser.tokenizer.write(markup, true);
  const fragment = parser.getFragment();
  let i = 0;
  let found = -1;
  const walk = (node: Impl) => {
    for (const c of node.childNodes ?? []) {
      if (c.tagName === 'script' && c.namespaceURI === HTML_NS) {
        if (!closed.has(c)) found = i;
        i++;
      }
      if (c.content) walk(c.content);
      walk(c);
    }
  };
  walk(fragment);
  return found;
}

/** Marks the script `unclosedScriptIndex` found in a jsdom fragment as already started. */
function markUnclosedScript(js: JsdomInternals, fragment: Impl, markup: string, context: Impl): void {
  const index = unclosedScriptIndex(js, markup, context);
  if (index < 0) return;
  let i = 0;
  const walk = (node: Impl): boolean => {
    for (const c of node._childrenToArray()) {
      if (isHtmlScript(c)) {
        if (i === index) {
          c._markAsAlreadyStarted();
          return true;
        }
        i++;
      }
      if (c.nodeType === ELEMENT && isHtmlTemplate(c) && walk(c._templateContents)) return true;
      if (walk(c)) return true;
    }
    return false;
  };
  walk(fragment);
}

function installUnclosedScripts(win: Win, js: JsdomInternals): boolean {
  const proto = win.Range?.prototype as unknown as Record<string, unknown> | undefined;
  const original = proto?.createContextualFragment as ((this: unknown, s: unknown) => unknown) | undefined;
  if (!proto || typeof original !== 'function') return false;
  const createContextualFragment = function createContextualFragment(this: unknown, ...args: unknown[]) {
    const result = original.apply(this, args as [unknown]);
    const range = js.utils.implForWrapper(this);
    const fragment = js.utils.implForWrapper(result);
    if (!range || !fragment || args.length === 0) return result;
    const node = range._start.node;
    let element = node.nodeType === ELEMENT ? node : node.parentNode?.nodeType === ELEMENT ? node.parentNode : null;
    const doc = node.nodeType === 9 ? node : node._ownerDocument;
    if (doc._parsingMode !== 'html') return result;
    if (element === null || (element._localName === 'html' && element._namespaceURI === HTML_NS)) {
      element = { _localName: 'body', _namespaceURI: HTML_NS, _ownerDocument: doc };
    }
    markUnclosedScript(js, fragment, domString(win, args[0]), element);
    return result;
  };
  defineMethod(win, proto, 'createContextualFragment', createContextualFragment as Fn, 1);
  return true;
}

// ---------------------------------------------------------------------------------------------------------------
// setHTMLUnsafe and Document.parseHTMLUnsafe
// ---------------------------------------------------------------------------------------------------------------

function sanitizerUnavailable(win: Win, js: JsdomInternals, iface: string, op: string): Error {
  return js.DOMException.create(win, [
    `Failed to execute '${op}' on '${iface}': the Sanitizer API is not available in lite mode.`,
    'NotSupportedError',
  ]);
}

function installSetHTMLUnsafe(win: Win, js: JsdomInternals, table: CompatTable | undefined, iface: string): boolean {
  const proto = (win as unknown as Record<string, { prototype: object } | undefined>)[iface]?.prototype;
  if (!proto) return false;
  const runScriptsOption = supported(table, `api.${iface}.setHTMLUnsafe.options_runscripts_parameter`);
  const sanitizerOption = supported(table, `api.${iface}.setHTMLUnsafe.options_sanitizer_parameter`);
  const setHTMLUnsafe = function setHTMLUnsafe(this: unknown, ...args: unknown[]) {
    const impl = js.utils.implForWrapper(this);
    const ok = !!impl && (iface === 'Element' ? impl.nodeType === ELEMENT : js.shadow.isShadowRoot(impl) === true);
    if (!ok) throw new win.TypeError('Illegal invocation');
    argCount(win, iface, 'setHTMLUnsafe', 1, args.length);
    const markup = domString(win, args[0]);
    const options = dictionary(win, iface, 'setHTMLUnsafe', 'SetHTMLUnsafeOptions', args[1]);
    const runScripts = runScriptsOption && !!options.runScripts;
    if (sanitizerOption && options.sanitizer !== undefined) throw sanitizerUnavailable(win, js, iface, 'setHTMLUnsafe');
    const context = iface === 'Element' ? impl : impl.host;
    const target = iface === 'Element' && isHtmlTemplate(impl) ? impl._templateContents : impl;
    js.customElements.ceReactionsPreSteps();
    try {
      const fragment = js.htmlParser.parseFragment(markup, context, runScripts ? 'Fragment' : 'Inert');
      if (runScripts) markUnclosedScript(js, fragment, markup, context);
      target._replaceAll(fragment);
    } finally {
      js.customElements.ceReactionsPostSteps();
    }
  };
  defineMethod(win, proto, 'setHTMLUnsafe', setHTMLUnsafe as Fn, 1);
  return true;
}

function installParseHTMLUnsafe(win: Win, js: JsdomInternals): boolean {
  const Document = win.Document as unknown as Record<string, unknown> | undefined;
  if (!Document) return false;
  const parseHTMLUnsafe = function parseHTMLUnsafe(...args: unknown[]) {
    argCount(win, 'Document', 'parseHTMLUnsafe', 1, args.length);
    const markup = domString(win, args[0]);
    dictionary(win, 'Document', 'parseHTMLUnsafe', 'SetHTMLUnsafeOptions', args[1]);
    const creator = js.utils.implForWrapper(win.document);
    const doc = js.Document.createImpl(win, [], {
      options: {
        parsingMode: 'html',
        encoding: 'UTF-8',
        contentType: 'text/html',
        scriptingDisabled: true,
        url: 'about:blank',
      },
    });
    if (creator) doc._origin = creator._origin;
    js.htmlParser.parseIntoDocument(markup, doc);
    return js.utils.wrapperForImpl(doc);
  };
  Object.defineProperty(parseHTMLUnsafe, 'length', { value: 1 });
  Object.setPrototypeOf(parseHTMLUnsafe, win.Function.prototype);
  Object.defineProperty(Document, 'parseHTMLUnsafe', {
    value: parseHTMLUnsafe,
    writable: true,
    enumerable: true,
    configurable: true,
  });
  return true;
}

// ---------------------------------------------------------------------------------------------------------------
// getHTML
// ---------------------------------------------------------------------------------------------------------------

/** A shadow root written into the serialization as a `template` element. */
interface ShadowTemplate {
  shadow: Impl;
}

/**
 * The HTML fragment serialization of `node`'s children (or template contents), writing each shadow root in
 * `include` as a `<template shadowrootmode>` before its host's children.
 */
export function serializeHtml(js: JsdomInternals, node: Impl, include: (shadow: Impl) => boolean): string {
  const base = js.serializationAdapter as Record<string, (n: Impl) => unknown>;
  const synthetic = new WeakMap<object, ShadowTemplate>();
  const call = (name: string, n: Impl) => (base[name] as (n: Impl) => unknown)(n);
  const adapter: Record<string, (n: Impl) => unknown> = {
    ...base,
    getChildNodes(n) {
      if (synthetic.has(n)) return [];
      const kids = call('getChildNodes', n) as Impl[];
      const shadow = n.nodeType === ELEMENT ? n._shadowRoot : null;
      if (shadow && include(shadow)) {
        const t = {};
        synthetic.set(t, { shadow });
        return [t, ...kids];
      }
      return kids;
    },
    getTemplateContent(n) {
      const s = synthetic.get(n);
      return s ? s.shadow : call('getTemplateContent', n);
    },
    getAttrList(n) {
      const s = synthetic.get(n);
      return s
        ? [{ name: 'shadowrootmode', value: s.shadow._mode, namespace: null, prefix: null }]
        : call('getAttrList', n);
    },
    getTagName: (n) => (synthetic.has(n) ? 'template' : call('getTagName', n)),
    getNamespaceURI: (n) => (synthetic.has(n) ? HTML_NS : call('getNamespaceURI', n)),
    isElementNode: (n) => synthetic.has(n) || (call('isElementNode', n) as boolean),
    isTextNode: (n) => !synthetic.has(n) && (call('isTextNode', n) as boolean),
    isCommentNode: (n) => !synthetic.has(n) && (call('isCommentNode', n) as boolean),
    isDocumentTypeNode: (n) => !synthetic.has(n) && (call('isDocumentTypeNode', n) as boolean),
  };
  const doc = node._ownerDocument;
  return js.parse5.serialize(node, { ...(doc?._parseOptions ?? {}), treeAdapter: adapter });
}

function installGetHTML(win: Win, js: JsdomInternals, iface: string): boolean {
  const proto = (win as unknown as Record<string, { prototype: object } | undefined>)[iface]?.prototype;
  if (!proto) return false;
  const getHTML = function getHTML(this: unknown, ...args: unknown[]) {
    const impl = js.utils.implForWrapper(this);
    const ok = !!impl && (iface === 'Element' ? impl.nodeType === ELEMENT : js.shadow.isShadowRoot(impl) === true);
    if (!ok) throw new win.TypeError('Illegal invocation');
    const options = dictionary(win, iface, 'getHTML', 'GetHTMLOptions', args[0]);
    const serializable = !!options.serializableShadowRoots;
    const roots = new Set<Impl>();
    if (options.shadowRoots !== undefined) {
      const list = options.shadowRoots;
      if (
        typeof list !== 'object' ||
        list === null ||
        typeof (list as Iterable<unknown>)[Symbol.iterator] !== 'function'
      ) {
        throw new win.TypeError(
          `Failed to execute 'getHTML' on '${iface}': Failed to read the 'shadowRoots' property from 'GetHTMLOptions': The provided value cannot be converted to a sequence.`,
        );
      }
      for (const r of list as Iterable<unknown>) {
        const ri = js.utils.implForWrapper(r);
        if (!ri || ri.nodeType !== DOCUMENT_FRAGMENT || js.shadow.isShadowRoot(ri) !== true) {
          throw new win.TypeError(
            `Failed to execute 'getHTML' on '${iface}': Failed to read the 'shadowRoots' property from 'GetHTMLOptions': Failed to convert value to 'ShadowRoot'.`,
          );
        }
        roots.add(ri);
      }
    }
    return serializeHtml(js, impl, (shadow) => roots.has(shadow) || (serializable && shadow._serializable === true));
  };
  defineMethod(win, proto, 'getHTML', getHTML as Fn, 0);
  return true;
}

/** Installs the parsing and serialization methods the version has. */
export function installHtmlParsing(win: Win, table: CompatTable | undefined): HtmlParsingFixes {
  const out: HtmlParsingFixes = { unclosedScripts: false, setHTMLUnsafe: [], parseHTMLUnsafe: false, getHTML: [] };
  let js: JsdomInternals;
  try {
    js = jsdomInternals();
  } catch {
    return out;
  }
  out.unclosedScripts = installUnclosedScripts(win, js);
  for (const iface of ['Element', 'ShadowRoot']) {
    if (supported(table, `api.${iface}.setHTMLUnsafe`) && installSetHTMLUnsafe(win, js, table, iface)) {
      out.setHTMLUnsafe.push(iface);
    }
    if (supported(table, `api.${iface}.getHTML`) && installGetHTML(win, js, iface)) out.getHTML.push(iface);
  }
  out.parseHTMLUnsafe = supported(table, 'api.Document.parseHTMLUnsafe_static') && installParseHTMLUnsafe(win, js);
  return out;
}

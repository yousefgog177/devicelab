/**
 * DOM behaviour lite adds to or corrects in jsdom 31, on a window before any page script runs (install.ts), each for
 * the browser versions that have it by compatibility data:
 *
 * - **`Node.compareDocumentPosition()` across trees.** jsdom answers DISCONNECTED | IMPLEMENTATION_SPECIFIC |
 *   FOLLOWING in both directions, which breaks the DOM's requirement that the order be consistent. Lite orders as
 *   Chromium does: nodes of different documents by the nodes themselves, nodes of one document in different trees by
 *   their roots, the later of the two (lite: the later seen) preceding. Every version.
 * - **ProcessingInstruction attributes** (`api.ProcessingInstruction.getAttribute` ..., Chromium 150+): pseudo-
 *   attributes parsed from the data (W3C xml-stylesheet rules), with `getAttribute`, `getAttributeNames`,
 *   `hasAttribute`, `hasAttributes`, `removeAttribute`, `setAttribute` and `toggleAttribute`. Where Chromium 159
 *   departs from the DOM proposal, lite does what Chromium does: names are checked as attribute local names (not
 *   XML `Name`), values are not checked, literal tabs and newlines in parsed values become spaces, data after a `>`
 *   that follows the attributes is ignored, the data is written with the document's attribute-value escaping
 *   (`&nbsp;` in HTML, `&#9;` `&#10;` `&#13;` in XML), and setting attributes does not move live ranges inside the
 *   data. Chromium's attribute order after re-parsing (a hash order) is not reproduced: lite keeps data order.
 * - **`moveBefore()`** on Element, Document and DocumentFragment (`api.*.moveBefore`, Chromium 133+): the DOM "move"
 *   algorithm, with jsdom's tree, live range, NodeIterator, slot, id-cache, radio-group and mutation-record upkeep,
 *   and no removing or insertion steps (focus, iframes and element state are kept). Custom elements get
 *   `connectedMoveCallback`, or `disconnectedCallback` then `connectedCallback` when they have none.
 */
import { available, type CompatTable } from './compat.js';
import { type Impl, type JsdomInternals, jsdomInternals } from './jsdom-internals.js';

type Win = Window & typeof globalThis;

const ELEMENT = 1;
const ATTRIBUTE = 2;
const TEXT = 3;
const CDATA = 4;
const PROCESSING_INSTRUCTION = 7;
const COMMENT = 8;
const DOCUMENT = 9;
const DOCUMENT_TYPE = 10;
const DOCUMENT_FRAGMENT = 11;

export interface DomFixes {
  compareDocumentPosition: boolean;
  processingInstructionAttributes: boolean;
  moveBefore: string[];
}

const supported = (table: CompatTable | undefined, id: string) => !!table && available(table.support.get(id) ?? 'no');

function defineMethod(target: object, name: string, fn: (...args: never[]) => unknown, length: number): void {
  Object.defineProperty(fn, 'length', { value: length });
  Object.defineProperty(target, name, { value: fn, writable: true, enumerable: true, configurable: true });
}

function argCount(win: Win, iface: string, op: string, need: number, got: number): void {
  if (got < need) {
    throw new win.TypeError(
      `Failed to execute '${op}' on '${iface}': ${need} argument${need === 1 ? '' : 's'} required, but only ${got} present.`,
    );
  }
}

/** Web IDL DOMString conversion in the window realm. */
function domString(win: Win, v: unknown): string {
  if (typeof v === 'symbol') throw new win.TypeError('Cannot convert a Symbol value to a string');
  return String(v);
}

// ---------------------------------------------------------------------------------------------------------------
// compareDocumentPosition
// ---------------------------------------------------------------------------------------------------------------

/** First-seen order of nodes, shared by all windows (an order between documents must hold across windows too). */
const order = new WeakMap<object, number>();
let nextOrder = 0;
const orderOf = (n: object) => {
  let v = order.get(n);
  if (v === undefined) {
    v = ++nextOrder;
    order.set(n, v);
  }
  return v;
};

function installCompareDocumentPosition(win: Win, js: JsdomInternals): void {
  const proto = win.Node.prototype as unknown as Record<string, unknown>;
  const original = proto.compareDocumentPosition as (this: unknown, ...args: unknown[]) => number;
  if (typeof original !== 'function') return;
  // The window's document comes before anything its scripts create, as in allocation order.
  const doc = js.utils.implForWrapper(win.document);
  if (doc) orderOf(doc);
  const compareDocumentPosition = function compareDocumentPosition(this: unknown, ...args: unknown[]) {
    const result = original.apply(this, args);
    if (!(result & 1)) return result;
    const a = js.utils.implForWrapper(this);
    const b = js.utils.implForWrapper(args[0]);
    if (!a || !b) return result;
    const start = (n: Impl): Impl | null => (n.nodeType === ATTRIBUTE ? n._element : n);
    const sa = start(a);
    const sb = start(b);
    let ka: object = a;
    let kb: object = b;
    if (sa && sb && sa._ownerDocument === sb._ownerDocument) {
      ka = sa.getRootNode({});
      kb = sb.getRootNode({});
      if (ka === kb) {
        ka = a;
        kb = b;
      }
    }
    return 1 | 32 | (orderOf(ka) > orderOf(kb) ? 2 : 4);
  };
  defineMethod(proto, 'compareDocumentPosition', compareDocumentPosition, 1);
}

// ---------------------------------------------------------------------------------------------------------------
// ProcessingInstruction attributes
// ---------------------------------------------------------------------------------------------------------------

const NAME_START =
  ':A-Z_a-z\\u{C0}-\\u{D6}\\u{D8}-\\u{F6}\\u{F8}-\\u{2FF}\\u{370}-\\u{37D}\\u{37F}-\\u{1FFF}\\u{200C}-\\u{200D}' +
  '\\u{2070}-\\u{218F}\\u{2C00}-\\u{2FEF}\\u{3001}-\\u{D7FF}\\u{F900}-\\u{FDCF}\\u{FDF0}-\\u{FFFD}\\u{10000}-\\u{EFFFF}';
const NAME_CHAR = `${NAME_START}\\-.0-9\\u{B7}\\u{300}-\\u{36F}\\u{203F}-\\u{2040}`;
const XML_NAME = new RegExp(`[${NAME_START}][${NAME_CHAR}]*`, 'uy');
/** XML `Char`. */
const isXmlChar = (cp: number) =>
  cp === 0x9 ||
  cp === 0xa ||
  cp === 0xd ||
  (cp >= 0x20 && cp <= 0xd7ff) ||
  (cp >= 0xe000 && cp <= 0xfffd) ||
  (cp >= 0x10000 && cp <= 0x10ffff);
const isS = (c: string | undefined) => c === ' ' || c === '\t' || c === '\n' || c === '\r';
const PREDEFINED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

type Attrs = [string, string][];

/**
 * Pseudo-attributes of PI data (W3C xml-stylesheet `PseudoAtts`, as Chromium 159 parses them), or [] when the data
 * does not match.
 */
export function parsePseudoAttributes(data: string): Attrs {
  const out: Attrs = [];
  const seen = new Set<string>();
  let i = 0;
  const n = data.length;
  const skipS = () => {
    const from = i;
    while (i < n && isS(data[i])) i++;
    return i > from;
  };
  skipS();
  let first = true;
  for (;;) {
    if (i >= n || data[i] === '>') return out;
    if (!first && !isS(data[i - 1])) return [];
    first = false;
    XML_NAME.lastIndex = i;
    const m = XML_NAME.exec(data);
    if (!m) return [];
    const name = m[0];
    i += name.length;
    skipS();
    if (data[i] !== '=') return [];
    i++;
    skipS();
    const quote = data[i];
    if (quote !== '"' && quote !== "'") return [];
    i++;
    let value = '';
    for (;;) {
      if (i >= n) return [];
      const c = data[i] as string;
      if (c === quote) {
        i++;
        break;
      }
      if (c === '<') return [];
      if (c === '&') {
        const ref = /^&(?:#([0-9]+)|#x([0-9a-fA-F]+)|([a-z]+));/.exec(data.slice(i, i + 40));
        if (!ref) return [];
        if (ref[3] !== undefined) {
          const ch = PREDEFINED[ref[3]];
          if (ch === undefined) return [];
          value += ch;
        } else {
          const cp = ref[1] !== undefined ? Number.parseInt(ref[1], 10) : Number.parseInt(ref[2] as string, 16);
          if (!Number.isFinite(cp) || !isXmlChar(cp)) return [];
          value += String.fromCodePoint(cp);
        }
        i += ref[0].length;
        continue;
      }
      const cp = data.codePointAt(i) as number;
      if (!isXmlChar(cp)) return [];
      if (c === '\r' && data[i + 1] === '\n') i++;
      value += c === '\t' || c === '\n' || c === '\r' ? ' ' : String.fromCodePoint(cp);
      i += cp > 0xffff ? 2 : 1;
    }
    if (seen.has(name)) return [];
    seen.add(name);
    out.push([name, value]);
    skipS();
  }
}

/** Chromium's check for attribute names (a valid attribute local name). */
const validAttributeName = (name: string) => name !== '' && !/[\t\n\f\r \0/=>]/.test(name);

function serializePseudoAttributes(attrs: Attrs, html: boolean): string {
  const esc = (v: string) => {
    let s = v.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
    if (html) s = s.replaceAll('\u00A0', '&nbsp;');
    else s = s.replaceAll('\t', '&#9;').replaceAll('\n', '&#10;').replaceAll('\r', '&#13;');
    return s;
  };
  return attrs.map(([k, v]) => `${k}="${esc(v)}"`).join(' ');
}

/** The attribute list of a PI, by impl: the one written by the last attribute change while the data is unchanged. */
const piAttributes = new WeakMap<object, { data: string; attrs: Attrs }>();

function attributesOf(pi: Impl): Attrs {
  const data = pi._data as string;
  const cached = piAttributes.get(pi);
  if (cached && cached.data === data) return cached.attrs;
  const attrs = parsePseudoAttributes(data);
  piAttributes.set(pi, { data, attrs });
  return attrs;
}

/** Writes the attributes into the data as Chromium does: one characterData record, live ranges left in place. */
function writeAttributes(pi: Impl, attrs: Attrs, js: JsdomInternals): void {
  const doc = pi._ownerDocument;
  const data = serializePseudoAttributes(attrs, doc._parsingMode === 'html');
  const old = pi._data as string;
  js.mutation.queueMutationRecord(js.mutation.MUTATION_TYPE.CHARACTER_DATA, pi, null, null, old, [], [], null, null);
  pi._data = data;
  doc._xpathVersion++;
  for (const range of pi._liveRanges()) {
    if (range._start.node === pi && range._start.offset > data.length) range._setLiveRangeStart(pi, data.length);
    if (range._end.node === pi && range._end.offset > data.length) range._setLiveRangeEnd(pi, data.length);
  }
  piAttributes.set(pi, { data, attrs });
  pi.parentNode?._childrenChangedSteps();
}

function installPiAttributes(win: Win, js: JsdomInternals): boolean {
  const proto = win.ProcessingInstruction?.prototype as unknown as Record<string, unknown> | undefined;
  if (!proto) return false;
  const I = 'ProcessingInstruction';
  const piOf = (self: unknown): Impl => {
    const impl = js.utils.implForWrapper(self);
    if (!impl || impl.nodeType !== PROCESSING_INSTRUCTION) throw new win.TypeError('Illegal invocation');
    return impl;
  };
  const checkName = (op: string, name: string) => {
    if (!validAttributeName(name)) {
      throw js.DOMException.create(win, [
        `Failed to execute '${op}' on '${I}': '${name}' is not a valid attribute name.`,
        'InvalidCharacterError',
      ]);
    }
  };
  const methods = {
    getAttribute(this: unknown, ...args: unknown[]): string | null {
      const pi = piOf(this);
      argCount(win, I, 'getAttribute', 1, args.length);
      const name = domString(win, args[0]);
      return attributesOf(pi).find(([k]) => k === name)?.[1] ?? null;
    },
    getAttributeNames(this: unknown): string[] {
      const pi = piOf(this);
      return win.Array.from(attributesOf(pi), ([k]) => k);
    },
    hasAttribute(this: unknown, ...args: unknown[]): boolean {
      const pi = piOf(this);
      argCount(win, I, 'hasAttribute', 1, args.length);
      const name = domString(win, args[0]);
      return attributesOf(pi).some(([k]) => k === name);
    },
    hasAttributes(this: unknown): boolean {
      return attributesOf(piOf(this)).length > 0;
    },
    removeAttribute(this: unknown, ...args: unknown[]): void {
      const pi = piOf(this);
      argCount(win, I, 'removeAttribute', 1, args.length);
      const name = domString(win, args[0]);
      const attrs = attributesOf(pi);
      if (!attrs.some(([k]) => k === name)) return;
      writeAttributes(
        pi,
        attrs.filter(([k]) => k !== name),
        js,
      );
    },
    setAttribute(this: unknown, ...args: unknown[]): void {
      const pi = piOf(this);
      argCount(win, I, 'setAttribute', 2, args.length);
      const name = domString(win, args[0]);
      const value = domString(win, args[1]);
      checkName('setAttribute', name);
      const attrs = attributesOf(pi).map(([k, v]): [string, string] => [k, k === name ? value : v]);
      if (!attrs.some(([k]) => k === name)) attrs.push([name, value]);
      writeAttributes(pi, attrs, js);
    },
    toggleAttribute(this: unknown, ...args: unknown[]): boolean {
      const pi = piOf(this);
      argCount(win, I, 'toggleAttribute', 1, args.length);
      const name = domString(win, args[0]);
      const force = args.length > 1 && args[1] !== undefined ? Boolean(args[1]) : undefined;
      checkName('toggleAttribute', name);
      const attrs = attributesOf(pi);
      const has = attrs.some(([k]) => k === name);
      if (!has) {
        if (force === false) return false;
        writeAttributes(pi, [...attrs, [name, '']], js);
        return true;
      }
      if (force === true) return true;
      writeAttributes(
        pi,
        attrs.filter(([k]) => k !== name),
        js,
      );
      return false;
    },
  };
  const lengths: Record<string, number> = {
    getAttribute: 1,
    getAttributeNames: 0,
    hasAttribute: 1,
    hasAttributes: 0,
    removeAttribute: 1,
    setAttribute: 2,
    toggleAttribute: 1,
  };
  for (const [k, fn] of Object.entries(methods)) defineMethod(proto, k, fn, lengths[k] ?? 0);
  return true;
}

// ---------------------------------------------------------------------------------------------------------------
// moveBefore
// ---------------------------------------------------------------------------------------------------------------

/** Global objects whose custom element definitions read `connectedMoveCallback`. */
const moveCallbackWindows = new WeakSet<object>();
let registryPatched = false;

function patchRegistry(js: JsdomInternals): void {
  if (registryPatched) return;
  registryPatched = true;
  const proto = js.registryImpl.prototype as Record<string, unknown> & {
    define(this: Impl, name: string, ctor: unknown, options: unknown): unknown;
  };
  const define = proto.define;
  proto.define = function defineWithMoveCallback(this: Impl, name: string, ctor: unknown, options: unknown) {
    const r = define.call(this, name, ctor, options);
    const g = this._globalObject;
    if (moveCallbackWindows.has(g)) {
      const def = (this._customElementDefinitions as Impl[]).find((d) => d.name === name);
      if (def && !('connectedMoveCallback' in def.lifecycleCallbacks)) {
        const value = (def.objectReference as { prototype: Record<string, unknown> }).prototype.connectedMoveCallback;
        def.lifecycleCallbacks.connectedMoveCallback =
          value === undefined
            ? null
            : js.functionConverter.convert(g, value, { context: 'The lifecycle callback "connectedMoveCallback"' });
      }
    }
    return r;
  };
}

function updateDocumentCaches(js: JsdomInternals, root: Impl, inDocumentTree: boolean): void {
  const doc = root._ownerDocument;
  let named = false;
  for (const node of root._inclusiveDescendants()) {
    node._isInDocumentTree = inDocumentTree;
    if (node.nodeType !== ELEMENT) continue;
    named ||= js.namedProperties.isNamedPropertyElement(node);
    if (inDocumentTree) js.windowProperties.elementAttached(node);
    else js.windowProperties.elementDetached(node);
    const id = node.getAttributeNS(null, 'id');
    if (id) {
      if (inDocumentTree) doc._byIdCache.add(id, node);
      else doc._byIdCache.delete(id, node);
    }
  }
  if (named) doc._clearNamedPropertyCache();
}

function hostIncludingInclusiveAncestor(js: JsdomInternals, a: Impl, b: Impl): boolean {
  for (let n: Impl = b; n; ) {
    if (n === a) return true;
    n = n.parentNode ?? (js.shadow.isShadowRoot(n) ? n._host : null);
  }
  return false;
}

/** The DOM "move" algorithm (https://dom.spec.whatwg.org/#move). */
function move(win: Win, js: JsdomInternals, iface: string, node: Impl, parent: Impl, child: Impl | null): void {
  const hierarchy = (msg: string) =>
    js.DOMException.create(win, [`Failed to execute 'moveBefore' on '${iface}': ${msg}`, 'HierarchyRequestError']);
  const invalid = 'State-preserving atomic move cannot be performed on nodes participating in an invalid hierarchy.';
  if (js.shadow.shadowIncludingRoot(parent) !== js.shadow.shadowIncludingRoot(node)) throw hierarchy(invalid);
  if (hostIncludingInclusiveAncestor(js, node, parent)) throw hierarchy('The new child element contains the parent.');
  if (child !== null && child.parentNode !== parent) {
    throw js.DOMException.create(win, [
      `Failed to execute 'moveBefore' on '${iface}': The node before which the new node is to be inserted is not a child of this node.`,
      'NotFoundError',
    ]);
  }
  const t = node.nodeType;
  if (t !== ELEMENT && t !== TEXT && t !== CDATA && t !== PROCESSING_INSTRUCTION && t !== COMMENT) {
    throw hierarchy(invalid);
  }
  if ((t === TEXT || t === CDATA) && parent.nodeType === DOCUMENT) throw hierarchy(invalid);
  if (parent.nodeType === DOCUMENT && t === ELEMENT) {
    const children: Impl[] = parent._childrenToArray();
    const docTypeAfter =
      child !== null && children.slice(children.indexOf(child)).some((c) => c.nodeType === DOCUMENT_TYPE);
    if (
      children.some((c) => c.nodeType === ELEMENT && c !== node) ||
      child?.nodeType === DOCUMENT_TYPE ||
      docTypeAfter
    ) {
      throw hierarchy('Only one element on document allowed.');
    }
  }
  const oldParent: Impl = node.parentNode;
  if (!oldParent) throw hierarchy(invalid);

  // Removal half: live ranges, NodeIterators, the tree, slots, caches.
  const index: number = node._treeIndex();
  let hasSlot = false;
  for (const d of node._inclusiveDescendants()) {
    if (js.shadow.isSlot(d)) hasSlot = true;
    for (const range of d._liveRanges()) {
      if (range._start.node === d) range._setLiveRangeStart(oldParent, index);
      if (range._end.node === d) range._setLiveRangeEnd(oldParent, index);
    }
  }
  for (const range of oldParent._liveRanges()) {
    if (range._start.node === oldParent && range._start.offset > index)
      range._setLiveRangeStart(oldParent, range._start.offset - 1);
    if (range._end.node === oldParent && range._end.offset > index)
      range._setLiveRangeEnd(oldParent, range._end.offset - 1);
  }
  for (const iterator of node._ownerDocument._workingNodeIterators) iterator._preRemoveSteps(node);
  const oldPrevious = node.previousSibling;
  const oldNext = node.nextSibling;
  const wasInDocumentTree = !!node._isInDocumentTree;
  js.treeHelpers.remove(node);
  node._cachedRoot = null;
  for (const d of node._shadowIncludingDescendants()) d._cachedRoot = null;
  if (node._assignedSlot) js.shadow.assignSlotable(node._assignedSlot);
  if (
    js.shadow.isSlot(oldParent) &&
    oldParent._assignedNodes.length === 0 &&
    js.shadow.isShadowRoot(oldParent.getRootNode({}))
  )
    js.shadow.signalSlotChange(oldParent);
  if (hasSlot) {
    js.shadow.assignSlotableForTree(oldParent.getRootNode({}));
    js.shadow.assignSlotableForTree(node);
  }
  oldParent._ownerDocument._xpathVersion++;
  oldParent._invalidateCaches();

  // Insertion half.
  if (child !== null) {
    const childIndex: number = child._treeIndex();
    for (const range of parent._liveRanges()) {
      if (range._start.node === parent && range._start.offset > childIndex)
        range._setLiveRangeStart(parent, range._start.offset + 1);
      if (range._end.node === parent && range._end.offset > childIndex)
        range._setLiveRangeEnd(parent, range._end.offset + 1);
    }
  }
  const newPrevious = child ? child.previousSibling : parent.lastChild;
  if (child === null) js.treeHelpers.appendChild(parent, node);
  else js.treeHelpers.insertBefore(child, node);
  if (parent.nodeType === ELEMENT && parent._shadowRoot !== null && (t === ELEMENT || t === TEXT))
    js.shadow.assignSlot(node);
  if (js.shadow.isSlot(parent) && parent._assignedNodes.length === 0 && js.shadow.isShadowRoot(parent.getRootNode({})))
    js.shadow.signalSlotChange(parent);
  const root = node.getRootNode({});
  if (js.shadow.isShadowRoot(root)) js.shadow.assignSlotableForTree(root);
  parent._ownerDocument._xpathVersion++;
  parent._invalidateCaches();
  const inDocumentTree = !!parent._isInDocumentTree;
  if (wasInDocumentTree !== inDocumentTree) updateDocumentCaches(js, node, inDocumentTree);
  js.formControls.updateRadioButtonGroupsForTreeChange(node, oldParent);
  js.formControls.updateRadioButtonGroupsForTreeChange(node, parent);

  // Custom element move reactions (no removing or insertion steps run).
  for (const d of node._shadowIncludingInclusiveDescendants()) {
    if (d.nodeType !== ELEMENT || d._ceState !== 'custom' || !d.isConnected) continue;
    if (d._ceDefinition?.lifecycleCallbacks?.connectedMoveCallback) {
      js.customElements.enqueueCECallbackReaction(d, 'connectedMoveCallback', []);
    } else {
      js.customElements.enqueueCECallbackReaction(d, 'disconnectedCallback', []);
      js.customElements.enqueueCECallbackReaction(d, 'connectedCallback', []);
    }
  }
  js.mutation.queueTreeMutationRecord(oldParent, [], [node], oldPrevious, oldNext);
  js.mutation.queueTreeMutationRecord(parent, [node], [], newPrevious, child);
  oldParent._childrenChangedSteps();
  parent._childrenChangedSteps();
}

function installMoveBefore(win: Win, js: JsdomInternals, table: CompatTable | undefined): string[] {
  const out: string[] = [];
  const targets: [string, number[]][] = [
    ['Element', [ELEMENT]],
    ['Document', [DOCUMENT]],
    ['DocumentFragment', [DOCUMENT_FRAGMENT]],
  ];
  for (const [iface, types] of targets) {
    const id = `api.${iface}.moveBefore`;
    if (!supported(table, id)) continue;
    const proto = (win as unknown as Record<string, { prototype?: object } | undefined>)[iface]?.prototype;
    if (!proto) continue;
    const moveBefore = function moveBefore(this: unknown, ...args: unknown[]): void {
      const parent = js.utils.implForWrapper(this);
      if (!parent || !types.includes(parent.nodeType)) throw new win.TypeError('Illegal invocation');
      argCount(win, iface, 'moveBefore', 2, args.length);
      const node = js.Node.convert(win, args[0], {
        context: `Failed to execute 'moveBefore' on '${iface}': parameter 1`,
      });
      const child =
        args[1] === null || args[1] === undefined
          ? null
          : js.Node.convert(win, args[1], { context: `Failed to execute 'moveBefore' on '${iface}': parameter 2` });
      js.customElements.ceReactionsPreSteps();
      try {
        move(win, js, iface, node, parent, child === node ? node.nextSibling : child);
      } finally {
        js.customElements.ceReactionsPostSteps();
      }
    };
    defineMethod(proto, 'moveBefore', moveBefore, 2);
    out.push(id);
  }
  if (out.length) {
    patchRegistry(js);
    moveCallbackWindows.add(win);
  }
  return out;
}

/** Installs lite's DOM additions and corrections on a window (before gating and before page scripts). */
export function installDomFixes(win: Win, table: CompatTable | undefined): DomFixes {
  const out: DomFixes = { compareDocumentPosition: false, processingInstructionAttributes: false, moveBefore: [] };
  let js: JsdomInternals;
  try {
    js = jsdomInternals();
  } catch {
    return out;
  }
  installCompareDocumentPosition(win, js);
  out.compareDocumentPosition = true;
  if (supported(table, 'api.ProcessingInstruction.getAttribute')) {
    out.processingInstructionAttributes = installPiAttributes(win, js);
  }
  out.moveBefore = installMoveBefore(win, js, table);
  return out;
}

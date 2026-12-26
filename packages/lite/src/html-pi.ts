/**
 * Processing instructions in HTML (`api.ProcessingInstruction.doc_html`, Chromium 150+): the HTML parser makes a
 * ProcessingInstruction node for `<?target data>` where earlier versions, and jsdom, make a bogus comment. jsdom's
 * HTML serializer also drops ProcessingInstruction nodes; Chromium writes them as `<?target data?>`.
 *
 * The rules are Chromium 159's, as observed in the browser (they follow the WICG declarative-partial-updates proposal):
 *
 * - After `<?`, the target is an ASCII letter or `_`, then ASCII letters, digits, `_` and `-`. It ends at ASCII
 *   whitespace, `?` or `>`. Any other character, an empty target, or the targets `xml` and `xml-stylesheet` (ASCII
 *   case-insensitive) leave the markup a bogus comment, as before.
 * - Whitespace after the target is skipped; the data runs to the first `>`, and one `?` right before it is dropped.
 *   U+0000 in the data becomes U+FFFD. End of input inside the instruction drops it.
 * - Tree construction places the node where a comment token would go.
 *
 * jsdom parses HTML with parse5 (shared by every jsdom window of the process): this module patches parse5's tokenizer
 * and parser once, and the new behaviour applies only to documents whose window lite registered (versions that
 * have it). Other windows keep jsdom's behaviour.
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import { type Impl, jsdomInternals } from './jsdom-internals.js';

interface HookState {
  active: boolean;
  /** Global objects (jsdom windows) whose documents parse processing instructions. */
  windows: WeakSet<object>;
}

const KEY = Symbol.for('devicelab.lite.htmlProcessingInstructions');
const PI = Symbol('devicelab.piTarget');

// parse5 8.1's DATA and BOGUS_COMMENT states (its State enum is not exported); the states of this module are
// outside parse5's range.
const DATA = 0;
const BOGUS_COMMENT = 40;
const PI_TARGET = 0x7001;
const PI_BEFORE_DATA = 0x7002;
const PI_DATA = 0x7003;

const EOF = -1;
const NUL = 0x00;
const QUESTION = 0x3f;
const GT = 0x3e;

const isWhitespace = (cp: number) => cp === 0x09 || cp === 0x0a || cp === 0x0c || cp === 0x20;
const isAlpha = (cp: number) => (cp >= 0x41 && cp <= 0x5a) || (cp >= 0x61 && cp <= 0x7a);
const isDigit = (cp: number) => cp >= 0x30 && cp <= 0x39;

interface Token {
  data: string;
  [PI]?: string;
}

interface TokenizerLike {
  state: number;
  currentToken: Token | null;
  handler: { treeAdapter?: { _documentImpl?: Impl } };
  _createCommentToken(offset: number): void;
  _stateBogusComment(cp: number): void;
  emitCurrentComment(token: Token): void;
  _emitEOFToken(): void;
  _err(code: string): void;
}

function setup(): HookState {
  const g = globalThis as unknown as Record<symbol, HookState | undefined>;
  const existing = g[KEY];
  if (existing) return existing;
  const state: HookState = { active: false, windows: new WeakSet() };
  g[KEY] = state;
  try {
    const { root } = jsdomInternals();
    const req = createRequire(path.join(root, 'package.json'));
    const parse5 = req('parse5') as {
      Tokenizer: { prototype: Record<string, unknown> };
      Parser: { prototype: Record<string, unknown> };
    };
    patchTokenizer(parse5.Tokenizer.prototype, state);
    patchParser(parse5.Parser.prototype);
    patchSerializer(root, state);
    state.active = true;
  } catch {
    state.active = false;
  }
  return state;
}

function enabled(t: TokenizerLike, state: HookState): boolean {
  const doc = t.handler?.treeAdapter?._documentImpl;
  const g = doc?._globalObject;
  return g !== undefined && g !== null && state.windows.has(g);
}

function patchTokenizer(proto: Record<string, unknown>, state: HookState): void {
  const tagOpen = proto._stateTagOpen as (this: TokenizerLike, cp: number) => void;
  const callState = proto._callState as (this: TokenizerLike, cp: number) => void;

  /**
   * Back to the bogus comment parse5 would have made: `?` and the target so far as its data, then the current
   * character reconsumed in parse5's bogus comment state (which reads it from the input).
   */
  const toBogusComment = (t: TokenizerLike, target: string, cp: number) => {
    t._err('unexpected-question-mark-instead-of-tag-name');
    t._createCommentToken(target.length + 2);
    (t.currentToken as Token).data = `?${target}`;
    t.state = BOGUS_COMMENT;
    t._stateBogusComment(cp);
  };
  const emit = (t: TokenizerLike, token: Token) => {
    t.state = DATA;
    t.emitCurrentComment(token);
  };
  const dropAtEof = (t: TokenizerLike) => {
    t.currentToken = null;
    t._emitEOFToken();
  };

  proto._stateTagOpen = function stateTagOpen(this: TokenizerLike, cp: number) {
    if (cp !== QUESTION || !enabled(this, state)) {
      tagOpen.call(this, cp);
      return;
    }
    this._createCommentToken(1);
    (this.currentToken as Token)[PI] = '';
    this.state = PI_TARGET;
  };

  proto._callState = function callStateWithPi(this: TokenizerLike, cp: number) {
    const token = this.currentToken as Token;
    switch (this.state) {
      case PI_TARGET: {
        const target = token[PI] ?? '';
        if (isAlpha(cp) || cp === 0x5f || (target !== '' && (isDigit(cp) || cp === 0x2d))) {
          token[PI] = target + String.fromCharCode(cp);
          return;
        }
        const ends = isWhitespace(cp) || cp === QUESTION || cp === GT || cp === EOF;
        const lower = target.toLowerCase();
        if (target === '' || !ends || lower === 'xml' || lower === 'xml-stylesheet') {
          toBogusComment(this, target, cp);
          return;
        }
        if (cp === EOF) dropAtEof(this);
        else if (cp === GT) emit(this, token);
        else if (cp === QUESTION) {
          this.state = PI_DATA;
          token.data += '?';
        } else this.state = PI_BEFORE_DATA;
        return;
      }
      case PI_BEFORE_DATA:
        if (isWhitespace(cp)) return;
        if (cp === EOF) dropAtEof(this);
        else if (cp === GT) emit(this, token);
        else {
          this.state = PI_DATA;
          token.data += cp === NUL ? '\uFFFD' : String.fromCodePoint(cp);
        }
        return;
      case PI_DATA:
        if (cp === EOF) dropAtEof(this);
        else if (cp === GT) {
          if (token.data.endsWith('?')) token.data = token.data.slice(0, -1);
          emit(this, token);
        } else if (cp === NUL) {
          this._err('unexpected-null-character');
          token.data += '\uFFFD';
        } else token.data += String.fromCodePoint(cp);
        return;
      default:
        callState.call(this, cp);
    }
  };
}

function patchParser(proto: Record<string, unknown>): void {
  type Adapter = {
    _globalObject: unknown;
    _ownerDocument(): Impl;
    appendChild(parent: Impl, node: Impl): void;
    setNodeSourceCodeLocation(node: Impl, location: unknown): void;
  };
  type ParserLike = { treeAdapter: Adapter; options: { sourceCodeLocationInfo?: boolean } };
  const appendComment = proto._appendCommentNode as (this: ParserLike, token: Token, parent: Impl) => void;
  proto._appendCommentNode = function appendCommentOrPi(this: ParserLike, token: Token, parent: Impl) {
    const target = token[PI];
    const adapter = this.treeAdapter;
    if (target === undefined || typeof adapter?._ownerDocument !== 'function') {
      appendComment.call(this, token, parent);
      return;
    }
    const ownerDocument = adapter._ownerDocument();
    const node = jsdomInternals().ProcessingInstruction.createImpl(adapter._globalObject, [], {
      target,
      data: token.data,
      ownerDocument,
    });
    adapter.appendChild(parent, node);
    if (this.options.sourceCodeLocationInfo) {
      adapter.setNodeSourceCodeLocation(node, (token as { location?: unknown }).location ?? null);
    }
  };
}

/**
 * jsdom's HTML serialization adapter (parse5's serializer) knows elements, text, comments and doctypes only, so a
 * ProcessingInstruction is skipped. For the windows lite registered, the adapter presents a PI as text in a raw-text
 * parent, which parse5 writes unescaped: `<?target data?>`, as Chromium serializes it (`<?t ?>` for empty data).
 */
function patchSerializer(root: string, state: HookState): void {
  const req = createRequire(path.join(root, 'package.json'));
  const adapter = req(path.join(root, 'lib', 'jsdom', 'living', 'domparsing', 'parse5-adapter-serialization.js')) as {
    isTextNode(node: Impl): boolean;
    getTextNodeContent(node: Impl): string;
    getParentNode(node: Impl): Impl;
  };
  const rawTextParent = { nodeType: 1, _qualifiedName: 'xmp', namespaceURI: 'http://www.w3.org/1999/xhtml' };
  const isPi = (node: Impl) => node?.nodeType === 7 && state.windows.has(node._globalObject);
  const { isTextNode, getTextNodeContent, getParentNode } = adapter;
  adapter.isTextNode = (node) => isPi(node) || isTextNode(node);
  adapter.getTextNodeContent = (node) => (isPi(node) ? `<?${node._target} ${node._data}?>` : getTextNodeContent(node));
  adapter.getParentNode = (node) => (isPi(node) ? rawTextParent : getParentNode(node));
}

/** Whether the parser and serializer hooks are installed (they are set up by the first window that needs them). */
export function htmlProcessingInstructionsActive(): boolean {
  return setup().active;
}

/** Makes the HTML parser of a window's documents create processing instructions. */
export function enableHtmlProcessingInstructions(win: object): boolean {
  const state = setup();
  if (!state.active) return false;
  state.windows.add(win);
  return true;
}

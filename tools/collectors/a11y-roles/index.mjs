// a11y-roles collector (track R12, plans/01-research.md).
// Extracts role tables from pinned browser and framework sources and from the W3C mapping specs:
//   - Playwright role engine (implicit roles, state-attribute role lists, getByRole option mapping)
//   - Chromium Blink: ARIA role table (aria_properties.json5), native HTML element roles
//     (AXNodeObject::NativeRoleIgnoringAria), ax::mojom::Role enum
//   - Gecko: RoleMap.inc (per-platform role mapping), ARIAMap.cpp, HTMLMarkupMap.inc
//   - HTML-AAM and Core-AAM editor's drafts: element and role mappings to MSAA/IA2, UIA, ATK, AX API
//   - devtools-protocol (local package): Accessibility domain and input-related commands
//   - WebDriver BiDi and WebDriver editor's drafts: input/browsingContext/browser commands, endpoints
//   - A derived cross-engine comparison per HTML element
// Usage: node tools/collectors/a11y-roles/index.mjs
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import JSON5 from 'json5';
import { fetchCached, raw, writeRecords, ROOT } from '../lib/fetch-cached.mjs';

const require = createRequire(import.meta.url);
const pins = JSON.parse(await readFile(path.join(ROOT, 'research', 'pins.json'), 'utf8'));
const CHECKED = '2026-12-20';
const COLLECTOR = 'a11y-roles';
const PW_TAG = `v${pins.frameworks['playwright-core']}`;
const CR_TAG = pins.browsers.chrome.sourceTag;
const FF_TAG = pins.browsers.firefox.sourceTag;
const CDP_VERSION = pins.datasets['devtools-protocol'];
const SPEC_REV = `ed-${CHECKED}`;

const PW_REPO = 'microsoft/playwright';
const CR_REPO = 'chromium/chromium';
const FF_REPO = 'mozilla-firefox/firefox';

const citeRepo = (repo) => (repo === 'chromium/chromium' ? 'chromium/src' : repo); // cite chromium/src, download from its GitHub mirror
const src = (repo, revision, p, lines) => ({ kind: 'source', repo: citeRepo(repo), path: p, revision, ...(lines ? { lines } : {}), checked: CHECKED });
const spec = (url, section) => ({ kind: 'spec', url, ...(section ? { section } : {}), checked: CHECKED });

async function get(repo, tag, p, { optional = false } = {}) {
  try {
    return await fetchCached(COLLECTOR, `${repo.split('/')[0]}-${tag}`, raw(repo, tag, p), p.replace(/\//g, '__'));
  } catch (e) {
    if (optional) return null;
    throw e;
  }
}
const getSpec = (url, name) => fetchCached(COLLECTOR, SPEC_REV, url, name);

const lineOf = (text, idx) => text.slice(0, idx).split('\n').length;
const uniqSorted = (a) => [...new Set(a)].sort();
function stripHtml(s) {
  return s
    .replace(/<[^>]+>/g, ' ')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n)).replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ').trim();
}
function balanced(text, openIdx, open = '(', close = ')') {
  let depth = 0;
  for (let i = openIdx; i < text.length; i++) {
    if (text[i] === open) depth++;
    else if (text[i] === close && --depth === 0) return text.slice(openIdx + 1, i);
  }
  throw new Error('unbalanced');
}
function splitTopLevel(s) {
  const out = []; let depth = 0; let cur = '';
  for (const ch of s) {
    if ('([{'.includes(ch)) depth++;
    if (')]}'.includes(ch)) depth--;
    if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = ''; } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

// ---------------------------------------------------------------- Playwright
const PW_ROLE_UTILS = 'packages/injected/src/roleUtils.ts';
const PW_ROLE_ENGINE = 'packages/injected/src/roleSelectorEngine.ts';
const PW_LOCATOR_UTILS = 'packages/isomorphic/locatorUtils.ts';
const PW_STRING_UTILS = 'packages/isomorphic/stringUtils.ts';

async function playwright() {
  const ru = await get(PW_REPO, PW_TAG, PW_ROLE_UTILS);
  const re = await get(PW_REPO, PW_TAG, PW_ROLE_ENGINE);
  const lu = await get(PW_REPO, PW_TAG, PW_LOCATOR_UTILS);
  const su = await get(PW_REPO, PW_TAG, PW_STRING_UTILS);
  const records = [];
  const S = (p, text, idx, endIdx) => src(PW_REPO, PW_TAG, p, `${lineOf(text, idx)}-${lineOf(text, endIdx ?? idx)}`);

  const validStart = ru.indexOf('const validRoles');
  const validBody = ru.slice(validStart, ru.indexOf('];', validStart));
  const validRoles = [...validBody.matchAll(/'([a-z]+)'/g)].map((m) => m[1]);
  records.push({ id: 'playwright:valid-roles', kind: 'role-list', engine: 'playwright', name: 'validRoles', roles: validRoles,
    note: 'Roles accepted from the role attribute; the first token in this list wins (getExplicitAriaRole).',
    sources: [S(PW_ROLE_UTILS, ru, validStart, ru.indexOf('];', validStart))], review: 'draft' });

  // kImplicitRoleByTagName
  const mapStart = ru.indexOf('const kImplicitRoleByTagName');
  const mapOpen = ru.indexOf('{', ru.indexOf('=', mapStart));
  const mapBody = balanced(ru, mapOpen, '{', '}');
  const entryRe = /^ {2}'([A-Z0-9]+)': /gm;
  const entries = [...mapBody.matchAll(entryRe)];
  entries.forEach((m, i) => {
    const end = i + 1 < entries.length ? entries[i + 1].index : mapBody.length;
    const body = mapBody.slice(m.index + m[0].length, end).replace(/^\s*\/\/.*$/gm, '').trim().replace(/,$/, '');
    const roles = uniqSorted([...body.matchAll(/(?:=>|return|\?|:|\|\|)\s*'([a-z]+)'/g)].map((x) => x[1]).filter((r) => validRoles.includes(r)));
    const unconditional = /^\(\) => '[a-z]+'$/.test(body);
    const absIdx = mapOpen + 1 + m.index;
    records.push({
      id: `playwright:implicit:${m[1].toLowerCase()}`, kind: 'implicit-role', engine: 'playwright', element: m[1].toLowerCase(),
      roles, conditional: !unconditional, ...(body.includes('null') ? { mayBeNone: true } : {}),
      ...(unconditional ? {} : { rule: body.replace(/\s+/g, ' ').slice(0, 600) }),
      sources: [S(PW_ROLE_UTILS, ru, absIdx, absIdx + m[0].length + body.length)], review: 'draft',
    });
  });

  {
    const i = ru.indexOf("  'INPUT': (e: Element) => {");
    const body = ru.slice(i, ru.indexOf("  'INS':", i));
    const expect = ["['email', 'search', 'tel', 'text', 'url', ''].includes(type)", "return type === 'search' ? 'searchbox' : 'textbox'", "if (type === 'hidden')", "if (type === 'file')\n      return 'button'", "return 'combobox'"];
    for (const e of expect) if (!body.includes(e.replace('\\n', '\n'))) throw new Error(`Playwright INPUT rule changed: ${e}`);
    const derived = { email: 'textbox', search: 'searchbox', tel: 'textbox', text: 'textbox', url: 'textbox', file: 'button', hidden: null };
    for (const [ty, role] of Object.entries(derived)) {
      records.push({ id: `playwright:implicit:input[type=${ty}]`, kind: 'implicit-role', engine: 'playwright', element: `input[type=${ty}]`,
        roles: role ? [role] : [], conditional: ty !== 'file' && ty !== 'hidden', ...(role ? {} : { mayBeNone: true }),
        ...(ty !== 'file' && ty !== 'hidden' ? { rule: 'combobox when the list attribute references a datalist element' } : {}),
        sources: [S(PW_ROLE_UTILS, ru, i, i + body.length)], review: 'draft' });
    }
  }
  const itStart = ru.indexOf('const inputTypeToRole');
  const itBody = balanced(ru, ru.indexOf('{', itStart), '{', '}');
  for (const m of itBody.matchAll(/'([a-z]+)': '([a-z]+)'/g)) {
    records.push({ id: `playwright:implicit:input[type=${m[1]}]`, kind: 'implicit-role', engine: 'playwright', element: `input[type=${m[1]}]`,
      roles: [m[2]], conditional: false, sources: [S(PW_ROLE_UTILS, ru, itStart, itStart + itBody.length)], review: 'draft' });
  }

  for (const m of ru.matchAll(/export const (kAria[A-Za-z]+Roles) = \[([^\]]*)\]/g)) {
    records.push({ id: `playwright:${m[1]}`, kind: 'role-list', engine: 'playwright', name: m[1],
      roles: [...m[2].matchAll(/'([a-z]+)'/g)].map((x) => x[1]),
      note: 'getByRole state option is only accepted for these roles (validateSupportedRole) where the engine checks it.',
      sources: [S(PW_ROLE_UTILS, ru, m.index)], review: 'draft' });
  }
  // name from content
  {
    const i = ru.indexOf('function allowsNameFromContent');
    const always = ru.slice(i).match(/alwaysAllowsNameFromContent = \[([^\]]*)\]/);
    const desc = ru.slice(i).match(/descendantAllowsNameFromContent = targetDescendant && \[([^\]]*)\]/);
    records.push({ id: 'playwright:name-from-content:always', kind: 'role-list', engine: 'playwright', name: 'alwaysAllowsNameFromContent',
      roles: [...always[1].matchAll(/'([a-z]*)'/g)].map((x) => x[1]), sources: [S(PW_ROLE_UTILS, ru, i, i + 900)], review: 'draft' });
    records.push({ id: 'playwright:name-from-content:descendant', kind: 'role-list', engine: 'playwright', name: 'descendantAllowsNameFromContent',
      roles: [...desc[1].matchAll(/'([a-z]*)'/g)].map((x) => x[1]),
      note: 'Applies only while traversing descendants of the element being named; empty string means no role.',
      sources: [S(PW_ROLE_UTILS, ru, i, i + 1500)], review: 'draft' });
  }

  // global aria attributes (presentation conflict resolution)
  {
    const i = ru.indexOf('const kGlobalAriaAttributes');
    const body = ru.slice(i, ru.indexOf('];', i));
    const attrs = [...body.matchAll(/^\s*\['(aria-[a-z]+)', (undefined|\[[^\]]*\])\]/gm)].map((m) => ({
      attribute: m[1], prohibitedOnRoles: m[2] === 'undefined' ? [] : [...m[2].matchAll(/'([a-z]+)'/g)].map((x) => x[1]) }));
    records.push({ id: 'playwright:global-aria-attributes', kind: 'attribute-list', engine: 'playwright', name: 'kGlobalAriaAttributes', attributes: attrs,
      note: 'A global ARIA attribute or focusability makes role=none/presentation fall back to the implicit role (hasPresentationConflictResolution).',
      sources: [S(PW_ROLE_UTILS, ru, i, i + body.length)], review: 'draft' });
  }

  // hidden / ignored rules
  {
    const i = ru.indexOf('export function isElementIgnoredForAria');
    const tags = ru.slice(i, i + 200).match(/\[([^\]]*)\]/)[1];
    records.push({ id: 'playwright:ignored-tags', kind: 'element-list', engine: 'playwright', name: 'isElementIgnoredForAria',
      elements: [...tags.matchAll(/'([A-Z]+)'/g)].map((x) => x[1].toLowerCase()),
      note: 'Always hidden for ARIA. Other hidden rules: display:none, visibility not visible (except option in select and slot), aria-hidden=true on self or ancestor, display:contents with no visible children, light-DOM children of a shadow host that are not slotted.',
      sources: [S(PW_ROLE_UTILS, ru, i, ru.indexOf('function belongsToDisplayNoneOrAriaHiddenOrNonSlotted'))], review: 'draft' });
  }

  // getByRole option -> selector attribute
  {
    const i = lu.indexOf('export function getByRoleSelector');
    const body = lu.slice(i, lu.indexOf('\n}', i));
    const opts = [...body.matchAll(/props\.push\(\['([a-z-]+)', ([^\]]+)\]\)/g)].map((m) => ({ selectorAttribute: m[1], valueExpression: m[2].trim() }));
    const esc = su.indexOf('export function escapeForAttributeSelector');
    records.push({ id: 'playwright:getByRole-selector', kind: 'locator-rule', engine: 'playwright', name: 'getByRoleSelector', options: opts,
      rules: [
        'page.getByRole(role, options) compiles to the selector internal:role=<role>[attr=value]...',
        'name/description strings are quoted with suffix i (exact:false) or s (exact:true) by escapeForAttributeSelector',
        'internal:role with a case-insensitive "=" name match is converted to "*=" (substring) in queryRole; exact:true means case-sensitive full match',
        'accessible name and the query string are whitespace-normalised (zero-width space and soft hyphen removed, runs of whitespace collapsed, trimmed) before matching',
        'hidden elements (isElementHiddenForAria) are skipped unless includeHidden:true; includeHidden also includes hidden content in the name computation',
        'the role is computed in page JavaScript by the injected script, not read from the browser accessibility tree; shadow roots are traversed',
      ],
      sources: [S(PW_LOCATOR_UTILS, lu, i, i + body.length), S(PW_STRING_UTILS, su, esc, esc + 500),
        S(PW_ROLE_ENGINE, re, re.indexOf('function queryRole'), re.indexOf('export function createRoleEngine'))], review: 'draft' });
  }
  return records;
}

// ---------------------------------------------------------------- Chromium
const CR_ARIA = 'third_party/blink/renderer/core/html/aria_properties.json5';
const CR_NODE = 'third_party/blink/renderer/modules/accessibility/ax_node_object.cc';
const CR_ENUMS = 'ui/accessibility/ax_enums.mojom';
const CR_AGENT = 'third_party/blink/renderer/modules/accessibility/inspector_accessibility_agent.cc';
const CR_HELPER = 'third_party/blink/renderer/modules/accessibility/inspector_type_builder_helper.cc';
const CR_GEN = 'third_party/blink/renderer/build/scripts/make_ax_utilities.py';
const CR_GEN_TMPL = 'third_party/blink/renderer/build/scripts/templates/ax_utilities_generated_roles.cc.tmpl';
const CR_AXOBJ = 'third_party/blink/renderer/modules/accessibility/ax_object.cc';

// Mirrors make_ax_utilities.py _extract_roles + InternalRoleToAriaRole template: abstract and deprecated roles are
// skipped; the internal role defaults to k + name.capitalize(); first and additional internal roles map back to the ARIA name.
export function internalToAria(aria) {
  const m = new Map();
  for (const r of aria.roles) {
    if (r.abstract || r.deprecated) continue;
    const irs = r.internalRoles ?? [`k${r.name[0].toUpperCase()}${r.name.slice(1).toLowerCase()}`];
    for (const ir of irs) if (!m.has(ir.replace(/^k/, ''))) m.set(ir.replace(/^k/, ''), r.name);
  }
  return m;
}

const classToTags = {
  Image: ['img'], Anchor: ['a'], Button: ['button'], Details: ['details'], Summary: ['summary'], Table: ['table'],
  TableRow: ['tr'], TableCell: ['td', 'th'], TableSection: ['thead', 'tbody', 'tfoot'], Input: ['input'], Select: ['select'],
  Option: ['option'], MenuItemElementBase: ['menuitem'], MenuBar: ['menubar'], MenuList: ['menulist'], OptGroup: ['optgroup'],
  TextArea: ['textarea'], Div: ['div'], Menu: ['menu'], UList: ['ul'], OList: ['ol'], LI: ['li'], Meter: ['meter'],
  Progress: ['progress'], Output: ['output'], Paragraph: ['p'], Label: ['label'], Legend: ['legend'], DList: ['dl'],
  Directory: ['dir'], Audio: ['audio'], Video: ['video'], Form: ['form'], Dialog: ['dialog'], Html: ['html'],
  TableCaption: ['caption'], Time: ['time'], PlugIn: ['object', 'embed'], Embed: ['embed'], HR: ['hr'],
};

async function chromium() {
  const ariaText = await get(CR_REPO, CR_TAG, CR_ARIA);
  const node = await get(CR_REPO, CR_TAG, CR_NODE);
  const enums = await get(CR_REPO, CR_TAG, CR_ENUMS);
  await get(CR_REPO, CR_TAG, CR_AGENT);
  await get(CR_REPO, CR_TAG, CR_HELPER);
  await get(CR_REPO, CR_TAG, CR_GEN);
  await get(CR_REPO, CR_TAG, CR_GEN_TMPL);
  await get(CR_REPO, CR_TAG, CR_AXOBJ);
  await get(CR_REPO, CR_TAG, 'content/browser/devtools/protocol/input_handler.cc'); // cited by input-mechanisms.json
  await get(PW_REPO, PW_TAG, 'packages/injected/src/injectedScript.ts'); // cited by input-mechanisms.json (hit-target checks)
  const records = [];
  const aria = JSON5.parse(ariaText);
  const rolesLine = lineOf(ariaText, ariaText.indexOf('  roles: ['));
  for (const r of aria.roles) {
    const idx = ariaText.indexOf(`name: "${r.name}"`, ariaText.indexOf('  roles: ['));
    records.push({
      id: `chromium:aria:${r.name}`, kind: 'aria-role', engine: 'chromium', ariaRole: r.name,
      internalRoles: r.internalRoles ?? [], nameFrom: r.nameFrom ?? [], superclasses: r.superclasses ?? [],
      ...(r.implicitValues ? { implicitValues: r.implicitValues } : {}),
      ...(r.abstract ? { abstract: true } : {}), ...(r.childrenPresentational ? { childrenPresentational: true } : {}),
      ...(r.nameRequired ? { nameRequired: true } : {}), ...(r.deprecated ? { deprecated: true } : {}),
      ...(r.mustContain ? { mustContain: r.mustContain } : {}), ...(r.scope ? { scope: r.scope } : {}),
      sources: [src(CR_REPO, CR_TAG, CR_ARIA, String(idx >= 0 ? lineOf(ariaText, idx) : rolesLine))], review: 'draft',
    });
  }

  // ax::mojom::Role enum
  const enumStart = enums.indexOf('enum Role {');
  const enumBody = balanced(enums, enums.indexOf('{', enumStart), '{', '}');
  const roleEnum = [...enumBody.matchAll(/(?:\[Default\])?k(\w+) = (\d+),/g)].map((m) => ({ name: m[1], value: +m[2] }))
    .sort((a, b) => a.value - b.value);
  records.push({ id: 'chromium:mojom-role-enum', kind: 'role-enum', engine: 'chromium', name: 'ax::mojom::Role', values: roleEnum,
    sources: [src(CR_REPO, CR_TAG, CR_ENUMS, `${lineOf(enums, enumStart)}-${lineOf(enums, enumStart + enumBody.length)}`)], review: 'draft' });

  // CDP role name: AXObject::RoleName returns the ARIA role whose internalRoles contains the role, else the internal name.
  // (reverse map built here from aria_properties.json5; the generated InternalRoleToAriaRole is the build output of the same file)

  // NativeRoleIgnoringAria
  const fStart = node.indexOf('ax::mojom::blink::Role AXNodeObject::NativeRoleIgnoringAria() const {');
  const fBody = balanced(node, node.indexOf('{', fStart + 60), '{', '}');
  const baseLine = lineOf(node, fStart);
  const lines = fBody.split('\n');
  const scopes = []; // {indent, tags, line}
  let pendingCases = [];
  let casesClosed = false;
  let lastIf = null;
  const out = new Map(); // tag -> {roles:Set, lines:Set}
  const add = (tag, role, ln) => {
    if (!out.has(tag)) out.set(tag, { roles: new Set(), lines: new Set() });
    out.get(tag).roles.add(role); out.get(tag).lines.add(baseLine + ln);
  };
  const tagsIn = (l) => {
    const t = [];
    for (const m of l.matchAll(/IsA<HTML(\w+)Element>/g)) t.push(...(classToTags[m[1]] ?? [m[1].toLowerCase()]));
    for (const m of l.matchAll(/DynamicTo<HTML(\w+)Element>/g)) t.push(...(classToTags[m[1]] ?? [m[1].toLowerCase()]));
    for (const m of l.matchAll(/IsA<SVG(\w+)Element>/g)) t.push(`svg:${m[1].toLowerCase()}`);
    for (const m of l.matchAll(/html_names::k(\w+)Tag/g)) t.push(m[1].toLowerCase());
    for (const m of l.matchAll(/mathml_names::k(\w+)Tag/g)) t.push(`math:${m[1].replace(/([a-z])([A-Z])/g, '$1-$2').toLowerCase()}`);
    if (/kHTMLHeadingElement/.test(l)) t.push('h1', 'h2', 'h3', 'h4', 'h5', 'h6');
    if (/IsTextNode\(\)/.test(l)) t.push('#text');
    if (/IsFrame\(GetNode\(\)\)/.test(l)) t.push('iframe', 'frame', 'fencedframe');
    if (/IsFieldset\(\)/.test(l)) t.push('fieldset');
    return t;
  };
  lines.forEach((l, i) => {
    const indent = l.match(/^ */)[0].length;
    while (scopes.length && scopes[scopes.length - 1].indent >= indent && /^\s*(if|\}|auto|const|ContainerNode|HTMLSelectElement|FormControlType)/.test(l)) {
      if (scopes[scopes.length - 1].indent > indent || /^\s*if \(/.test(l)) scopes.pop(); else break;
    }
    const t = tagsIn(l);
    if (/^\s*if \(|^\s*if \(auto|^\s*if \(const/.test(l)) {
      lastIf = t.length ? { indent, tags: t, line: i } : null;
      if (t.length) scopes.push(lastIf);
    } else if (t.length && lastIf && i - lastIf.line <= 3 && !/return/.test(l)) {
      lastIf.tags.push(...t);
    }
    const c = l.match(/case FormControlType::kInput(\w+):/);
    if ((c || /^\s*default:/.test(l)) && casesClosed) { pendingCases = []; casesClosed = false; }
    if (c) pendingCases.push(c[1].toLowerCase());
    if (/^\s*default:/.test(l)) pendingCases.push('default');
    const r = l.match(/return (?:ax::mojom::blink::Role::k(\w+)|(\w+)\(\))/) || (/^\s*return is_in_violation_mode/.test(l) ? l.match(/Role::k(\w+)\s*:/) : null);
    if (r) {
      const role = r[1] ?? `fn:${r[2]}`;
      const scope = [...scopes].reverse().find((s) => s.indent < indent);
      const tags = scope ? scope.tags : [];
      if (pendingCases.length && tags.includes('input')) {
        for (const ty of pendingCases) add(ty === 'default' ? 'input[type=*]' : `input[type=${ty === 'datetimelocal' ? 'datetime-local' : ty}]`, role, i);
        casesClosed = true;
      } else for (const tag of uniqSorted(tags)) add(tag === 'input' && role === 'TextFieldWithComboBox' ? 'input[list]' : tag, role, i);
      if (/is_in_violation_mode/.test(l)) {
        const alt = l.match(/:\s*ax::mojom::blink::Role::k(\w+)/) || lines[i + 1]?.match(/:\s*ax::mojom::blink::Role::k(\w+)/);
        if (alt && scope) for (const tag of scope.tags) add(tag, alt[1], i + 1);
      }
    }
  });
  for (const [tag, v] of [...out.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const ls = [...v.lines].sort((a, b) => a - b);
    records.push({ id: `chromium:native:${tag}`, kind: 'native-role', engine: 'chromium', element: tag,
      internalRoles: [...v.roles].sort(), conditional: v.roles.size > 1 || [...v.roles].some((r) => r.startsWith('fn:')),
      sources: [src(CR_REPO, CR_TAG, CR_NODE, `${ls[0]}-${ls[ls.length - 1]}`)], review: 'draft' });
  }
  return { records, aria };
}

// ---------------------------------------------------------------- Gecko
const FF_ROLEMAP = 'accessible/base/RoleMap.inc';
const FF_ARIAMAP = 'accessible/base/ARIAMap.cpp';
const FF_MARKUP = 'accessible/base/HTMLMarkupMap.inc';
const FF_CLASS_FILES = ['accessible/html/HTMLElementAccessibles.cpp', 'accessible/html/HTMLFormControlAccessible.cpp',
  'accessible/html/HTMLTableAccessible.cpp', 'accessible/html/HTMLListAccessible.cpp', 'accessible/html/HTMLSelectAccessible.cpp',
  'accessible/html/HTMLLinkAccessible.cpp', 'accessible/html/HTMLImageMapAccessible.cpp', 'accessible/generic/FormControlAccessible.cpp'];

async function gecko() {
  const rm = await get(FF_REPO, FF_TAG, FF_ROLEMAP);
  const am = await get(FF_REPO, FF_TAG, FF_ARIAMAP);
  const mm = await get(FF_REPO, FF_TAG, FF_MARKUP);
  const records = [];
  const classRoles = new Map(); // accessible class -> { roles, source }
  for (const f of FF_CLASS_FILES) {
    const t = await get(FF_REPO, FF_TAG, f);
    for (const m of t.matchAll(/^role (\w+)::NativeRole\(\) const \{([\s\S]*?)\n\}/gm)) {
      const roles = uniqSorted([...m[2].matchAll(/roles::(\w+)/g)].map((x) => x[1]));
      classRoles.set(m[1], { roles, conditional: roles.length !== 1 || /\bif \(|\?/.test(m[2]),
        source: src(FF_REPO, FF_TAG, f, `${lineOf(t, m.index)}-${lineOf(t, m.index + m[0].length)}`) });
    }
  }
  for (const [cls, v] of [...classRoles.entries()].sort()) {
    records.push({ id: `gecko:class:${cls}`, kind: 'accessible-class', engine: 'gecko', accessibleClass: cls, internalRoles: v.roles,
      conditional: v.conditional, sources: [v.source], review: 'draft' });
  }
  for (const m of rm.matchAll(/^ROLE\(/gm)) {
    const args = splitTopLevel(balanced(rm, m.index + 4).replace(/\/\/[^\n]*/g, ''));
    const [geckoRole, stringRole, ariaRole, atk, macRole, macSubrole, msaa, ia2, android, iosIsElement, uia, nameRule] = args;
    const body = balanced(rm, m.index + 4);
    records.push({ id: `gecko:role:${geckoRole}`, kind: 'platform-role', engine: 'gecko', internalRole: geckoRole,
      stringRole: JSON.parse(stringRole), ariaRole: ariaRole === 'nullptr' ? null : ariaRole.replace('nsGkAtoms::', ''),
      platform: { atk, macRole, macSubrole: macSubrole === 'nil' ? null : macSubrole.replace(/^@"(.*)"$/, '$1'), msaa, ia2, android, iosIsElement, uia },
      nameRule, sources: [src(FF_REPO, FF_TAG, FF_ROLEMAP, `${lineOf(rm, m.index)}-${lineOf(rm, m.index + body.length)}`)], review: 'draft' });
  }
  for (const m of am.matchAll(/\{ \/\/ ([a-z-]+)\s*\n\s*nsGkAtoms::(\w+),\s*\n\s*roles::(\w+),\s*\n\s*(\w+),/g)) {
    records.push({ id: `gecko:aria:${m[1]}`, kind: 'aria-role', engine: 'gecko', ariaRole: m[1], internalRoles: [m[3]],
      roleRule: m[4], sources: [src(FF_REPO, FF_TAG, FF_ARIAMAP, `${lineOf(am, m.index)}-${lineOf(am, m.index + m[0].length)}`)], review: 'draft' });
  }
  for (const m of mm.matchAll(/^MARKUPMAP\(/gm)) {
    const body = balanced(mm, m.index + 9);
    const args = splitTopLevel(body);
    const tag = args[0];
    const role = args[2];
    const classes = uniqSorted([...body.matchAll(/MakeAndAddRef<(\w+)>/g)].map((x) => x[1]).concat(/New_(\w+)/.test(args[1]) ? [args[1].replace(/<.*$/, '')] : []));
    const roleNames = uniqSorted([...args[1].matchAll(/roles::(\w+)/g)].map((x) => x[1]));
    const attrs = args.slice(3).filter((a) => a.startsWith('Attr('));
    const explicit = role && role !== '0' ? [role.replace('roles::', '')] : [];
    const fromClasses = uniqSorted(classes.flatMap((c) => classRoles.get(c)?.roles ?? []));
    const unresolved = classes.filter((c) => !classRoles.has(c) && !c.startsWith('New_') && c !== 'HyperTextAccessible');
    const extraSources = classes.filter((c) => classRoles.has(c)).map((c) => classRoles.get(c).source);
    records.push({ id: `gecko:markup:${tag}`, kind: 'native-role', engine: 'gecko', element: tag,
      internalRoles: explicit.length ? explicit : uniqSorted([...fromClasses, ...roleNames]),
      ...(classes.length ? { accessibleClasses: classes } : {}),
      ...(!explicit.length && unresolved.length ? { note: `NativeRole() of ${unresolved.join(', ')} not in the extracted files; role may come from the ARIA map or the frame type.` } : {}),
      conditional: !explicit.length || /return nullptr|if \(/.test(args[1]) || fromClasses.length > 1,
      ...(attrs.length ? { objectAttributes: attrs } : {}),
      sources: [src(FF_REPO, FF_TAG, FF_MARKUP, `${lineOf(mm, m.index)}-${lineOf(mm, m.index + body.length)}`), ...extraSources], review: 'draft' });
  }
  return records;
}

// ---------------------------------------------------------------- AAM specs
const HTML_AAM = 'https://w3c.github.io/html-aam/';
const CORE_AAM = 'https://w3c.github.io/core-aam/';
function aamKey(th) {
  const t = th.toLowerCase();
  if (t.includes('html specification')) return 'htmlSpec';
  if (t.includes('computed role')) return 'computedRole';
  if (t.includes('wai-aria') || t.includes('aria specification')) return 'aria';
  if (t.includes('msaa')) return 'msaaIa2';
  if (t.startsWith('uia')) return 'uia';
  if (t.includes('atk')) return 'atk';
  if (t.startsWith('ax')) return 'axApi';
  if (t.startsWith('comment')) return 'comments';
  return null;
}
function parseAamTables(html, idPrefix) {
  const res = [];
  const re = new RegExp(`<table[^>]*aria-labelledby="${idPrefix}([^"]+)"[^>]*>([\\s\\S]*?)</table>`, 'g');
  for (const m of html.matchAll(re)) {
    const row = {};
    let ariaRoles = [];
    for (const r of m[2].matchAll(/<tr>\s*<th[^>]*>([\s\S]*?)<\/th>\s*<td[^>]*>([\s\S]*?)<\/td>/g)) {
      const k = aamKey(stripHtml(r[1]));
      if (k) row[k] = stripHtml(r[2]).slice(0, 400);
      if (k === 'aria') {
        ariaRoles = uniqSorted([...stripHtml(r[2]).matchAll(/\b([a-z]+) role\b/g)].map((x) => x[1]));
        const links = uniqSorted([...r[2].matchAll(/#role-map-([a-z]+)/g)].map((x) => x[1]));
        if (links.join() !== ariaRoles.join()) row.ariaRoleLinks = links.join(' ');
      }
    }
    res.push({ key: m[1], mapping: row, ariaRoles });
  }
  return res;
}
async function aam() {
  const h = await getSpec(HTML_AAM, 'html-aam.html');
  const c = await getSpec(CORE_AAM, 'core-aam.html');
  const records = [];
  const coreRoles = new Set(parseAamTables(c, 'role-map-').map((x) => x.key));
  for (const { key, mapping, ariaRoles: raw } of parseAamTables(h, 'el-')) {
    const ariaRoles = raw.filter((r) => coreRoles.has(r));
    records.push({ id: `html-aam:${key}`, kind: 'aam-element', engine: 'spec', element: key, ariaRoles, mapping,
      sources: [spec(HTML_AAM, `el-${key}`)], review: 'draft' });
  }
  for (const { key, mapping } of parseAamTables(c, 'role-map-')) {
    records.push({ id: `core-aam:${key}`, kind: 'aam-role', engine: 'spec', ariaRole: key, mapping,
      sources: [spec(CORE_AAM, `role-map-${key}`)], review: 'draft' });
  }
  return records;
}

// ---------------------------------------------------------------- protocols
const BIDI = 'https://w3c.github.io/webdriver-bidi/';
const WEBDRIVER = 'https://w3c.github.io/webdriver/';
const CDP_INPUT_SURFACE = {
  Input: '*', Page: ['setInterceptFileChooserDialog', 'fileChooserOpened', 'handleJavaScriptDialog', 'javascriptDialogOpening', 'javascriptDialogClosed', 'downloadWillBegin', 'downloadProgress', 'bringToFront'],
  DOM: ['setFileInputFiles', 'getNodeForLocation', 'getContentQuads', 'getBoxModel', 'scrollIntoViewIfNeeded', 'focus'],
  Browser: ['setDownloadBehavior', 'downloadWillBegin', 'downloadProgress', 'cancelDownload'],
  Emulation: ['setTouchEmulationEnabled', 'setEmitTouchEventsForMouse', 'setFocusEmulationEnabled', 'setIdleOverride'],
};
async function protocols() {
  const proto = require('devtools-protocol/json/browser_protocol.json');
  const cdpSrc = { kind: 'dataset', name: 'devtools-protocol', url: 'https://www.npmjs.com/package/devtools-protocol', version: CDP_VERSION, retrieved: CHECKED };
  const records = [];
  const ax = proto.domains.find((d) => d.domain === 'Accessibility');
  for (const c of ax.commands) records.push({ id: `cdp:Accessibility.${c.name}`, kind: 'command', protocol: 'cdp', domain: 'Accessibility', name: c.name,
    experimental: !!c.experimental || !!ax.experimental, description: (c.description ?? '').replace(/\s+/g, ' ').slice(0, 500),
    parameters: (c.parameters ?? []).map((p) => p.name), returns: (c.returns ?? []).map((p) => p.name), sources: [cdpSrc], review: 'draft' });
  for (const e of ax.events ?? []) records.push({ id: `cdp:Accessibility.${e.name}`, kind: 'event', protocol: 'cdp', domain: 'Accessibility', name: e.name,
    experimental: !!e.experimental || !!ax.experimental, description: (e.description ?? '').replace(/\s+/g, ' ').slice(0, 500),
    parameters: (e.parameters ?? []).map((p) => p.name), sources: [cdpSrc], review: 'draft' });
  for (const t of ax.types) records.push({ id: `cdp:Accessibility.${t.id}`, kind: 'type', protocol: 'cdp', domain: 'Accessibility', name: t.id,
    ...(t.enum ? { enum: t.enum } : {}), ...(t.properties ? { properties: t.properties.map((p) => p.name + (p.optional ? '?' : '')) } : {}),
    description: (t.description ?? '').replace(/\s+/g, ' ').slice(0, 500), sources: [cdpSrc], review: 'draft' });
  const axRecords = records.splice(0);

  for (const [domain, names] of Object.entries(CDP_INPUT_SURFACE)) {
    const d = proto.domains.find((x) => x.domain === domain);
    const items = [...(d.commands ?? []).map((c) => ['command', c]), ...(d.events ?? []).map((e) => ['event', e])]
      .filter(([, c]) => names === '*' || names.includes(c.name));
    for (const [kind, c] of items) records.push({ id: `cdp:${domain}.${c.name}`, kind, protocol: 'cdp', domain, name: c.name,
      experimental: !!c.experimental, deprecated: !!c.deprecated, description: (c.description ?? '').replace(/\s+/g, ' ').slice(0, 400),
      parameters: (c.parameters ?? []).map((p) => p.name), sources: [cdpSrc], review: 'draft' });
  }

  const bidi = await getSpec(BIDI, 'webdriver-bidi.html');
  for (const m of bidi.matchAll(/<h[3456][^>]*id="(command|event)-(input|browsingContext|browser)-([a-zA-Z]+)"/g)) {
    if (['create', 'close', 'getTree', 'navigate', 'reload', 'print', 'traverseHistory', 'contextCreated', 'contextDestroyed', 'fragmentNavigated',
      'historyUpdated', 'navigationAborted', 'navigationCommitted', 'navigationFailed', 'navigationStarted', 'domContentLoaded', 'load',
      'createUserContext', 'getUserContexts', 'removeUserContext', 'getClientWindows', 'startScreencast', 'stopScreencast', 'setBypassCSP'].includes(m[3]) && m[2] !== 'input') continue;
    records.push({ id: `bidi:${m[2]}.${m[3]}`, kind: m[1], protocol: 'webdriver-bidi', domain: m[2], name: m[3],
      sources: [spec(BIDI, `${m[1]}-${m[2]}-${m[3]}`)], review: 'draft' });
  }
  if (/browsingContext\.AccessibilityLocator/.test(bidi)) records.push({ id: 'bidi:browsingContext.AccessibilityLocator', kind: 'type', protocol: 'webdriver-bidi',
    domain: 'browsingContext', name: 'AccessibilityLocator', description: 'locateNodes locator {type:"accessibility", value:{role?, name?}}; matches computed role and accessible name exactly, walks element children of the start nodes.',
    sources: [spec(BIDI, 'collect-nodes-using-accessibility-attributes')], review: 'draft' });

  const wd = await getSpec(WEBDRIVER, 'webdriver.html');
  const endpointsStart = wd.indexOf('<td>/session</td>');
  const seen = new Set();
  for (const m of wd.slice(Math.max(0, endpointsStart - 200)).matchAll(/<tr>\s*<td>(GET|POST|DELETE)<\/td>\s*<td>([\s\S]*?)<\/td>\s*<td>([\s\S]*?)<\/td>\s*<\/tr>/g)) {
    const name = stripHtml(m[3]);
    if (name.startsWith('/') || !/Computed|Actions|Alert|Element Click|Element Send Keys|Element Clear|Active Element|Shadow Root/i.test(name) || seen.has(name)) continue;
    seen.add(name);
    records.push({ id: `webdriver:${name.replace(/\s+/g, '-').toLowerCase()}`, kind: 'endpoint', protocol: 'webdriver', domain: 'classic', name,
      method: m[1], uri: stripHtml(m[2]).replace(/\s+/g, ''), sources: [spec(WEBDRIVER, `dfn-${name.toLowerCase().replace(/\s+/g, '-')}`)], review: 'draft' });
  }

  // Playwright's protocol calls per engine for input, dialogs and files
  const pwFiles = {
    chromium: ['packages/playwright-core/src/server/chromium/crInput.ts', 'packages/playwright-core/src/server/chromium/crPage.ts', 'packages/playwright-core/src/server/chromium/crDragDrop.ts', 'packages/playwright-core/src/server/chromium/crBrowser.ts'],
    firefox: ['packages/playwright-core/src/server/firefox/ffInput.ts', 'packages/playwright-core/src/server/firefox/ffPage.ts'],
    webkit: ['packages/playwright-core/src/server/webkit/wkInput.ts', 'packages/playwright-core/src/server/webkit/wkPage.ts'],
    bidi: ['packages/playwright-core/src/server/bidi/bidiInput.ts', 'packages/playwright-core/src/server/bidi/bidiPage.ts'],
  };
  const interesting = /^(Input|input)\.|insertText|dispatch|Dialog|UserPrompt|FileInput|FileChooser|setFiles|Download|download|Drag|drag/;
  for (const [engine, files] of Object.entries(pwFiles)) {
    for (const f of files) {
      const t = await get(PW_REPO, PW_TAG, f, { optional: true });
      if (!t) continue;
      const calls = new Map();
      for (const m of t.matchAll(/(?:send|_sendMayFail)\('([A-Za-z]+\.[A-Za-z]+)'/g)) {
        if (!interesting.test(m[1]) || /MessageFrom/.test(m[1])) continue;
        if (!calls.has(m[1])) calls.set(m[1], []);
        calls.get(m[1]).push(lineOf(t, m.index));
      }
      for (const m of t.matchAll(/\.on\('([A-Za-z]+\.[A-Za-z]+)'|eventsHelper\.addEventListener\([^,]+, '([A-Za-z]+\.[A-Za-z]+)'/g)) {
        const n = m[1] ?? m[2];
        if (!interesting.test(n) || /MessageFrom/.test(n)) continue;
        if (!calls.has(n)) calls.set(n, []);
        calls.get(n).push(lineOf(t, m.index));
      }
      for (const [name, ls] of [...calls.entries()].sort()) {
        records.push({ id: `playwright:${engine}:${name}`, kind: 'framework-call', protocol: engine === 'bidi' ? 'webdriver-bidi' : engine === 'chromium' ? 'cdp' : `playwright-${engine}`,
          domain: name.split('.')[0], name: name.split('.')[1], usedBy: `playwright-core ${PW_TAG} (${engine})`,
          sources: [src(PW_REPO, PW_TAG, f, ls.join(','))], review: 'draft' });
      }
    }
  }
  return { axRecords, surface: records };
}

// ---------------------------------------------------------------- comparison
function compare(pw, cr, aria, gk, aamRecs) {
  const reverse = internalToAria(aria); // internal role -> ARIA role name reported by CDP (AXObject::RoleName)
  const by = (arr, engine) => new Map(arr.filter((r) => r.engine === engine && r.element).map((r) => [r.element, r]));
  const pwm = by(pw, 'playwright'); const crm = by(cr, 'chromium'); const gkm = new Map(gk.filter((r) => r.kind === 'native-role').map((r) => [r.element, r]));
  const am = new Map(aamRecs.filter((r) => r.kind === 'aam-element').map((r) => [r.element, r]));
  const elements = uniqSorted([...pwm.keys(), ...crm.keys(), ...gkm.keys()].filter((e) => !e.includes(':') && !e.startsWith('#')));
  return elements.map((el) => {
    const p = pwm.get(el); const c = crm.get(el); const g = gkm.get(el);
    const aamKeys = { select: ['select-combobox', 'select-listbox'], 'input[type=*]': ['input-text'], 'input[list]': ['input-textetc-autocomplete'],
      header: ['header-ancestorbody', 'header'], footer: ['footer-ancestorbody', 'footer'], aside: ['aside', 'aside-ancestorbodymain'],
      a: ['a', 'a-no-href'], area: ['area', 'area-no-href'], img: ['img', 'img-empty-alt'], th: ['th-columnheader', 'th-rowheader', 'th'],
      td: ['td', 'td-gridcell'] }[el]
      ?? [el.replace(/^input\[type=([\w-]+)\]$/, 'input-$1').replace(/^h\d$/, 'h1-h6')];
    const aams = aamKeys.map((k) => am.get(k)).filter(Boolean);
    const a = aams[0];
    const cdpRoles = c ? c.internalRoles.map((ir) => (ir.startsWith('fn:') ? ir : reverse.get(ir) ?? `internal:${ir}`)) : [];
    const pwRoles = p ? p.roles : [];
    const agree = p && c && !p.conditional && !c.conditional ? pwRoles.length === 1 && cdpRoles.length === 1 && pwRoles[0] === cdpRoles[0] : null;
    const sources = [...(p?.sources ?? []), ...(c?.sources ?? []), ...(g?.sources ?? []), ...aams.flatMap((x) => x.sources)];
    if (c) sources.push(src(CR_REPO, CR_TAG, CR_GEN, '183-243'));
    const aamRoles = uniqSorted(aams.flatMap((x) => x.ariaRoles ?? []));
    return {
      id: `compare:${el}`, kind: 'element-comparison', engine: 'cross', element: el,
      playwright: p ? { roles: pwRoles, conditional: p.conditional } : null,
      chromium: c ? { internalRoles: c.internalRoles, cdpRoleNames: cdpRoles, conditional: c.conditional } : null,
      gecko: g ? { internalRoles: g.internalRoles, conditional: g.conditional } : null,
      htmlAam: a ? { ariaRoles: aamRoles, aria: aams.map((x) => x.mapping.aria ?? '').join(' | '), computedRole: aams.map((x) => x.mapping.computedRole ?? '').join(' | ') } : null,
      playwrightMatchesChromiumCdp: agree,
      playwrightMatchesHtmlAam: p && a ? (pwRoles.length === 0 && aamRoles.length === 0) || (aamRoles.length > 0 && pwRoles.every((r) => aamRoles.includes(r) || r === 'presentation')) : null,
      sources: sources.length ? sources : [{ kind: 'dataset', name: 'a11y-roles collector', retrieved: CHECKED }], review: 'draft',
    };
  });
}

// ---------------------------------------------------------------- main
const header = (revision) => ({ collector: COLLECTOR, revision, generated: CHECKED });
const pw = await playwright();
const { records: cr, aria } = await chromium();
const gk = await gecko();
const aamRecs = await aam();
const { axRecords, surface } = await protocols();
const cmp = compare(pw, cr, aria, gk, aamRecs);
const byId = (a, b) => a.id.localeCompare(b.id);
const outs = [
  await writeRecords('accessibility/playwright-role-engine.json', header(`playwright ${PW_TAG}`), pw.sort(byId)),
  await writeRecords('accessibility/chromium-ax-roles.json', header(CR_TAG), cr.sort(byId)),
  await writeRecords('accessibility/gecko-roles.json', header(FF_TAG), gk.sort(byId)),
  await writeRecords('accessibility/aam-mappings.json', header(`html-aam and core-aam editor's drafts retrieved ${CHECKED}`), aamRecs.sort(byId)),
  await writeRecords('accessibility/cdp-accessibility-domain.json', header(`devtools-protocol ${CDP_VERSION}`), axRecords.sort(byId)),
  await writeRecords('accessibility/automation-input-surface.json', header(`devtools-protocol ${CDP_VERSION}; webdriver-bidi and webdriver EDs ${CHECKED}; playwright ${PW_TAG}`), surface.sort(byId)),
  await writeRecords('accessibility/role-comparison.json', header(`playwright ${PW_TAG}; chromium ${CR_TAG}; gecko ${FF_TAG}; html-aam ED ${CHECKED}`), cmp.sort(byId)),
];
console.log(outs.map((o) => path.relative(ROOT, o)).join('\n'));
console.log(`playwright ${pw.length}, chromium ${cr.length}, gecko ${gk.length}, aam ${aamRecs.length}, cdp-ax ${axRecords.length}, surface ${surface.length}, compare ${cmp.length}`);

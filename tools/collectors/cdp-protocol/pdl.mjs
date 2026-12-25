// Minimal parser for the Chrome DevTools Protocol PDL format
// (third_party/inspector_protocol/pdl.py describes the grammar). It keeps what
// the R5 records need: domains, types, commands, events, parameters, return
// values, enum values and the experimental / deprecated / optional flags, with
// the line number of each declaration.

const FLAGS = new Set(['experimental', 'deprecated', 'optional']);

function splitFlags(words) {
  const flags = {};
  while (words.length && FLAGS.has(words[0])) flags[words.shift()] = true;
  return flags;
}

function parseMember(rest, line) {
  // e.g. "optional array of Network.Cookie cookies", "enum type", "integer angle"
  const words = rest.trim().split(/\s+/);
  const flags = splitFlags(words);
  let isArray = false;
  if (words[0] === 'array' && words[1] === 'of') { isArray = true; words.splice(0, 2); }
  const type = words[0];
  const name = words[1];
  const m = { name, type: isArray ? `array<${type}>` : type, line };
  if (flags.optional) m.optional = true;
  if (flags.experimental) m.experimental = true;
  if (flags.deprecated) m.deprecated = true;
  if (type === 'enum') m.enum = [];
  return m;
}

// files: [{ path, text }] in include order. Returns { version, domains: [...] }.
export function parsePdl(files) {
  const domains = [];
  let version = null;
  for (const { path, text } of files) {
    const lines = text.split(/\r?\n/);
    let domain = null, item = null, section = null, member = null, enumTarget = null;
    lines.forEach((raw, i) => {
      const lineNo = i + 1;
      if (!raw.trim() || raw.trim().startsWith('#')) return;
      const indent = raw.match(/^ */)[0].length;
      const t = raw.trim();
      if (indent === 0) {
        item = section = member = enumTarget = null;
        if (t === 'version') { version = version || {}; return; }
        if (t.startsWith('include ')) return;
        const words = t.split(/\s+/);
        const flags = splitFlags(words);
        if (words[0] === 'domain') {
          domain = { domain: words[1], file: path, line: lineNo, dependencies: [], types: [], commands: [], events: [] };
          if (flags.experimental) domain.experimental = true;
          if (flags.deprecated) domain.deprecated = true;
          domains.push(domain);
        }
        return;
      }
      if (!domain) {
        // version block
        const [k, v] = t.split(/\s+/);
        if (version && (k === 'major' || k === 'minor')) version[k] = v;
        return;
      }
      if (indent === 2) {
        section = member = enumTarget = null;
        const words = t.split(/\s+/);
        if (words[0] === 'depends' && words[1] === 'on') { domain.dependencies.push(words[2]); item = null; return; }
        const flags = splitFlags(words);
        const kind = words[0];
        item = { name: words[1], line: lineNo };
        if (flags.experimental) item.experimental = true;
        if (flags.deprecated) item.deprecated = true;
        if (kind === 'type') {
          item.extends = words[3];
          domain.types.push(item);
        } else if (kind === 'command') {
          item.parameters = []; item.returns = [];
          domain.commands.push(item);
        } else if (kind === 'event') {
          item.parameters = [];
          domain.events.push(item);
        } else item = null;
        return;
      }
      if (!item) return;
      if (indent === 4) {
        member = null;
        enumTarget = null;
        const words = t.split(/\s+/);
        if (words[0] === 'parameters') section = 'parameters';
        else if (words[0] === 'returns') section = 'returns';
        else if (words[0] === 'properties') { section = 'properties'; item.properties = item.properties || []; }
        else if (words[0] === 'enum') { section = null; item.enum = []; enumTarget = item.enum; }
        else if (words[0] === 'redirect') { item.redirect = words[1]; section = null; }
        return;
      }
      if (indent === 6) {
        if (enumTarget && !section) { enumTarget.push(t); return; }
        if (!section || !item[section]) return;
        member = parseMember(t, lineNo);
        item[section].push(member);
        enumTarget = member.enum || null;
        return;
      }
      if (indent >= 8 && member && member.enum) member.enum.push(t);
    });
  }
  return { version, domains };
}

// Resolve "include domains/X.pdl" lines of a top-level PDL file.
export function includes(text) {
  return [...text.matchAll(/^include\s+(\S+)\s*$/gm)].map((m) => m[1]);
}

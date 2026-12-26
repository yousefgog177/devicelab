// devicelab OS-appearance harvest: which font families ship with Windows on this host (plans/12 section 1, "Fonts").
//
// A development machine's font folder also holds fonts that applications installed (office suites, design tools) or
// the user added. The harvest records only fonts that ship with Windows, decided per file:
//   - a file in %WINDIR%\Fonts ships with Windows when the servicing stack installed it, which shows as an NTFS hard
//     link from the file to a component directory under %WINDIR%\WinSxS (`fsutil hardlink list <file>`). Optional
//     Windows font features (Features on Demand) are installed the same way and count as shipping with Windows.
//   - a file without such a link (copied in by an application installer) does not, and neither does anything in the
//     per-user font folder (%LOCALAPPDATA%\Microsoft\Windows\Fonts).
// The family names of each file come from the sfnt name table as research/os/fonts/<host>.json records them (legacy
// family and typographic family of every face). A family ships with Windows when at least one of its files does.
//
// Output (deterministic, sorted): research/os/harvest/windows-11-<build>/os-font-families.json with the shipped
// families, the WinSxS component of each shipped file, and only the COUNT of files and families left out: their names
// are never written, since the fonts a user installed can identify the machine.
//
// Usage: node research/os/harvest/os-fonts.mjs [--inventory research/os/fonts/dev-win11-local.json] [--out <file>]
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const OS_FONTS_VERSION = '0.1.0';
const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..', '..', '..');
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** `amd64_microsoft-windows-font-truetype-arial_31bf3856ad364e35_10.0.26100.9818_none_...` -> `microsoft-windows-font-truetype-arial`. */
export function componentOf(link) {
  const m = /\\WinSxS\\[^_\\]+_([^_\\]+)_[0-9a-f]{16}_/i.exec(link);
  return m ? m[1].toLowerCase() : null;
}

/** The WinSxS component a font file is hard-linked from, or null when it has none. */
function winsxsComponent(file) {
  let out = '';
  try {
    out = execFileSync('fsutil', ['hardlink', 'list', file], { encoding: 'utf8', windowsHide: true, timeout: 20000 });
  } catch {
    return null;
  }
  for (const line of out.split(/\r?\n/)) if (/\\Windows\\WinSxS\\/i.test(line)) return componentOf(line) ?? 'unknown';
  return null;
}

export function classifyOsFonts({ inventory, fontsDir }) {
  const byFile = new Map(inventory.records.map((r) => [r.file.toLowerCase(), r]));
  const shipped = new Map();
  const files = [];
  let leftOutFiles = 0;
  let notInInventory = 0;
  const allFamilies = new Set();
  for (const name of readdirSync(fontsDir).sort(cmp)) {
    if (!/\.(ttf|ttc|otf)$/i.test(name)) continue;
    const rec = byFile.get(name.toLowerCase());
    if (!rec) { notInInventory++; continue; }
    const fams = new Set();
    for (const f of rec.faces) {
      if (f.family) fams.add(f.family);
      if (f.typographicFamily) fams.add(f.typographicFamily);
    }
    for (const f of fams) allFamilies.add(f);
    const component = winsxsComponent(path.join(fontsDir, name));
    if (component === null) { leftOutFiles++; continue; }
    files.push({ file: rec.file, component, families: [...fams].sort(cmp) });
    for (const f of fams) shipped.set(f, true);
  }
  const families = [...shipped.keys()].sort(cmp);
  return {
    families,
    files,
    leftOut: { files: leftOutFiles, families: [...allFamilies].filter((f) => !shipped.has(f)).length },
    notInInventory,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
  const invFile = path.resolve(repo, opt('--inventory', 'research/os/fonts/dev-win11-local.json'));
  const inventory = JSON.parse(readFileSync(invFile, 'utf8'));
  const fontsDir = path.join(process.env.WINDIR ?? 'C:\\Windows', 'Fonts');
  if (!existsSync(fontsDir)) { console.error('no Windows font folder'); process.exit(2); }
  const build = execFileSync('reg', ['query', 'HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion', '/v', 'CurrentBuild'], { encoding: 'utf8' }).match(/CurrentBuild\s+REG_SZ\s+(\d+)/)?.[1];
  const out = path.resolve(repo, opt('--out', `research/os/harvest/windows-11-${build}/os-font-families.json`));
  const r = classifyOsFonts({ inventory, fontsDir });
  const doc = {
    collector: 'os-harvest/os-fonts',
    revision: OS_FONTS_VERSION,
    generated: new Date().toISOString().slice(0, 10),
    os: `windows-11-${build}`,
    host: inventory.host,
    referenceHost: false,
    method: 'A font file in %WINDIR%\\Fonts ships with Windows when fsutil hardlink list shows a hard link into %WINDIR%\\WinSxS (installed by the servicing stack, Features on Demand included); files without one were installed by applications or the user and are left out by count only. Family names per file from the sfnt name table (legacy and typographic family) in the font inventory.',
    inventory: path.relative(repo, invFile).split(path.sep).join('/'),
    summary: { shippedFiles: r.files.length, shippedFamilies: r.families.length, leftOutFiles: r.leftOut.files, leftOutFamilies: r.leftOut.families, filesNotInInventory: r.notInInventory },
    families: r.families,
    files: r.files,
    sources: [{ kind: 'probe', run: path.relative(repo, out).split(path.sep).join('/'), host: inventory.host }],
    review: 'draft',
  };
  mkdirSync(path.dirname(out), { recursive: true });
  writeFileSync(out, `${JSON.stringify(doc, null, 2)}\n`);
  console.log(`${path.relative(repo, out)}: ${r.families.length} shipped families in ${r.files.length} files; left out ${r.leftOut.files} files (${r.leftOut.families} families); ${r.notInInventory} files not in the inventory`);
}

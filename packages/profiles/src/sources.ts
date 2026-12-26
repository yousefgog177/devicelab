/** Keys of the provenance sources a resolution refers to. */
import type { ProvenanceEntry, ProvenanceSource } from '@devicelab/schema';
import type { LoadedPart } from './repository.js';

export const DEFAULTS_SOURCE = 'defaults';
export const DERIVE_SOURCE = 'derive';
/** Source of a version resolved from a channel alias (aliases.ts). */
export const PINS_SOURCE = 'pins';
export const PINS_FILE = 'research/pins.json';

export const BUILTIN_SOURCES: Readonly<Record<string, ProvenanceSource>> = {
  [DEFAULTS_SOURCE]: { layer: 'default', label: 'devicelab defaults (plans/03 section 1)' },
  [DERIVE_SOURCE]: { layer: 'derived', label: 'derived by the resolver (plans/03 section 3, step 5)' },
};

export const partSourceKey = (ref: string) => `part:${ref}`;
export const profileSourceKey = (id: string) => `profile:${id}`;
export const matrixSourceKey = (name: string) => `matrix:${name}`;

export function partSource(p: LoadedPart): ProvenanceSource {
  return {
    layer: 'part',
    label: `part ${p.ref} v${p.part.version}`,
    kind: p.kind,
    id: p.id,
    version: p.part.version,
    ...(p.file === undefined ? {} : { file: p.file }),
    ...(p.part.provenance === undefined ? {} : { provenance: p.part.provenance }),
  };
}

/**
 * The research pins as a provenance source: one map entry per pin the resolution used, keyed by its path in
 * research/pins.json (`browsers.edge.stable`), naming the alias it resolved.
 */
export function pinsSource(checked: string, provenance: Record<string, ProvenanceEntry>): ProvenanceSource {
  return {
    layer: 'derived',
    label: `${PINS_FILE} (checked ${checked})`,
    file: PINS_FILE,
    provenance,
  };
}

import { describe, expect, it } from 'vitest';
import { describeStaleFields, isCurrent, staleness } from '../src/index.js';
import { KEY, record } from './fixtures.js';

describe('current versus stale (ADR 0010 section 4)', () => {
  it('is current with the same profile hash, engine configuration and component versions, in any key order', () => {
    const r = record({
      engineConfig: { executable: 'sha256:exe1', version: '134.0.6998.35', browser: 'chrome' },
      components: { instrumentation: '0.0.0', full: '0.0.0' },
    });
    expect(isCurrent(r, KEY)).toBe(true);
    expect(staleness(r, KEY)).toEqual({ fields: [], differences: [] });
  });

  it('is stale when the profile hash differs or is missing', () => {
    expect(staleness(record({ profileHash: 'sha256:bbbb' }), KEY)).toEqual({
      fields: ['profileHash'],
      differences: ['profileHash: "sha256:bbbb" -> "sha256:aaaa"'],
    });
    expect(isCurrent(record({ profileHash: undefined }), KEY)).toBe(false);
  });

  it('is stale when any engine configuration member is changed, added or removed', () => {
    const changed = staleness(record({ engineConfig: { ...KEY.engineConfig, version: '133.0.6943.98' } }), KEY);
    expect(changed.fields).toEqual(['engineConfig']);
    expect(changed.differences).toEqual(['engineConfig.version: "133.0.6943.98" -> "134.0.6998.35"']);
    expect(isCurrent(record({ engineConfig: { ...KEY.engineConfig, protocol: 'cdp' } }), KEY)).toBe(false);
    expect(isCurrent(record({ engineConfig: { browser: 'chrome', version: '134.0.6998.35' } }), KEY)).toBe(false);
  });

  it('is stale when a component version differs; missing components count as empty', () => {
    const s = staleness(record({ components: { full: '0.0.1', instrumentation: '0.0.0' } }), KEY);
    expect(s.fields).toEqual(['components']);
    expect(s.differences).toEqual(['components.full: "0.0.1" -> "0.0.0"']);
    expect(staleness(record({ components: undefined }), KEY).fields).toEqual(['components']);
    expect(isCurrent(record({ components: undefined }), { ...KEY, components: {} })).toBe(true);
  });

  it('lists every differing part and describes them in words', () => {
    const s = staleness(
      record({ profileHash: 'sha256:bbbb', engineConfig: {}, components: { full: '9.9.9', instrumentation: '0.0.0' } }),
      KEY,
    );
    expect(s.fields).toEqual(['profileHash', 'engineConfig', 'components']);
    expect(describeStaleFields(s.fields)).toBe('a different profile hash, engine configuration and component versions');
    expect(describeStaleFields(['engineConfig'])).toBe('a different engine configuration');
  });
});

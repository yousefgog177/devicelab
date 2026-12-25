import { describe, expect, it } from 'vitest';
import {
  assertConsistent,
  builtinRules,
  checkProfile,
  createRegistry,
  defineRule,
  formatResult,
  packageName,
  RuleDefinitionError,
  RuleRegistry,
  RuleViolationError,
} from '../src/index.js';
import { consistentProfile, deepFreeze, parts, variant } from './fixtures.js';

const okRule = defineRule({
  id: 'test.always-ok',
  category: 'meta',
  severity: 'error',
  title: 'never fails',
  cites: ['https://example.test/spec'],
  check() {},
});

describe('defineRule', () => {
  it('requires an id of the form category.name', () => {
    expect(() => defineRule({ ...okRule, id: 'NoDot' })).toThrow(RuleDefinitionError);
    expect(() => defineRule({ ...okRule, id: 'gpu.Upper' })).toThrow(/category\.name/);
  });

  it('requires at least one citation, each a spec URL or a data source path', () => {
    expect(() => defineRule({ ...okRule, cites: [] })).toThrow(/no citation/);
    expect(() => defineRule({ ...okRule, cites: ['see the docs'] })).toThrow(/neither an https URL/);
    expect(() => defineRule({ ...okRule, cites: ['http://insecure.test'] })).toThrow(RuleDefinitionError);
    expect(defineRule({ ...okRule, cites: ['research/hardware/gpu.json', 'parts/gpu/*#webgl'] }).cites).toHaveLength(2);
  });

  it('freezes the rule', () => {
    expect(Object.isFrozen(okRule)).toBe(true);
    expect(Object.isFrozen(okRule.cites)).toBe(true);
  });
});

describe('RuleRegistry', () => {
  it('rejects duplicate ids and lists rules sorted by id', () => {
    const r = new RuleRegistry([okRule]);
    expect(() => r.register(okRule)).toThrow(/already registered/);
    const b = defineRule({ ...okRule, id: 'test.a-first', category: 'display' });
    r.register(b);
    expect(r.list().map((x) => x.id)).toEqual(['test.a-first', 'test.always-ok']);
    expect(r.list({ category: 'display' }).map((x) => x.id)).toEqual(['test.a-first']);
    expect(r.get('test.always-ok')).toBe(okRule);
  });

  it('throws on an unknown rule in `only`', () => {
    expect(() => checkProfile(consistentProfile(), { only: ['gpu.nope'] })).toThrow(/unknown rule/);
  });

  it('accepts violations returned from check as well as reported through report.fail', () => {
    const returning = defineRule({
      ...okRule,
      id: 'test.returns',
      severity: 'warning',
      check: () => [{ paths: 'a.b', message: 'returned' }],
    });
    const reporting = defineRule({
      ...okRule,
      id: 'test.reports',
      check(_p, report) {
        report.fail(['c', 'd'], 'reported', { fix: { c: 1 } });
      },
    });
    const result = new RuleRegistry([returning, reporting]).check(consistentProfile());
    expect(result.violations.map((v) => [v.rule, v.severity, v.paths, v.message])).toEqual([
      ['test.reports', 'error', ['c', 'd'], 'reported'],
      ['test.returns', 'warning', ['a.b'], 'returned'],
    ]);
    expect(result.violations[0]?.fix).toEqual({ c: 1 });
    expect(result.violations[0]?.cites).toEqual(['https://example.test/spec']);
  });

  it('turns a rule that throws into an error violation', () => {
    const broken = defineRule({
      ...okRule,
      id: 'test.broken',
      severity: 'warning',
      check() {
        throw new Error('boom');
      },
    });
    const result = new RuleRegistry([broken]).check(consistentProfile());
    expect(result.ok).toBe(false);
    expect(result.violations[0]).toMatchObject({ severity: 'error', message: 'rule threw: boom' });
  });

  it('counts rules that do not apply separately', () => {
    const never = defineRule({ ...okRule, id: 'test.never', appliesTo: () => false });
    const result = new RuleRegistry([never, okRule]).check(consistentProfile());
    expect(result).toMatchObject({ passed: 1, notApplicable: 1, errors: 0 });
    expect(result.outcomes.map((o) => o.status)).toEqual(['passed', 'not-applicable']);
  });
});

describe('built-in rules', () => {
  it('have unique ids, a title and at least one citation each', () => {
    const ids = builtinRules.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const r of builtinRules) {
      expect(r.cites.length, r.id).toBeGreaterThan(0);
      expect(r.title.length, r.id).toBeGreaterThan(0);
    }
    expect(createRegistry().size).toBe(builtinRules.length);
    expect(packageName).toBe('@devicelab/rules');
  });

  it('are sorted by id', () => {
    const ids = builtinRules.map((r) => r.id);
    expect(ids).toEqual([...ids].sort());
  });
});

describe('checkProfile on the consistent RTX 5070 Ti example', () => {
  it('passes every rule that applies', () => {
    const result = checkProfile(consistentProfile(), { parts });
    expect(result.violations).toEqual([]);
    expect(result).toMatchObject({ ok: true, errors: 0, warnings: 0, profileId: 'win11-edge159-rtx5070ti-1440p' });
    expect(result.passed + result.notApplicable).toBe(builtinRules.length);
    expect(result.lines).toEqual([`✔ ${result.passed} rules passed`]);
  });

  it('is deterministic and does not mutate its input', () => {
    const frozen = deepFreeze(consistentProfile());
    const a = checkProfile(frozen, { parts });
    const b = checkProfile(frozen, { parts });
    expect(a).toEqual(b);
    const broken = deepFreeze(
      variant((p) => {
        if (p.os) p.os.name = 'linux';
        if (p.memory) p.memory.deviceMemoryGB = 0.5;
      }),
    );
    expect(checkProfile(broken, { parts })).toEqual(checkProfile(broken, { parts }));
  });

  it('formats violations like `devicelab profile lint`', () => {
    const p = variant((d) => {
      if (d.memory) d.memory.deviceMemoryGB = 0.5;
      if (d.network) d.network = { tls: { encryptedClientHello: 'on' }, dns: { httpsRecords: false } };
    });
    const result = checkProfile(p, { parts });
    expect(result.errors).toBe(1);
    expect(result.warnings).toBe(1);
    expect(result.lines[0]).toMatch(/^✔ \d+ rules passed {3}⚠ 1 warning {3}✖ 1 error$/);
    expect(result.lines).toContain(
      '⚠ net.ech-needs-https-records  network.tls.encryptedClientHello is "on" but dns.httpsRecords is false',
    );
    expect(result.lines.some((l) => l.startsWith('✖ hw.device-memory-reported  '))).toBe(true);
    expect(formatResult(result).split('\n')).toEqual(result.lines);
  });

  it('honours waivers and reports them', () => {
    const p = variant((d) => {
      if (d.display?.viewport) d.display.viewport = { width: 4000, height: 3000 };
      d.waive = [{ rule: 'display.viewport-within-avail', reason: 'kiosk layout' }];
    });
    const result = checkProfile(p, { parts });
    expect(result.ok).toBe(true);
    expect(result.waived).toHaveLength(1);
    expect(result.waived[0]).toMatchObject({ rule: 'display.viewport-within-avail', reason: 'kiosk layout' });
    expect(result.outcomes.find((o) => o.rule === 'display.viewport-within-avail')?.status).toBe('waived');
    expect(result.lines.at(-1)).toMatch(/^- display\.viewport-within-avail {2}waived \(kiosk layout\)/);
  });

  it('assertConsistent throws EB_RULE_VIOLATION on errors only', () => {
    expect(assertConsistent(consistentProfile(), { parts }).ok).toBe(true);
    const bad = variant((d) => {
      if (d.gpu) d.gpu.backend = 'metal';
    });
    try {
      assertConsistent(bad, { parts });
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(RuleViolationError);
      expect((e as RuleViolationError).code).toBe('EB_RULE_VIOLATION');
      expect((e as RuleViolationError).result.violations.map((v) => v.rule)).toContain('gpu.backend-for-os');
    }
  });

  it('filters by category', () => {
    const result = checkProfile(consistentProfile(), { parts, categories: ['display'] });
    expect(result.outcomes.every((o) => o.category === 'display')).toBe(true);
    expect(result.outcomes.length).toBe(builtinRules.filter((r) => r.category === 'display').length);
  });
});

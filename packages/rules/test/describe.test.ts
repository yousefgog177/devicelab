import { describe, expect, it } from 'vitest';
import { builtinRules, defineRule, describeRule, RULE_CATEGORIES } from '../src/index.js';

describe('RULE_CATEGORIES and describeRule', () => {
  it('lists every category a built-in rule uses, once', () => {
    expect(new Set(RULE_CATEGORIES).size).toBe(RULE_CATEGORIES.length);
    for (const r of builtinRules) expect(RULE_CATEGORIES).toContain(r.category);
  });

  it('describes a rule as plain data, with whether it is conditional', () => {
    const always = defineRule({
      id: 'meta.example-always',
      category: 'meta',
      severity: 'warning',
      title: 'An example',
      cites: ['https://example.test/spec'],
      check: () => [],
    });
    const d = describeRule(always);
    expect(d).toEqual({
      id: 'meta.example-always',
      category: 'meta',
      severity: 'warning',
      title: 'An example',
      cites: ['https://example.test/spec'],
      conditional: false,
    });
    expect(JSON.parse(JSON.stringify(d))).toEqual(d);
    const conditional = defineRule({ ...always, id: 'meta.example-conditional', appliesTo: () => false });
    expect(describeRule(conditional).conditional).toBe(true);
  });

  it('describes every built-in rule with a title and at least one citation', () => {
    for (const r of builtinRules) {
      const d = describeRule(r);
      expect(d.title.length).toBeGreaterThan(0);
      expect(d.cites.length).toBeGreaterThan(0);
    }
  });
});

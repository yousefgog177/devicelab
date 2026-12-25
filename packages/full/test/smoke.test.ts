import { describe, expect, it } from 'vitest';
import { packageName } from '../src/index.js';

describe('@devicelab/full', () => {
  it('loads', () => {
    expect(packageName).toBe('@devicelab/full');
  });
});

import { describe, expect, it } from 'vitest';
import { packageName } from '../src/index.js';

describe('@devicelab/lite', () => {
  it('loads', () => {
    expect(packageName).toBe('@devicelab/lite');
  });
});

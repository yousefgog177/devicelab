import { expect, it } from 'vitest';
import { packageName } from '../src/index.js';

it('loads', () => {
  expect(packageName).toBe('@devicelab/data-pipeline');
});

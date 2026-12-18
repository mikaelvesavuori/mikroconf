import { describe, expect, test } from 'vitest';

import { ValidationError } from '../../src/errors/index.js';

describe('ValidationError', () => {
  test('It should use the provided message', () => {
    const error = new ValidationError('boom');

    expect(error.message).toBe('boom');
    expect(error.name).toBe('ValidationError');
    expect(error.cause).toEqual({ statusCode: 400 });
  });

  test('It should fall back to a default message', () => {
    const error = new ValidationError();

    expect(error.message).toBe('Validation did not pass');
    expect(error.name).toBe('ValidationError');
  });
});

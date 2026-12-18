/**
 * @description Error thrown when configuration validation fails.
 */
export class ValidationError extends Error {
  constructor(message?: string) {
    super(message || 'Validation did not pass');
    this.name = 'ValidationError';
    this.cause = { statusCode: 400 };
  }
}

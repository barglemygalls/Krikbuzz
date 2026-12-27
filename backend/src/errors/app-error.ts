export class AppError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
    readonly details?: Array<{ field: string; message: string }>,
  ) {
    super(message)
    this.name = 'AppError'
  }
}

export function validationError(details: Array<{ field: string; message: string }>) {
  return new AppError(400, 'VALIDATION_ERROR', 'Request validation failed.', details)
}

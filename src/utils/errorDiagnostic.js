import { AppError } from './AppError.js';

export function errorDiagnostic(error) {
  return {code: typeof error?.code === 'string' ? error.code : 'INTERNAL_ERROR',
    errorType: error?.name || 'Error',
    // Expected service errors are actionable; never log arbitrary upstream bodies or URLs.
    message: error instanceof AppError ? error.message.replace(/https?:\/\/\S+/g, '[url]').slice(0, 500) : 'Unexpected processing error.'};
}

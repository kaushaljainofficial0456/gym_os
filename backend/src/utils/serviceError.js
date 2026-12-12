// ============================================================
// SERVICE ERRORS -- how a service says "no" without knowing about HTTP
// responses: throw new ServiceError(409, 'version_changed', 'This document
// was updated...'). The router that called it ends with
// serviceErrorHandler, which turns that into
//   res.status(409).json({ error: 'This document was updated...', code: 'version_changed' })
// -- the same { error, code? } shape the rest of the API already returns --
// and passes anything else on to the central error handler in index.js
// unchanged (an unexpected error stays a logged 500, never leaks detail).
// ============================================================

export class ServiceError extends Error {
  /**
   * @param {number} status  HTTP status the router should answer with
   * @param {string} code    stable machine-readable reason
   * @param {string} message readable sentence, safe to show a user
   * @param {object} [extra] extra JSON fields for the response
   */
  constructor(status, code, message, extra = undefined) {
    super(message);
    this.name = 'ServiceError';
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

export const isServiceError = (e) => e instanceof ServiceError;

/** Express error middleware: mount at the END of a router. */
// eslint-disable-next-line no-unused-vars
export function serviceErrorHandler(err, req, res, next) {
  if (!isServiceError(err)) return next(err);
  res.status(err.status).json({ error: err.message, code: err.code, ...(err.extra || {}) });
}

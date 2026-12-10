// An action that cannot go ahead, with a message fit to show the owner.
// `status` is advisory (what kind of refusal); the Jarvis route never
// answers 401 for one of these -- api.js would sign the owner out.
export class ActionError extends Error {
  constructor(message, { status = 422, code = 'action_failed', detail = null } = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.detail = detail;
  }

  /** The existing route's own refusal, relayed in its own words. */
  static fromRoute(res, fallback = 'That did not go through.') {
    const body = res?.body || {};
    const msg = typeof body.error === 'string' ? body.error : (typeof body.message === 'string' ? body.message : fallback);
    const status = res?.status === 401 ? 403 : (res?.status || 500);
    const code = body.code || (status === 403 ? 'forbidden' : status === 404 ? 'not_found' : status === 409 ? 'conflict' : status >= 500 ? 'server_error' : 'refused');
    return new ActionError(status >= 500 ? 'The server hit an error on this step.' : msg, { status, code, detail: { ...body, routeStatus: res?.status } });
  }
}

/** Throw unless the inner call succeeded. */
export function okOrThrow(res, fallback) {
  if (!res || res.status >= 400) throw ActionError.fromRoute(res, fallback);
  return res.body;
}

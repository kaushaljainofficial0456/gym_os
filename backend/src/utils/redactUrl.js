// ============================================================
// A URL that is safe to write to the access log.
//
// Query strings can carry credentials: the signed provider-callback URLs of
// AI Communication (?k= the WhatsApp inbound key, ?j= a job token, ?t= an
// audio token) and any ?token= / ?signature= / ?code=. Their VALUES are
// masked; parameter names and the path are kept so the line stays useful.
// ============================================================
const SECRET_QUERY = /^(k|j|t|token|sig|signature|secret|code|key|access_token)$/i;

// Paths that carry a credential IN the path itself, because the caller can
// only be given a URL: eSSL eBioServerNew's web hook has no header or
// signature, so its token is the last path segment
// (routes/access.js, POST /api/access/essl/hook/:providerId/:token).
const SECRET_PATHS = [
  /^(\/api\/access\/essl\/hook\/[^/?#]+\/)[^/?#]+/,
];

export function redactUrl(url) {
  let u = String(url ?? '');
  for (const re of SECRET_PATHS) u = u.replace(re, '$1***');
  const q = u.indexOf('?');
  if (q < 0) return u;
  const params = new URLSearchParams(u.slice(q + 1));
  let changed = false;
  for (const k of [...new Set(params.keys())]) {
    if (SECRET_QUERY.test(k)) { params.set(k, '***'); changed = true; }
  }
  return changed ? `${u.slice(0, q)}?${params.toString().replace(/%2A/g, '*')}` : u;
}

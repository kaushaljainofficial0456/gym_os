// ============================================================
// A MINIMAL SOAP 1.1 CLIENT for eSSL's ASMX web services.
//
// eBioServerNew is an ASP.NET .asmx service (namespace http://tempuri.org/,
// SOAPAction "http://tempuri.org/<Method>"), per eSSL's Web API manual and
// the WSDL its demo server publishes. Every request carries the
// eBioServer UserName and Password in the BODY -- there is no API key or
// token -- which is why:
//
//   * calls go through safeFetch: the owner-supplied URL is re-checked
//     against private / internal addresses at call time, redirects are
//     refused (a redirect would carry the credentials elsewhere), and the
//     response is size- and time-bounded;
//   * in production AND preview the URL must be https. Sending a gym's eBioServer
//     password over plain http across the internet is not something a
//     configuration choice should be able to turn on;
//   * nothing here logs or returns the envelope, and errors carry the
//     method name and HTTP status, never the request.
//
// Hand-written rather than a SOAP library: the surface is a handful of
// flat string parameters and one string result per call, and a library
// that parses arbitrary WSDL from a gym's server is more attack surface
// than this needs.
// ============================================================
import { safeFetch, assertSafeUrl, UnsafeUrlError } from '../safeUrl.js';
import { isDeployed } from './feature.js';

export const SOAP_NS = 'http://tempuri.org/';
const METHOD = /^[A-Za-z][A-Za-z0-9_]{1,80}$/;
const PARAM = /^[A-Za-z][A-Za-z0-9_]{0,80}$/;

/* The transport. Always safeFetch in a running server; the test suite
   swaps in a simulated eBioServer (test/esslIntegration.test.js) because
   no real one is reachable from CI -- and refuses to in production, so
   this can never become a way around the URL guard. */
let transport = safeFetch;
export function setSoapTransportForTests(fn) {
  if (isDeployed()) throw new Error('The SOAP transport cannot be replaced in a deployed environment.');
  transport = typeof fn === 'function' ? fn : safeFetch;
}

export function xmlEscape(v) {
  return String(v ?? '')
    // Control characters other than tab / CR / LF are not legal XML 1.0.
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function xmlUnescape(s) {
  return String(s ?? '')
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => safeChar(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => safeChar(Number(d)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}
function safeChar(code) {
  try { return String.fromCodePoint(code); } catch { return ''; }
}

/**
 * The request envelope. `params` is an ORDERED list of [name, value]:
 * ASMX binds by element name, but the order is kept as the WSDL gives it.
 */
export function soapEnvelope(method, params = []) {
  if (!METHOD.test(method)) throw new Error('invalid SOAP method name');
  const body = params.map(([name, value]) => {
    if (!PARAM.test(name)) throw new Error('invalid SOAP parameter name');
    const v = typeof value === 'boolean' ? (value ? 'true' : 'false') : value;
    return `<${name}>${xmlEscape(v)}</${name}>`;
  }).join('');
  return '<?xml version="1.0" encoding="utf-8"?>'
    + '<soap:Envelope xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" '
    + 'xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">'
    + `<soap:Body><${method} xmlns="${SOAP_NS}">${body}</${method}></soap:Body></soap:Envelope>`;
}

/** The text of the first element called `name` (any namespace prefix), or null. */
export function elementText(xml, name) {
  const src = String(xml || '');
  const self = new RegExp(`<(?:[A-Za-z0-9_]+:)?${name}(?:\\s[^>]*)?/>`).exec(src);
  const full = new RegExp(`<(?:[A-Za-z0-9_]+:)?${name}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[A-Za-z0-9_]+:)?${name}>`).exec(src);
  if (full && (!self || full.index <= self.index)) return xmlUnescape(full[1]);
  if (self) return '';
  return null;
}

/** Is this URL one Barbell may send eSSL credentials to? Throws UnsafeUrlError if not. */
export function assertSoapUrl(raw, { isProd = isDeployed() } = {}) {
  const url = assertSafeUrl(raw);
  if (isProd && !url.startsWith('https:')) {
    throw new UnsafeUrlError('The eBioServer address must use https. Barbell will not send your eBioServer password over plain http.');
  }
  return url;
}

/**
 * Call one method. Resolves to
 *   { ok, status, result, out, fault }
 * where `result` is the <MethodResult> string (null if absent) and `out`
 * holds any named out-parameters asked for. Throws only for a URL we will
 * not call or a network failure; an HTTP or SOAP error is a resolved
 * value the caller classifies.
 */
export async function soapCall({ url, method, params = [], outParams = [], timeoutMs = 12000, fetchImpl = transport, isProd } = {}) {
  const target = assertSoapUrl(url, { isProd });
  const res = await fetchImpl(target, {
    method: 'POST',
    headers: {
      'Content-Type': 'text/xml; charset=utf-8',
      SOAPAction: `"${SOAP_NS}${method}"`,
    },
    body: soapEnvelope(method, params),
    timeoutMs,
  });
  if (res.redirected) {
    return { ok: false, status: res.status, result: null, out: {}, fault: 'The eBioServer address answered with a redirect. Use the final address; Barbell does not follow redirects.' };
  }
  if (res.tooLarge) return { ok: false, status: res.status, result: null, out: {}, fault: 'The eBioServer answer was too large.' };
  const text = res.text || '';
  const fault = elementText(text, 'faultstring');
  const result = elementText(text, `${method}Result`);
  const out = Object.fromEntries(outParams.map((p) => [p, elementText(text, p)]));
  return {
    ok: !!res.ok && fault == null && result != null,
    status: res.status,
    result,
    out,
    fault: fault != null ? fault.slice(0, 300) : (!res.ok ? `HTTP ${res.status}` : (result == null ? `No ${method}Result in the answer` : null)),
  };
}

export default { soapEnvelope, soapCall, elementText, xmlEscape, xmlUnescape, assertSoapUrl, SOAP_NS };

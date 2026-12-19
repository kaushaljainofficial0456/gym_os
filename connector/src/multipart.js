// ============================================================
// STREAMING multipart/mixed PARSER for the ISAPI alertStream.
//
// GET /ISAPI/Event/notification/alertStream answers 200 with
//   Content-Type: multipart/mixed; boundary=MIME_boundary
// and then never ends: each event is one part,
//
//   --MIME_boundary\r\n
//   Content-Type: application/json; charset="UTF-8"\r\n
//   Content-Length: 1234\r\n
//   \r\n
//   { ...event JSON... }\r\n
//
// Parts arrive split across TCP chunks at arbitrary points, some firmware
// omits Content-Length or gets it slightly wrong, and a part may be a
// captured picture (image/jpeg). Pictures are SKIPPED without being
// buffered or decoded -- the connector never holds biometric images.
//
// The parser never throws on bad input: it reports a diagnostic and
// resynchronises on the next boundary.
// ============================================================

const CRLF2 = Buffer.from('\r\n\r\n');
const LF2 = Buffer.from('\n\n');

/** Boundary from a Content-Type header, or null. */
export function boundaryFrom(contentType) {
  const m = /boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(String(contentType || ''));
  return m ? (m[1] || m[2]) : null;
}

function parseHeaders(text) {
  const out = {};
  for (const line of text.split(/\r?\n/)) {
    const i = line.indexOf(':');
    if (i > 0) out[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
  }
  return out;
}

export class MultipartParser {
  /**
   * @param {string} boundary
   * @param {{ onPart(headers, body: Buffer), onDiagnostic?(code, detail), maxPartBytes?: number,
   *           keepType?(contentType): boolean }} handlers
   */
  constructor(boundary, { onPart, onDiagnostic = () => {}, maxPartBytes = 256 * 1024, keepType } = {}) {
    if (!boundary) throw new Error('multipart boundary required');
    this.delim = Buffer.from(`--${boundary}`);
    this.onPart = onPart;
    this.onDiagnostic = onDiagnostic;
    this.maxPartBytes = maxPartBytes;
    // Only JSON (and XML, which older firmware uses) is ever kept.
    this.keepType = keepType || ((ct) => !ct || /json|xml|text\/plain/i.test(ct));
    this.buf = Buffer.alloc(0);
    this.state = 'seek';        // seek | headers | body | skip
    this.headers = null;
    this.need = null;           // bytes still expected for a Content-Length body
    this.ended = false;
  }

  push(chunk) {
    if (this.ended || !chunk?.length) return;
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : Buffer.from(chunk);
    // eslint-disable-next-line no-constant-condition
    while (true) {
      const progressed = this.step();
      if (!progressed) break;
    }
    // Bounded memory whatever the device sends.
    if (this.state !== 'skip' && this.buf.length > this.maxPartBytes + 4096) {
      this.onDiagnostic('oversized_part', `${this.buf.length} bytes without a boundary`);
      this.dropToTail();
      this.state = 'seek';
    }
  }

  dropToTail() {
    // Keep only enough bytes to recognise a boundary split across chunks.
    this.buf = this.buf.subarray(Math.max(0, this.buf.length - this.delim.length - 4));
  }

  step() {
    if (this.state === 'seek') {
      const i = this.buf.indexOf(this.delim);
      if (i < 0) { this.dropToTail(); return false; }
      const after = i + this.delim.length;
      if (this.buf.length < after + 2) return false;
      if (this.buf[after] === 0x2d && this.buf[after + 1] === 0x2d) {        // "--": closing delimiter
        this.ended = true;
        this.buf = Buffer.alloc(0);
        return false;
      }
      let j = after;
      while (j < this.buf.length && (this.buf[j] === 0x20 || this.buf[j] === 0x09)) j += 1;   // transport padding
      if (this.buf[j] === 0x0d && this.buf[j + 1] === 0x0a) j += 2;
      else if (this.buf[j] === 0x0a) j += 1;
      else if (j >= this.buf.length - 1) return false;
      this.buf = this.buf.subarray(j);
      this.state = 'headers';
      return true;
    }

    if (this.state === 'headers') {
      let end = this.buf.indexOf(CRLF2);
      let sepLen = 4;
      const lf = this.buf.indexOf(LF2);
      if (lf >= 0 && (end < 0 || lf < end)) { end = lf; sepLen = 2; }
      if (end < 0) {
        if (this.buf.length > 8192) { this.onDiagnostic('bad_part_headers', 'headers too long'); this.state = 'seek'; return true; }
        return false;
      }
      this.headers = parseHeaders(this.buf.subarray(0, end).toString('latin1'));
      this.buf = this.buf.subarray(end + sepLen);
      const cl = this.headers['content-length'];
      const n = cl !== undefined && /^\d+$/.test(cl) ? Number(cl) : null;
      const keep = this.keepType(this.headers['content-type']);
      if (!keep || (n != null && n > this.maxPartBytes)) {
        // A picture or an oversized part: discard without buffering.
        this.onDiagnostic(keep ? 'oversized_part' : 'skipped_binary_part', this.headers['content-type'] || 'unknown');
        this.need = n;
        this.state = 'skip';
        return true;
      }
      this.need = n;
      this.state = 'body';
      return true;
    }

    if (this.state === 'skip') {
      if (this.need != null) {
        const take = Math.min(this.need, this.buf.length);
        this.need -= take;
        this.buf = this.buf.subarray(take);
        if (this.need > 0) return false;
        this.need = null;
        this.state = 'seek';
        return true;
      }
      const i = this.buf.indexOf(this.delim);
      if (i < 0) { this.dropToTail(); return false; }
      this.buf = this.buf.subarray(i);
      this.state = 'seek';
      return true;
    }

    if (this.state === 'body') {
      if (this.need != null) {
        if (this.buf.length < this.need) return false;
        const body = this.buf.subarray(0, this.need);
        const rest = this.buf.subarray(this.need);
        // Trust Content-Length unless something other than whitespace (or
        // the start of the next boundary) follows it. Emitted as soon as
        // the body is complete: a quiet stream must not hold an event back
        // until the next one arrives.
        const k = rest.indexOf(this.delim);
        const gap = (k < 0 ? rest : rest.subarray(0, k)).toString('latin1');
        const lead = gap.replace(/^\s+/, '');
        const partialDelim = k < 0 && lead.length > 0 && this.delim.toString('latin1').startsWith(lead);
        if (/\S/.test(gap) && !partialDelim) {
          this.onDiagnostic('content_length_mismatch', `declared ${this.need}`);
          this.need = null;           // fall back to scanning for the boundary
          return true;
        }
        this.emit(body);
        this.buf = rest;
        this.need = null;
        this.state = 'seek';
        return true;
      }
      const i = this.buf.indexOf(this.delim);
      if (i < 0) return false;
      let body = this.buf.subarray(0, i);
      // Strip the CRLF that belongs to the delimiter line.
      if (body.length >= 2 && body[body.length - 2] === 0x0d && body[body.length - 1] === 0x0a) body = body.subarray(0, -2);
      else if (body.length >= 1 && body[body.length - 1] === 0x0a) body = body.subarray(0, -1);
      this.emit(body);
      this.buf = this.buf.subarray(i);
      this.state = 'seek';
      return true;
    }
    return false;
  }

  emit(body) {
    const headers = this.headers || {};
    this.headers = null;
    try { this.onPart(headers, Buffer.from(body)); } catch (e) { this.onDiagnostic('handler_error', e?.message || String(e)); }
  }
}

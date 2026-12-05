// ============================================================
// WHAT AN UPLOADED IMAGE ACTUALLY IS (2026-12 security hardening).
//
// Every stored-image path (progress photos, the gym logo, profile photos)
// takes a data URL and used to believe the type it declared:
// "data:image/png;base64,<anything>" was stored, and later served, as a
// PNG. The bytes now decide. A payload whose first bytes are not a PNG,
// JPEG, WebP or GIF signature is refused, and a real image with the wrong
// label is stored under its real type -- so what we serve is always what
// it claims to be, whatever a browser's sniffing would make of it.
// ============================================================

/** The image type the bytes start with, or null. */
export function sniffImageType(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47
    && buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a) return 'image/png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  const head = buf.subarray(0, 12).toString('latin1');
  if (head.startsWith('GIF87a') || head.startsWith('GIF89a')) return 'image/gif';
  if (head.startsWith('RIFF') && head.slice(8, 12) === 'WEBP') return 'image/webp';
  return null;
}

/** Sniffs only the first bytes of a base64 string, without decoding all of it. */
export function sniffBase64Image(b64) {
  return sniffImageType(Buffer.from(String(b64 || '').slice(0, 24), 'base64'));
}

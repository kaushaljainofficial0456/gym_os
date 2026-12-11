/**
 * Refuses JSON bodies whose SHAPE is abusive before any validation runs:
 * a list longer than `maxArray`, or more than `maxNodes` values in all.
 * Iterative (an explicit stack), so a deeply nested body cannot overflow
 * the call stack either. Bodies that are not parsed objects pass through.
 */
export function bodyTooLarge(body, { maxArray = 10_000, maxNodes = 300_000 } = {}) {
  if (body === null || typeof body !== 'object') return null;
  const stack = [body];
  let nodes = 0;
  while (stack.length) {
    const v = stack.pop();
    nodes += 1;
    if (nodes > maxNodes) return 'too many values';
    if (Array.isArray(v)) {
      if (v.length > maxArray) return 'a list is too long';
      for (let i = 0; i < v.length; i += 1) if (v[i] !== null && typeof v[i] === 'object') stack.push(v[i]); else nodes += 1;
    } else if (v !== null && typeof v === 'object' && !Buffer.isBuffer(v)) {
      for (const k in v) {
        if (!Object.prototype.hasOwnProperty.call(v, k)) continue;
        const x = v[k];
        if (x !== null && typeof x === 'object') stack.push(x); else nodes += 1;
      }
    }
  }
  return null;
}

export function jsonShapeGuard(limits) {
  return (req, res, next) => {
    const why = bodyTooLarge(req.body, limits);
    if (why) return res.status(413).json({ error: `Request too large: ${why}.` });
    next();
  };
}

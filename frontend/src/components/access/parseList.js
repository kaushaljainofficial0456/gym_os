/**
 * A pasted or exported list of members -> [{ employeeNo, name, phone, email }].
 *
 * Machines export "User ID, Name, Phone" in many spellings, and people paste
 * from Excel (tabs). With a heading row the headings decide; without one the
 * first column is the Employee No. and the rest are told apart by shape.
 */
const HEADINGS = {
  employeeNo: /^(employee|emp|user|person|enroll?ment|enroll|ac|pin|badge|card|staff)?[\s._-]*(no|id|number|code|pin)?\.?$/i,
  name: /name/i,
  phone: /phone|mobile|contact|whatsapp/i,
  email: /e-?mail/i,
};

export function splitLine(line, sep) {
  const out = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const c = line[i];
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') { cell += '"'; i += 1; } else if (c === '"') quoted = false; else cell += c;
    } else if (c === '"' && !cell.trim()) { quoted = true; cell = ''; } else if (c === sep) { out.push(cell.trim()); cell = ''; } else cell += c;
  }
  out.push(cell.trim());
  return out;
}

const looksPhone = (v) => /^[+\d][\d\s()-]{8,}$/.test(v) && v.replace(/\D/g, '').length >= 10;

export function parseList(text) {
  const lines = String(text || '').replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length) return [];
  const sep = lines[0].includes('\t') ? '\t' : lines[0].includes(';') && !lines[0].includes(',') ? ';' : ',';
  const rows = lines.map((l) => splitLine(l, sep));
  const head = {};
  // A heading row names a column we need and holds no digits.
  if (!rows[0].some((c) => /\d/.test(c)) && rows[0].some((c) => HEADINGS.name.test(c) || HEADINGS.phone.test(c) || HEADINGS.email.test(c))) {
    rows[0].forEach((c, i) => {
      const key = HEADINGS.email.test(c) ? 'email' : HEADINGS.phone.test(c) ? 'phone' : HEADINGS.name.test(c) ? 'name' : c && HEADINGS.employeeNo.test(c.trim()) ? 'employeeNo' : null;
      if (key && head[key] == null) head[key] = i;
    });
    if (head.employeeNo != null) {
      return rows.slice(1).map((r) => Object.fromEntries(['employeeNo', 'name', 'phone', 'email'].map((k) => [k, head[k] == null ? '' : r[head[k]] || ''])));
    }
    rows.shift();
  }
  return rows.map(([employeeNo, ...rest]) => {
    const out = { employeeNo, name: '', phone: '', email: '' };
    for (const c of rest) {
      if (!c) continue;
      if (c.includes('@')) out.email ||= c; else if (looksPhone(c)) out.phone ||= c; else out.name ||= c;
    }
    return out;
  });
}

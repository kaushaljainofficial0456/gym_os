// ============================================================
// BRANDS AND MODELS, as an owner knows them -> the adapter that speaks to them.
//
// A brand is not a protocol. This list only says which connection method to
// use and how sure we are:
//   evidence 'reference'  the integration was written against this model
//   evidence 'reported'   other software vendors list it as sending to a cloud
//                         server (ADMS); not checked by us on a real machine
// Nothing here is "confirmed": that needs a real scan at a real gym. A model
// that is not listed is not refused, it is checked with the owner.
//
// adapter null = there is no way to connect it yet, and the screen says so.
// ============================================================
const ADMS = { adapter: 'essl', method: 'direct' };

export const BRANDS = Object.freeze([
  {
    key: 'hikvision', name: 'Hikvision', adapter: 'hikvision', method: 'gym_pc',
    note: 'Needs a Windows PC at the gym that stays on.',
    models: [{ name: 'DS-K1T320EFWX', evidence: 'reference' }],
  },
  {
    key: 'essl', name: 'eSSL', ...ADMS, note: 'The machine connects by itself over the internet.',
    models: ['X990', 'MB160', 'K30 Pro', 'iFace 102', 'uFace 302', 'AiFace Mars', 'AiFace Jupiter', 'AiFace Magnum', 'AiFace Eris', 'AiFace Arion']
      .map((name) => ({ name, evidence: 'reported' })),
  },
  { key: 'zkteco', name: 'ZKTeco', ...ADMS, note: 'The machine connects by itself over the internet.', models: [] },
  {
    key: 'other_adms', name: 'Another brand', ...ADMS, needsCheck: true,
    note: 'Works only if its network menu has "Cloud Server" or "ADMS".', models: [],
  },
  ...[['matrix', 'Matrix COSEC'], ['suprema', 'Suprema']].map(([key, name]) => ({
    key, name, adapter: null, method: null, note: 'Not supported yet.', models: [],
  })),
]);

export const brandByKey = (key) => BRANDS.find((b) => b.key === key) || null;

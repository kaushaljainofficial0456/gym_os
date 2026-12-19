// ============================================================
// THE COMPATIBILITY REGISTRY — manufacturer x model x firmware x method,
// and exactly how far each combination has been proven.
//
// The provider registry (providers/index.js) says what an ADAPTER can do.
// This says what is known about each DEVICE: which adapter and connection
// method reach it, which firmware has been seen, and the status of every
// claim. It is the source of the owner UI's manufacturer / model choice
// and of docs/integrations/PROVIDER_CAPABILITY_MATRIX.md.
//
// Statuses -- the only words used, and none of them is "supported":
//   IMPLEMENTED                     code exists
//   AUTOMATED_TEST_PASSED           code exists and passes simulated tests
//   REAL_HARDWARE_VERIFIED          shown working on this model + firmware
//   REQUIRES_VENDOR_DOCUMENTATION   vendor has not published enough
//   REQUIRES_CREDENTIALS            needs an account, key or licence
//   UNSUPPORTED                     no documented way to do it
//
// A model is never "compatible" because its manufacturer is: every row
// names one model, and REAL_HARDWARE_VERIFIED needs a firmware version.
// ============================================================

export const STATUSES = Object.freeze([
  'IMPLEMENTED', 'AUTOMATED_TEST_PASSED', 'REAL_HARDWARE_VERIFIED',
  'REQUIRES_VENDOR_DOCUMENTATION', 'REQUIRES_CREDENTIALS', 'UNSUPPORTED',
]);

export const MANUFACTURERS = Object.freeze([
  {
    key: 'essl',
    name: 'eSSL',
    verified: true,
    sources: [
      'https://esslsecurity.com/software-integration',
      'eBioServerNew Web API manual v1.3 (27 Mar 2025) and Web Hook manual v1.2 (25 Mar 2025)',
      'WSDL of eSSL demo eBioServerNew and eTimeTrackLite services',
    ],
    models: [
      {
        model: 'Terminals with Cloud Server (ADMS) push',
        firmware: [],
        notes: 'Any eSSL/ZKTeco terminal whose Comm menu offers Cloud Server with HTTPS. No specific model verified.',
        methods: [
          { method: 'push', provider: 'essl', status: 'AUTOMATED_TEST_PASSED',
            note: 'Live in production since before this work; never confirmed on a named model.' },
        ],
        capabilities: {
          attendance: 'AUTOMATED_TEST_PASSED', deviceHealth: 'AUTOMATED_TEST_PASSED', memberSync: 'UNSUPPORTED',
          accessControl: 'REQUIRES_VENDOR_DOCUMENTATION', expiryRead: 'UNSUPPORTED', expiryWrite: 'UNSUPPORTED',
        },
        limitations: ['HTTP-only firmware cannot reach Barbell (https only).', 'No commands are sent to terminals.'],
      },
      {
        model: 'eBioServerNew 2.7 (middleware)',
        firmware: [],
        methods: [
          { method: 'vendor_middleware_push', provider: 'essl_ebioserver', status: 'AUTOMATED_TEST_PASSED', note: 'Web hook. Rollout-gated.' },
          { method: 'vendor_middleware_api', provider: 'essl_ebioserver', status: 'AUTOMATED_TEST_PASSED', note: 'SOAP; only when published over https.' },
        ],
        capabilities: {
          attendance: 'AUTOMATED_TEST_PASSED', deviceHealth: 'AUTOMATED_TEST_PASSED', memberSync: 'AUTOMATED_TEST_PASSED',
          accessControl: 'AUTOMATED_TEST_PASSED', expiryRead: 'UNSUPPORTED', expiryWrite: 'REQUIRES_VENDOR_DOCUMENTATION',
          commandConfirmation: 'UNSUPPORTED',
        },
        limitations: ['Expiry date format undocumented.', 'No confirmation that a terminal applied a block.'],
      },
      {
        model: 'eTimeTrackLite (software)',
        firmware: [],
        methods: [{ method: 'vendor_api', provider: 'essl_etimetracklite', status: 'REQUIRES_CREDENTIALS',
          note: 'API key issued by eSSL; attendance response format unpublished.' }],
        capabilities: { attendance: 'REQUIRES_VENDOR_DOCUMENTATION', memberSync: 'UNSUPPORTED', expiryRead: 'UNSUPPORTED' },
        limitations: ['Not connectable.'],
      },
    ],
  },
  {
    key: 'hikvision',
    name: 'Hikvision',
    verified: true,
    sources: [
      'https://www.hikvision.com/es/products/Access-Control-Products/Face-Recognition-Terminals/Value-Series/ds-k1t320efwx',
      'https://tpp.hikvision.com/Wiki/ISAPI/ (ISAPI developer guide; full schemas need a Hikvision TPP login)',
    ],
    models: [
      {
        model: 'DS-K1T320EFWX',
        firmware: [],
        notes: 'Value Series face terminal with fingerprint and EM card. Hikvision lists ISAPI and ISUP 5.0. '
          + 'Port 8000 is the private SDK / iVMS port, not ISAPI (HTTP 80 / HTTPS 443).',
        methods: [
          { method: 'lan_connector', provider: 'hikvision_isapi', status: 'AUTOMATED_TEST_PASSED',
            note: 'Barbell LAN connector reads ISAPI AcsEvent on the gym network and pushes signed events. Rollout-gated.' },
          { method: 'http_listening_push', provider: null, status: 'REQUIRES_VENDOR_DOCUMENTATION',
            note: 'Device HTTP host push: payload and HTTPS support unverified for this model.' },
          { method: 'isup5', provider: null, status: 'REQUIRES_CREDENTIALS', note: 'Needs Hikvision ISUP server SDK and licence.' },
          { method: 'hikcentral_openapi', provider: null, status: 'REQUIRES_CREDENTIALS', note: 'Needs a HikCentral Professional install; iVMS-4200 is not HikCentral.' },
        ],
        capabilities: {
          attendance: 'AUTOMATED_TEST_PASSED', deviceHealth: 'AUTOMATED_TEST_PASSED',
          eventClassification: 'REQUIRES_VENDOR_DOCUMENTATION',
          memberSync: 'REQUIRES_VENDOR_DOCUMENTATION', accessControl: 'UNSUPPORTED',
          expiryRead: 'REQUIRES_VENDOR_DOCUMENTATION', expiryWrite: 'REQUIRES_VENDOR_DOCUMENTATION',
        },
        limitations: [
          'Which event codes mean "verified face / fingerprint / card" is not public: the connector forwards events as unknown until codes confirmed on the device are configured.',
          'Not tested on hardware.',
        ],
      },
    ],
  },
  {
    key: 'eskilight',
    name: 'Eskilight',
    verified: false,
    sources: [],
    notes: 'No manufacturer, product or documentation under this name was found (searched 2026-11-16; results were all eSSL). '
      + 'Needs the exact brand, model and a photo of the device label before anything is built.',
    models: [],
  },
]);

/** The registry, for the owner UI. */
export function listCompatibility() {
  return { statuses: STATUSES, manufacturers: MANUFACTURERS };
}

/** Which manufacturer an adapter belongs to (for grouping the connect screen). */
export function manufacturerOf(providerKey) {
  for (const m of MANUFACTURERS) {
    for (const model of m.models) {
      if (model.methods.some((x) => x.provider === providerKey)) return m.key;
    }
  }
  return null;
}

export default { STATUSES, MANUFACTURERS, listCompatibility, manufacturerOf };

// ============================================================
// A MOCK Hikvision terminal for tests. Modelled on what the reference
// DS-K1T320EFWX (firmware V3.5.2) actually returned when tested by hand:
//   - HTTP Digest (MD5, qop=auth) on every ISAPI path
//   - GET /ISAPI/System/deviceInfo  -> XML
//   - GET /ISAPI/Event/notification/alertStream -> 200
//       multipart/mixed; boundary=MIME_boundary, JSON parts carrying
//       AccessControllerEvent (with FaceRect on face events)
//   - GET /ISAPI/Event/notification/capabilities -> notSupport
// It is NOT the physical device; tests built on it prove the connector's
// behaviour against this model of the device, nothing more.
//
// The Digest check is written here independently of src/digest.js so a
// bug there cannot be mirrored and hidden.
// ============================================================
import http from 'node:http';
import { createHash, randomBytes } from 'node:crypto';

const md5 = (s) => createHash('md5').update(s).digest('hex');
export const BOUNDARY = 'MIME_boundary';
export const SERIAL = 'DS-K1T320EFWX20240101V035200ENFV1234567';

export function deviceInfoXml(serial = SERIAL) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<DeviceInfo version="2.0" xmlns="http://www.isapi.org/ver20/XMLSchema">
<deviceName>Reception</deviceName>
<deviceID>255</deviceID>
<model>DS-K1T320EFWX</model>
<serialNumber>${serial}</serialNumber>
<macAddress>aa:bb:cc:dd:ee:ff</macAddress>
<firmwareVersion>V3.5.2</firmwareVersion>
<firmwareReleasedDate>build 230101</firmwareReleasedDate>
<deviceType>ACS</deviceType>
</DeviceInfo>`;
}

const istIso = (ms) => {
  const d = new Date(ms + 330 * 60_000).toISOString().slice(0, 19);
  return `${d}+05:30`;
};

/** An AccessControllerEvent envelope like the device sends. */
export function accessEvent({ at = Date.now(), major = 5, minor = 75, employeeNo = '1001', serialNo = 1, verifyMode = 'cardOrFaceOrFp', attendanceStatus = 'undefined', face = true } = {}) {
  const ace = {
    deviceName: 'Reception', majorEventType: major, subEventType: minor,
    cardReaderNo: 1, verifyNo: 1, serialNo, frontSerialNo: serialNo - 1,
    currentVerifyMode: verifyMode, currentEvent: true, attendanceStatus, statusValue: 0,
    userType: 'normal', mask: 'no', picturesNumber: face ? 1 : 0, purePwdVerifyEnable: true,
  };
  if (employeeNo) { ace.employeeNoString = employeeNo; ace.name = 'Rahul Sharma'; }
  if (face) ace.FaceRect = { height: 0.3, width: 0.2, x: 0.4, y: 0.2 };
  return {
    ipAddress: '192.168.100.132', portNo: 80, protocol: 'HTTP', macAddress: 'aa:bb:cc:dd:ee:ff',
    channelID: 1, dateTime: istIso(at), activePostCount: 1, eventType: 'AccessControllerEvent',
    eventState: 'active', eventDescription: 'Access Controller Event', AccessControllerEvent: ace,
  };
}

export function jsonPart(obj, { contentLength = true } = {}) {
  const body = Buffer.from(JSON.stringify(obj));
  return Buffer.concat([
    Buffer.from(`--${BOUNDARY}\r\nContent-Type: application/json; charset="UTF-8"\r\n${contentLength ? `Content-Length: ${body.length}\r\n` : ''}\r\n`),
    body, Buffer.from('\r\n'),
  ]);
}

export function imagePart(bytes = 4096) {
  const body = randomBytes(bytes);
  return Buffer.concat([
    Buffer.from(`--${BOUNDARY}\r\nContent-Type: image/jpeg\r\nContent-Length: ${body.length}\r\n\r\n`),
    body, Buffer.from('\r\n'),
  ]);
}

/**
 * Start the mock. `script(res, ctx)` writes the alertStream; default
 * writes nothing and holds the stream open.
 */
export async function startMockDevice({ username = 'admin', password = 'test-pass-123', serial = SERIAL, script = null, timeXml = true } = {}) {
  const nonces = new Set();
  const state = { requests: [], authFailures: 0, streams: 0, openStreams: new Set() };
  const server = http.createServer((req, res) => {
    state.requests.push(`${req.method} ${req.url}`);
    if (req.method !== 'GET') { res.writeHead(405); return res.end(); }
    const auth = req.headers.authorization || '';
    const p = Object.fromEntries([...auth.matchAll(/(\w+)=(?:"([^"]*)"|([^,\s]+))/g)].map((m) => [m[1], m[2] ?? m[3]]));
    const ok = auth.startsWith('Digest ') && nonces.has(p.nonce) && p.username === username && p.uri === req.url
      && p.response === md5(`${md5(`${username}:${p.realm}:${password}`)}:${p.nonce}:${p.nc}:${p.cnonce}:${p.qop}:${md5(`GET:${req.url}`)}`);
    if (!ok) {
      if (auth) state.authFailures += 1;
      const nonce = randomBytes(16).toString('hex');
      nonces.add(nonce);
      res.writeHead(401, { 'WWW-Authenticate': `Digest qop="auth", realm="IP Camera(K1234)", nonce="${nonce}", stale="FALSE", opaque="", algorithm="MD5"` });
      return res.end('<?xml version="1.0"?><userCheck><statusValue>401</statusValue></userCheck>');
    }
    if (req.url === '/ISAPI/System/deviceInfo') {
      res.writeHead(200, { 'Content-Type': 'application/xml' });
      return res.end(deviceInfoXml(serial));
    }
    if (req.url === '/ISAPI/System/time' && timeXml) {
      res.writeHead(200, { 'Content-Type': 'application/xml' });
      return res.end(`<Time><timeMode>NTP</timeMode><localTime>${istIso(Date.now())}</localTime><timeZone>CST-5:30:00</timeZone></Time>`);
    }
    if (req.url === '/ISAPI/Event/notification/capabilities') {
      res.writeHead(200, { 'Content-Type': 'application/xml' });
      return res.end('<ResponseStatus><statusCode>4</statusCode><subStatusCode>notSupport</subStatusCode></ResponseStatus>');
    }
    if (req.url === '/ISAPI/Event/notification/alertStream') {
      state.streams += 1;
      res.writeHead(200, { 'Content-Type': `multipart/mixed; boundary=${BOUNDARY}`, Connection: 'keep-alive' });
      res.flushHeaders();   // the device answers at once, then streams
      state.openStreams.add(res);
      res.on('close', () => state.openStreams.delete(res));
      if (script) script(res, state);
      return undefined;
    }
    res.writeHead(404, { 'Content-Type': 'application/xml' });
    return res.end('<ResponseStatus><subStatusCode>notSupport</subStatusCode></ResponseStatus>');
  });
  server.listen(0, '127.0.0.1');
  await new Promise((r) => server.on('listening', r));
  const device = { name: 'Reception', host: '127.0.0.1', port: server.address().port, username, password };
  const close = () => new Promise((r) => { for (const s of state.openStreams) s.destroy(); server.closeAllConnections(); server.close(r); });
  return { device, state, server, close, dropStreams: () => { for (const s of state.openStreams) s.destroy(); } };
}

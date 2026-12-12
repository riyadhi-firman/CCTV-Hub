import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { WebSocket } from 'ws';

process.env.CCTV_TEST = 'true';
const drivers = await import('../server/drivers.ts');
const { createApp, attachEventWebSocketServer, computeBackoffSecs } = await import('../server.ts');

test('M5 Unit Tests: Backoff math, ONVIF PTZ SOAP payloads & ISAPI event XML parser', () => {
  assert.equal(computeBackoffSecs(0, 30), 30);
  assert.equal(computeBackoffSecs(1, 30), 60);
  assert.equal(computeBackoffSecs(2, 30), 120);
  assert.equal(computeBackoffSecs(10, 30), 600);

  const panLeft = drivers.buildOnvifPtzSoapBody('Profile_1', 'pan_left', 0.6);
  assert.ok(panLeft.includes('ContinuousMove'));
  assert.ok(panLeft.includes('x="-0.60"'));

  const zoomIn = drivers.buildOnvifPtzSoapBody('Profile_1', 'zoom_in', 0.8);
  assert.ok(zoomIn.includes('Zoom x="0.80"'));

  const stop = drivers.buildOnvifPtzSoapBody('Profile_1', 'stop', 0.5);
  assert.ok(stop.includes('tptz:Stop'));

  const xml = `
    <EventNotificationList>
      <EventNotificationAlert>
        <eventType>videoloss</eventType>
        <eventState>active</eventState>
        <channelID>2</channelID>
      </EventNotificationAlert>
      <EventNotificationAlert>
        <eventType>diskerror</eventType>
        <eventState>active</eventState>
      </EventNotificationAlert>
      <EventNotificationAlert>
        <eventType>VMD</eventType>
        <eventState>active</eventState>
        <dynChannelID>1</dynChannelID>
      </EventNotificationAlert>
      <EventNotificationAlert>
        <eventType>videoloss</eventType>
        <eventState>inactive</eventState>
        <channelID>3</channelID>
      </EventNotificationAlert>
    </EventNotificationList>`;

  const parsed = drivers.parseIsapiEventsXml(xml);
  assert.equal(parsed.length, 3);
  assert.equal(parsed[0].event_type, 'video_loss');
  assert.equal(parsed[0].severity, 'critical');
  assert.equal(parsed[0].channel_number, 2);
  assert.equal(parsed[1].event_type, 'hdd_error');
  assert.equal(parsed[2].event_type, 'motion');
  assert.equal(parsed[2].channel_number, 1);
});

test('M5 Integration: ONVIF PTZ, Health Monitor Sweeps, Realtime WebSocket Events, RBAC & Audit Filters', async () => {
  process.env.CCTV_ALLOW_LOOPBACK_FOR_TEST = 'true';

  const ptzSoapRequests = [];
  let isapiPort = 0;

  const mockOnvif = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      if (req.url === '/onvif/device_service') {
        if (body.includes('GetCapabilities')) {
          res.writeHead(200, { 'Content-Type': 'application/soap+xml' });
          res.end(`<s:Envelope><s:Body><tds:GetCapabilitiesResponse><tds:Capabilities>
            <tt:PTZ><tt:XAddr>http://127.0.0.1:${onvifPort}/onvif/ptz_service</tt:XAddr></tt:PTZ>
          </tds:Capabilities></tds:GetCapabilitiesResponse></s:Body></s:Envelope>`);
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/soap+xml' });
        res.end(`<s:Envelope><s:Body><tds:GetDeviceInformationResponse>
          <tds:Manufacturer>OnvifTest</tds:Manufacturer><tds:Model>PTZ-Dom</tds:Model>
        </tds:GetDeviceInformationResponse></s:Body></s:Envelope>`);
        return;
      }
      if (req.url === '/onvif/media_service') {
        res.writeHead(200, { 'Content-Type': 'application/soap+xml' });
        res.end(`<s:Envelope><s:Body><trt:GetProfilesResponse>
          <trt:Profiles token="Profile_PTZ_1">
            <tt:Name>Lobby PTZ</tt:Name>
            <tt:VideoSourceConfiguration><tt:SourceToken>VS1</tt:SourceToken></tt:VideoSourceConfiguration>
            <tt:VideoEncoderConfiguration><tt:Encoding>H264</tt:Encoding><tt:Resolution><tt:Width>1920</tt:Width><tt:Height>1080</tt:Height></tt:Resolution></tt:VideoEncoderConfiguration>
          </trt:Profiles>
        </trt:GetProfilesResponse></s:Body></s:Envelope>`);
        return;
      }
      if (req.url === '/onvif/ptz_service') {
        ptzSoapRequests.push(body);
        res.writeHead(200, { 'Content-Type': 'application/soap+xml' });
        res.end('<s:Envelope><s:Body><tptz:ContinuousMoveResponse/></s:Body></s:Envelope>');
        return;
      }
      res.writeHead(404);
      res.end();
    });
  });

  const mockIsapi = http.createServer((req, res) => {
    if (req.url === '/ISAPI/System/deviceInfo') {
      res.writeHead(200, { 'Content-Type': 'application/xml' });
      res.end('<DeviceInfo><deviceName>NVR Gudang</deviceName><model>DS-7608</model></DeviceInfo>');
      return;
    }
    if (req.url === '/ISAPI/Streaming/channels') {
      res.writeHead(200, { 'Content-Type': 'application/xml' });
      res.end(`<StreamingChannelList><StreamingChannel>
        <id>101</id><channelName>Pintu Gudang</channelName>
        <Video><videoCodecType>H.264</videoCodecType><videoResolutionWidth>1920</videoResolutionWidth><videoResolutionHeight>1080</videoResolutionHeight></Video>
      </StreamingChannel></StreamingChannelList>`);
      return;
    }
    if (req.url === '/ISAPI/Event/notification/alertStream') {
      res.writeHead(200, { 'Content-Type': 'application/xml' });
      res.end(`<EventNotificationAlert><eventType>videoloss</eventType><eventState>active</eventState><channelID>1</channelID></EventNotificationAlert>`);
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await Promise.all([
    new Promise((r) => mockOnvif.listen(0, '127.0.0.1', r)),
    new Promise((r) => mockIsapi.listen(0, '127.0.0.1', r)),
  ]);
  const onvifPort = mockOnvif.address().port;
  isapiPort = mockIsapi.address().port;

  const app = createApp();
  const apiServer = http.createServer(app);
  attachEventWebSocketServer(apiServer);
  await new Promise((r) => apiServer.listen(0, '127.0.0.1', r));
  const port = apiServer.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;
  const wsBaseUrl = `ws://127.0.0.1:${port}`;

  let wsClient = null;

  try {
    // 1. Check security headers on API endpoints
    const healthRes = await fetch(`${baseUrl}/api/v1/health`);
    assert.equal(healthRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(healthRes.headers.get('x-frame-options'), 'DENY');
    assert.equal(healthRes.headers.get('referrer-policy'), 'no-referrer');

    // 2. Bootstrap Admin + create Viewer
    const bootRes = await fetch(`${baseUrl}/api/v1/auth/bootstrap`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'admin',
        display_name: 'Admin M5',
        password: 'AdminPassword!2026',
      }),
    });
    const { access_token: adminToken } = await bootRes.json();

    await fetch(`${baseUrl}/api/v1/users`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'viewer1',
        display_name: 'Viewer Satu',
        password: 'ViewerPassword!2026',
        role: 'viewer',
      }),
    });
    const viewerLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'viewer1', password: 'ViewerPassword!2026' }),
    });
    const { access_token: viewerToken } = await viewerLogin.json();

    // 3. Register ONVIF PTZ device & ISAPI NVR
    const saveDev = async (name, devPort, protocol, ptzSupported) => {
      const r = await fetch(`${baseUrl}/api/v1/devices/wizard-save`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name,
          host: '127.0.0.1',
          port: devPort,
          rtsp_port: 554,
          protocol,
          username: 'admin',
          password: 'CamPassword!',
          channels: [
            {
              channel_number: 1,
              external_token: 'Profile_PTZ_1',
              name: `${name} CH1`,
              codec: 'H264',
              ptz_supported: ptzSupported,
              is_enabled: true,
            },
          ],
        }),
      });
      assert.equal(r.status, 201);
      return r.json();
    };

    const onvifDev = await saveDev('Kamera PTZ', onvifPort, 'onvif', true);
    const isapiDev = await saveDev('NVR Gudang', isapiPort, 'isapi', false);

    const chRes = await fetch(`${baseUrl}/api/v1/streams/channels`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const channels = await chRes.json();
    const ptzChannel = channels.find((c) => c.device_id === onvifDev.id);

    // 4. Viewer forbidden from PTZ & manual monitor check
    const viewerPtz = await fetch(`${baseUrl}/api/v1/ptz/control`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${viewerToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ channel_id: ptzChannel.id, command: 'pan_left', speed: 0.5 }),
    });
    assert.equal(viewerPtz.status, 403);

    const viewerCheck = await fetch(`${baseUrl}/api/v1/monitor/check-now`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${viewerToken}` },
    });
    assert.equal(viewerCheck.status, 403);

    // 5. Admin sends ONVIF PTZ ContinuousMove + Stop & verifies Audit Log filtering
    const ptzMove = await fetch(`${baseUrl}/api/v1/ptz/control`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ channel_id: ptzChannel.id, command: 'pan_left', speed: 0.7 }),
    });
    assert.equal(ptzMove.status, 200);

    const ptzStop = await fetch(`${baseUrl}/api/v1/ptz/control`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ channel_id: ptzChannel.id, command: 'stop' }),
    });
    assert.equal(ptzStop.status, 200);
    assert.equal(ptzSoapRequests.length, 2);
    assert.ok(ptzSoapRequests[0].includes('ContinuousMove'));
    assert.ok(ptzSoapRequests[1].includes('tptz:Stop'));

    const auditFiltered = await fetch(
      `${baseUrl}/api/v1/audit-logs?action=ptz&actor=admin`,
      { headers: { Authorization: `Bearer ${adminToken}` } },
    );
    assert.equal(auditFiltered.status, 200);
    const auditEntries = await auditFiltered.json();
    assert.equal(auditEntries.length, 1);
    assert.equal(auditEntries[0].action, 'ptz.move');

    // 6. WebSocket rejects missing/invalid token & accepts valid JWT
    await assert.rejects(
      () =>
        new Promise((resolve, reject) => {
          const badWs = new WebSocket(`${wsBaseUrl}/api/v1/events/ws?token=invalid`);
          badWs.on('open', () => reject(new Error('Should not open')));
          badWs.on('error', reject);
        }),
    );

    const receivedWsEvents = [];
    wsClient = await new Promise((resolve, reject) => {
      const ws = new WebSocket(`${wsBaseUrl}/api/v1/events/ws?token=${encodeURIComponent(adminToken)}`);
      ws.on('open', () => resolve(ws));
      ws.on('error', reject);
    });
    wsClient.on('message', (data) => {
      receivedWsEvents.push(JSON.parse(data.toString('utf8')));
    });

    // 7. Health sweep detects ISAPI video_loss & broadcasts via WebSocket
    const sweep1 = await fetch(`${baseUrl}/api/v1/monitor/check-now`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(sweep1.status, 200);
    const sweep1Json = await sweep1.json();
    assert.equal(sweep1Json.online_count, 2);

    // Stop mock ISAPI server and trigger sweep -> device_offline event broadcast!
    await new Promise((r) => mockIsapi.close(r));
    const sweep2 = await fetch(`${baseUrl}/api/v1/monitor/check-now`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(sweep2.status, 200);
    const sweep2Json = await sweep2.json();
    assert.equal(sweep2Json.offline_count, 1);

    // Allow microtask/socket flush
    await new Promise((r) => setTimeout(r, 80));

    assert.ok(
      receivedWsEvents.some((e) => e.event_type === 'video_loss' && e.device_id === isapiDev.id),
      'Expected realtime WebSocket video_loss event',
    );
    assert.ok(
      receivedWsEvents.some((e) => e.event_type === 'device_offline' && e.device_id === isapiDev.id),
      'Expected realtime WebSocket device_offline event',
    );

    // 8. List & Acknowledge event (Viewer 403, Admin 200)
    const eventsRes = await fetch(`${baseUrl}/api/v1/events?acknowledged=false`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const eventsList = await eventsRes.json();
    assert.ok(eventsList.length >= 2);

    const firstEvt = eventsList[0];
    const viewerAck = await fetch(`${baseUrl}/api/v1/events/${firstEvt.id}/ack`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${viewerToken}` },
    });
    assert.equal(viewerAck.status, 403);

    const adminAck = await fetch(`${baseUrl}/api/v1/events/${firstEvt.id}/ack`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(adminAck.status, 200);
    const acked = await adminAck.json();
    assert.equal(acked.acknowledged, true);
  } finally {
    delete process.env.CCTV_ALLOW_LOOPBACK_FOR_TEST;
    if (wsClient) {
      try {
        wsClient.close();
      } catch {
        // ignore
      }
    }
    await Promise.all([
      new Promise((r) => apiServer.close(r)),
      new Promise((r) => mockOnvif.close(r)),
      new Promise((r) => {
        try {
          mockIsapi.close(r);
        } catch {
          r();
        }
      }),
    ]);
  }
});

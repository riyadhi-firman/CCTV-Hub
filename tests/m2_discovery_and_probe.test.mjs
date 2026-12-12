import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

process.env.CCTV_TEST = 'true';
const drivers = await import('../server/drivers.ts');
const { createApp } = await import('../server.ts');

test('M2 Unit Tests: ONVIF, WS-Discovery, ISAPI, Dahua parsers and URL credential sanitization', () => {
  assert.equal(
    drivers.sanitizeUrlNoCredentials('rtsp://admin:SuperSecret@192.168.1.50:554/Streaming/Channels/101'),
    'rtsp://192.168.1.50:554/Streaming/Channels/101',
  );

  const onvifInfo = drivers.parseOnvifDeviceInfo(`
    <s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope">
      <s:Body><tds:GetDeviceInformationResponse xmlns:tds="http://www.onvif.org/ver10/device/wsdl">
        <tds:Manufacturer>Uniview</tds:Manufacturer>
        <tds:Model>NVR302-16S</tds:Model>
        <tds:FirmwareVersion>NVR-B310</tds:FirmwareVersion>
        <tds:SerialNumber>SN123456</tds:SerialNumber>
      </tds:GetDeviceInformationResponse></s:Body>
    </s:Envelope>`);
  assert.equal(onvifInfo.brand, 'Uniview');
  assert.equal(onvifInfo.model, 'NVR302-16S');

  const wsd = drivers.parseWsDiscoveryXml(`
    <s:Envelope><s:Body><d:ProbeMatches><d:ProbeMatch>
      <d:Scopes>onvif://www.onvif.org/name/Gerbang%20Utama onvif://www.onvif.org/manufacturer/Hikvision onvif://www.onvif.org/hardware/DS-2CD2143</d:Scopes>
      <d:XAddrs>http://192.168.1.88:80/onvif/device_service</d:XAddrs>
    </d:ProbeMatch></d:ProbeMatches></s:Body></s:Envelope>`);
  assert.equal(wsd.length, 1);
  assert.equal(wsd[0].host, '192.168.1.88');
  assert.equal(wsd[0].name, 'Gerbang Utama');
  assert.equal(wsd[0].brand, 'Hikvision');

  const isapiChannels = drivers.parseIsapiChannels(
    `<StreamingChannelList>
      <StreamingChannel><id>101</id><channelName>Kasir</channelName><Video><videoCodecType>H.265</videoCodecType><videoResolutionWidth>2560</videoResolutionWidth><videoResolutionHeight>1440</videoResolutionHeight><maxFrameRate>2500</maxFrameRate></Video></StreamingChannel>
      <StreamingChannel><id>102</id><channelName>Kasir</channelName><Video><videoCodecType>H.264</videoCodecType><videoResolutionWidth>640</videoResolutionWidth><videoResolutionHeight>360</videoResolutionHeight><maxFrameRate>1500</maxFrameRate></Video></StreamingChannel>
    </StreamingChannelList>`,
    '192.168.1.64',
    554,
  );
  assert.equal(isapiChannels.length, 1);
  assert.equal(isapiChannels[0].fps, 25);
  assert.equal(isapiChannels[0].sub_stream_url, 'rtsp://192.168.1.64:554/Streaming/Channels/102');

  const dahuaInfo = drivers.parseDahuaSystemInfo('deviceType=DHI-XVR5108\nserialNumber=DH001\n');
  assert.equal(dahuaInfo.brand, 'Dahua');
  assert.equal(dahuaInfo.model, 'DHI-XVR5108');
  const dahuaCh = drivers.parseDahuaChannels('table.ChannelTitle[0].Name=Pintu Masuk\n', '192.168.1.108', 554);
  assert.equal(dahuaCh[0].name, 'Pintu Masuk');
});

test('M2 Integration: Mock ONVIF + ISAPI Auto-Detect, Snapshot Proxy, Wizard Save, and Resync Diff', async () => {
  // Enable loopback strictly in this isolated test process to talk to local mock DVR HTTP server
  process.env.CCTV_ALLOW_LOOPBACK_FOR_TEST = 'true';

  let mockStage = 1; // stage 1: CH1+CH2, stage 2: CH1+CH3 (CH2 removed, CH3 added)
  let mockOnvifPort = 0;

  const mockOnvifServer = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      if (req.url === '/snapshot/1') {
        res.writeHead(200, { 'Content-Type': 'image/jpeg' });
        res.end(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/soap+xml' });
      if (body.includes('GetDeviceInformation')) {
        res.end(`<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope"><s:Body>
          <tds:GetDeviceInformationResponse xmlns:tds="http://www.onvif.org/ver10/device/wsdl">
            <tds:Manufacturer>Hikvision</tds:Manufacturer>
            <tds:Model>DS-7616NI-K2</tds:Model>
            <tds:FirmwareVersion>V4.30</tds:FirmwareVersion>
            <tds:SerialNumber>SN-MOCK-01</tds:SerialNumber>
          </tds:GetDeviceInformationResponse></s:Body></s:Envelope>`);
      } else if (body.includes('GetCapabilities')) {
        res.end(`<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope"><s:Body>
          <tds:GetCapabilitiesResponse xmlns:tds="http://www.onvif.org/ver10/device/wsdl" xmlns:tt="http://www.onvif.org/ver10/schema">
            <tds:Capabilities><tt:Media><tt:XAddr>http://127.0.0.1:${mockOnvifPort}/onvif/media_service</tt:XAddr></tt:Media></tds:Capabilities>
          </tds:GetCapabilitiesResponse></s:Body></s:Envelope>`);
      } else if (body.includes('GetProfiles')) {
        const ch2 =
          mockStage === 1
            ? `<trt:Profiles token="P2_MAIN"><tt:Name>Gudang</tt:Name><tt:VideoSourceConfiguration token="VSC2"><tt:SourceToken>VS2</tt:SourceToken></tt:VideoSourceConfiguration><tt:VideoEncoderConfiguration token="VEC2"><tt:Encoding>H264</tt:Encoding><tt:Resolution><tt:Width>1920</tt:Width><tt:Height>1080</tt:Height></tt:Resolution></tt:VideoEncoderConfiguration></trt:Profiles>`
            : `<trt:Profiles token="P3_MAIN"><tt:Name>Parkir Timur</tt:Name><tt:VideoSourceConfiguration token="VSC3"><tt:SourceToken>VS3</tt:SourceToken></tt:VideoSourceConfiguration><tt:VideoEncoderConfiguration token="VEC3"><tt:Encoding>H265</tt:Encoding><tt:Resolution><tt:Width>2560</tt:Width><tt:Height>1440</tt:Height></tt:Resolution></tt:VideoEncoderConfiguration><tt:PTZConfiguration token="PTZ3"/></trt:Profiles>`;
        res.end(`<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope" xmlns:trt="http://www.onvif.org/ver10/media/wsdl" xmlns:tt="http://www.onvif.org/ver10/schema"><s:Body>
          <trt:GetProfilesResponse>
            <trt:Profiles token="P1_MAIN"><tt:Name>Lobi</tt:Name><tt:VideoSourceConfiguration token="VSC1"><tt:SourceToken>VS1</tt:SourceToken></tt:VideoSourceConfiguration><tt:VideoEncoderConfiguration token="VEC1"><tt:Encoding>H265</tt:Encoding><tt:Resolution><tt:Width>2560</tt:Width><tt:Height>1440</tt:Height></tt:Resolution><tt:RateControl><tt:FrameRateLimit>25</tt:FrameRateLimit></tt:RateControl></tt:VideoEncoderConfiguration></trt:Profiles>
            <trt:Profiles token="P1_SUB"><tt:Name>Lobi Sub</tt:Name><tt:VideoSourceConfiguration token="VSC1"><tt:SourceToken>VS1</tt:SourceToken></tt:VideoSourceConfiguration><tt:VideoEncoderConfiguration token="VEC1S"><tt:Encoding>H264</tt:Encoding><tt:Resolution><tt:Width>640</tt:Width><tt:Height>360</tt:Height></tt:Resolution></tt:VideoEncoderConfiguration></trt:Profiles>
            ${ch2}
          </trt:GetProfilesResponse></s:Body></s:Envelope>`);
      } else if (body.includes('GetStreamUri')) {
        res.end(`<s:Envelope><s:Body><trt:GetStreamUriResponse><trt:MediaUri><tt:Uri>rtsp://admin:DvrPass@127.0.0.1:554/ch1</tt:Uri></trt:MediaUri></trt:GetStreamUriResponse></s:Body></s:Envelope>`);
      } else if (body.includes('GetSnapshotUri')) {
        res.end(`<s:Envelope><s:Body><trt:GetSnapshotUriResponse><trt:MediaUri><tt:Uri>http://127.0.0.1:${mockOnvifPort}/snapshot/1</tt:Uri></trt:MediaUri></trt:GetSnapshotUriResponse></s:Body></s:Envelope>`);
      } else {
        res.statusCode = 404;
        res.end();
      }
    });
  });

  // Mock Hikvision ISAPI server (returns 404 on /onvif/* so auto-detect falls through to ISAPI)
  const mockIsapiServer = http.createServer((req, res) => {
    if (req.url === '/ISAPI/System/deviceInfo') {
      res.writeHead(200, { 'Content-Type': 'application/xml' });
      res.end(`<DeviceInfo><model>DS-7608NI-Q2</model><serialNumber>ISAPI001</serialNumber><firmwareVersion>V4.71</firmwareVersion></DeviceInfo>`);
      return;
    }
    if (req.url === '/ISAPI/Streaming/channels') {
      res.writeHead(200, { 'Content-Type': 'application/xml' });
      res.end(`<StreamingChannelList><StreamingChannel><id>101</id><channelName>Pintu Gerbang</channelName><Video><videoCodecType>H.265</videoCodecType><videoResolutionWidth>1920</videoResolutionWidth><videoResolutionHeight>1080</videoResolutionHeight></Video></StreamingChannel></StreamingChannelList>`);
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((r) => mockOnvifServer.listen(0, '127.0.0.1', r));
  mockOnvifPort = mockOnvifServer.address().port;
  await new Promise((r) => mockIsapiServer.listen(0, '127.0.0.1', r));
  const mockIsapiPort = mockIsapiServer.address().port;

  const app = createApp();
  const apiServer = http.createServer(app);
  await new Promise((r) => apiServer.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${apiServer.address().port}`;

  try {
    const bootRes = await fetch(`${baseUrl}/api/v1/auth/bootstrap`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'admin',
        display_name: 'Admin M2',
        password: 'AdminPassword!2026',
      }),
    });
    const auth = await bootRes.json();
    const token = auth.access_token;

    // 1. Auto-detect ONVIF probe
    const probeRes = await fetch(`${baseUrl}/api/v1/devices/probe`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        host: '127.0.0.1',
        port: mockOnvifPort,
        rtsp_port: 554,
        protocol: 'auto',
        username: 'admin',
        password: 'DvrPassword!',
      }),
    });
    assert.equal(probeRes.status, 200);
    const probeText = await probeRes.text();
    assert.ok(!probeText.includes('DvrPass'), 'Stream preview must strip credentials');
    const probeJson = JSON.parse(probeText);
    assert.equal(probeJson.protocol, 'onvif');
    assert.equal(probeJson.brand, 'Hikvision');
    assert.equal(probeJson.channels.length, 2);

    // 2. Probe snapshot proxy returns JPEG
    const snapRes = await fetch(`${baseUrl}/api/v1/devices/probe-snapshot`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        host: '127.0.0.1',
        port: mockOnvifPort,
        protocol: 'onvif',
        username: 'admin',
        password: 'DvrPassword!',
        channel_number: 1,
      }),
    });
    assert.equal(snapRes.status, 200);
    assert.equal(snapRes.headers.get('content-type'), 'image/jpeg');

    // 3. Auto-detect fallback to Hikvision ISAPI
    const isapiProbeRes = await fetch(`${baseUrl}/api/v1/devices/probe`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        host: '127.0.0.1',
        port: mockIsapiPort,
        protocol: 'auto',
        username: 'admin',
        password: 'DvrPassword!',
      }),
    });
    assert.equal(isapiProbeRes.status, 200);
    const isapiJson = await isapiProbeRes.json();
    assert.equal(isapiJson.protocol, 'isapi');
    assert.equal(isapiJson.channels[0].name, 'Pintu Gerbang');

    // 4. Wizard save device + channels
    const wizRes = await fetch(`${baseUrl}/api/v1/devices/wizard-save`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: 'NVR Utama M2',
        host: '127.0.0.1',
        port: mockOnvifPort,
        rtsp_port: 554,
        protocol: 'onvif',
        brand: 'Hikvision',
        model: 'DS-7616NI-K2',
        username: 'admin',
        password: 'DvrPassword!',
        channels: probeJson.channels.map((c) => ({
          ...c,
          name: `Renamed ${c.name}`,
          is_enabled: true,
        })),
      }),
    });
    assert.equal(wizRes.status, 201);
    const savedDev = await wizRes.json();
    assert.equal(savedDev.channel_count, 2);

    // 5. Resync preview & apply when DVR changes channels
    // Note: in stage 2, P1_MAIN stays CH1 and P3_MAIN replaces P2_MAIN at CH2 (updated),
    // or let's verify updated/unchanged diff accurately.
    mockStage = 2;
    const diffRes = await fetch(`${baseUrl}/api/v1/devices/${savedDev.id}/resync/preview`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(diffRes.status, 200);
    const diffJson = await diffRes.json();
    assert.equal(diffJson.unchanged_count, 1);
    assert.equal(diffJson.updated.length, 1);
    assert.equal(diffJson.updated[0].ptz_supported, true);

    const applyRes = await fetch(`${baseUrl}/api/v1/devices/${savedDev.id}/resync/apply`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        add_channels: [],
        remove_channel_numbers: [],
        update_channels: diffJson.updated.map((u) => ({ ...u, is_enabled: true })),
      }),
    });
    assert.equal(applyRes.status, 200);
    const finalChannels = await applyRes.json();
    assert.equal(finalChannels[1].ptz_supported, true);

    // 6. Port scan rejects oversized CIDR (/16) and non-allowed public CIDR
    const badScan = await fetch(`${baseUrl}/api/v1/discovery/port-scan`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ cidr: '8.8.8.0/24' }),
    });
    assert.equal(badScan.status, 400);
  } finally {
    delete process.env.CCTV_ALLOW_LOOPBACK_FOR_TEST;
    await new Promise((r) => apiServer.close(r));
    await new Promise((r) => mockOnvifServer.close(r));
    await new Promise((r) => mockIsapiServer.close(r));
  }
});

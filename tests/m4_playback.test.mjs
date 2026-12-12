import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

process.env.CCTV_TEST = 'true';
const drivers = await import('../server/drivers.ts');
const streaming = await import('../server/streaming.ts');
const { createApp } = await import('../server.ts');

test('M4 Unit Tests: ONVIF Profile G, ISAPI search, Dahua mediaFileFind parsers & MediaMTX playback config', () => {
  const onvifXml = `
    <s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope">
      <s:Body><tse:GetRecordingSearchResultsResponse>
        <tse:ResultList><tse:RecordingInformation>
          <tt:RecordingToken>REC_100</tt:RecordingToken>
          <tt:EarliestRecording>2026-12-12T04:00:00Z</tt:EarliestRecording>
          <tt:LatestRecording>2026-12-12T05:30:00Z</tt:LatestRecording>
        </tse:RecordingInformation></tse:ResultList>
      </tse:GetRecordingSearchResultsResponse></s:Body>
    </s:Envelope>`;
  const onvifRes = drivers.parseOnvifSearchResults(onvifXml);
  assert.equal(onvifRes.length, 1);
  assert.equal(onvifRes[0].recordingToken, 'REC_100');

  const isapiXml = `
    <CMSearchResult>
      <matchList>
        <searchMatchItem>
          <timeSpan><startTime>2026-12-12T01:00:00Z</startTime><endTime>2026-12-12T02:00:00Z</endTime></timeSpan>
          <mediaSegmentDescriptor>
            <playbackURI>rtsp://admin:HiddenPass@192.168.1.64:554/Streaming/tracks/101?starttime=20261212T010000Z&amp;endtime=20261212T020000Z</playbackURI>
          </mediaSegmentDescriptor>
        </searchMatchItem>
      </matchList>
    </CMSearchResult>`;
  const isapiSegs = drivers.parseIsapiSearchResults(isapiXml, '192.168.1.64', 554, 1);
  assert.equal(isapiSegs.length, 1);
  assert.ok(!isapiSegs[0].playback_rtsp_url.includes('HiddenPass'));
  assert.equal(
    isapiSegs[0].playback_rtsp_url,
    'rtsp://192.168.1.64:554/Streaming/tracks/101?starttime=20261212T010000Z&endtime=20261212T020000Z',
  );

  const dahuaBody =
    'found=1\nitems[0].StartTime=2026-12-12 06:00:00\nitems[0].EndTime=2026-12-12 06:45:00\n';
  const dahuaSegs = drivers.parseDahuaMediaFiles(dahuaBody, '192.168.1.108', 554, 3);
  assert.equal(dahuaSegs.length, 1);
  assert.equal(
    dahuaSegs[0].playback_rtsp_url,
    'rtsp://192.168.1.108:554/cam/playback?channel=3&starttime=2026_12_12_06_00_00&endtime=2026_12_12_06_45_00',
  );

  const pbUrl = streaming.buildPlaybackRtspUrl(
    'isapi',
    '192.168.1.64',
    554,
    2,
    null,
    '2026-12-12T08:15:00Z',
    '2026-12-12T09:00:00Z',
  );
  assert.equal(
    pbUrl,
    'rtsp://192.168.1.64:554/Streaming/tracks/201?starttime=20261212T081500Z&endtime=20261212T090000Z',
  );

  const pbCfg = streaming.buildMediaMtxPlaybackConfig(
    'pb_test_1',
    pbUrl,
    'admin',
    'Secret',
    'H264',
    4.0,
    true,
    true,
  );
  assert.equal(pbCfg.transcoded, true);
  assert.equal(pbCfg.config.record, false);
  assert.ok(pbCfg.config.runOnDemand?.includes('setpts=PTS/4.00'));
});

test('M4 Integration: Playback Search (ISAPI, Dahua, ONVIF Profile G) & Playback Seek/Speed Relay', async () => {
  process.env.CCTV_ALLOW_LOOPBACK_FOR_TEST = 'true';
  process.env.ENABLE_H265_TRANSCODE = 'true';

  const mtxPaths = new Map();
  const mockMtx = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      if (req.url?.startsWith('/v3/config/paths/add/')) {
        const name = req.url.replace('/v3/config/paths/add/', '');
        mtxPaths.set(name, JSON.parse(body));
        res.writeHead(200);
        res.end('{}');
        return;
      }
      res.writeHead(404);
      res.end();
    });
  });

  // Mock Hikvision ISAPI DVR
  const mockIsapi = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      if (req.url === '/ISAPI/ContentMgmt/search' && req.method === 'POST') {
        res.writeHead(200, { 'Content-Type': 'application/xml' });
        res.end(`<CMSearchResult><matchList><searchMatchItem>
          <timeSpan><startTime>2026-12-12T02:00:00Z</startTime><endTime>2026-12-12T03:00:00Z</endTime></timeSpan>
          <mediaSegmentDescriptor><playbackURI>rtsp://admin:DvrSecret!@127.0.0.1:554/Streaming/tracks/101?starttime=20261212T020000Z&amp;endtime=20261212T030000Z</playbackURI></mediaSegmentDescriptor>
        </searchMatchItem></matchList></CMSearchResult>`);
        return;
      }
      res.writeHead(404);
      res.end();
    });
  });

  // Mock Dahua DVR
  const mockDahua = http.createServer((req, res) => {
    if (req.url?.includes('action=factory.create')) {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('result=OBJ_999\n');
    } else if (req.url?.includes('action=findFile')) {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('OK\n');
    } else if (req.url?.includes('action=findNextFile')) {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('found=1\nitems[0].StartTime=2026-12-12 04:00:00\nitems[0].EndTime=2026-12-12 05:00:00\n');
    } else if (req.url?.includes('action=close') || req.url?.includes('action=destroy')) {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('OK\n');
    } else {
      res.writeHead(404);
      res.end();
    }
  });

  await Promise.all([
    new Promise((r) => mockMtx.listen(0, '127.0.0.1', r)),
    new Promise((r) => mockIsapi.listen(0, '127.0.0.1', r)),
    new Promise((r) => mockDahua.listen(0, '127.0.0.1', r)),
  ]);

  const mtxPort = mockMtx.address().port;
  const isapiPort = mockIsapi.address().port;
  const dahuaPort = mockDahua.address().port;
  process.env.MEDIAMTX_API_URL = `http://127.0.0.1:${mtxPort}`;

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
        display_name: 'Admin M4',
        password: 'AdminPassword!2026',
      }),
    });
    const { access_token: token } = await bootRes.json();

    // Register ISAPI and Dahua devices
    const saveDev = async (name, port, protocol) => {
      const r = await fetch(`${baseUrl}/api/v1/devices/wizard-save`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name,
          host: '127.0.0.1',
          port,
          rtsp_port: 554,
          protocol,
          username: 'admin',
          password: 'DvrSecret!',
          channels: [
            {
              channel_number: 1,
              name: `${name} CH1`,
              codec: 'H264',
              ptz_supported: false,
              is_enabled: true,
            },
          ],
        }),
      });
      assert.equal(r.status, 201);
      return r.json();
    };

    const isapiDev = await saveDev('Hikvision NVR', isapiPort, 'isapi');
    const dahuaDev = await saveDev('Dahua XVR', dahuaPort, 'dahua');

    const chListRes = await fetch(`${baseUrl}/api/v1/streams/channels`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const allChannels = await chListRes.json();
    const isapiCh = allChannels.find((c) => c.device_id === isapiDev.id);
    const dahuaCh = allChannels.find((c) => c.device_id === dahuaDev.id);

    // 1. Search ISAPI segments (credentials stripped)
    const isapiSearch = await fetch(`${baseUrl}/api/v1/playback/search`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        channel_id: isapiCh.id,
        from: '2026-12-12T00:00:00Z',
        to: '2026-12-12T23:59:59Z',
      }),
    });
    assert.equal(isapiSearch.status, 200);
    const isapiText = await isapiSearch.text();
    assert.ok(!isapiText.includes('DvrSecret'), 'Must not leak DVR password');
    const isapiJson = JSON.parse(isapiText);
    assert.equal(isapiJson.segments.length, 1);
    assert.equal(isapiJson.segments[0].duration_secs, 3600);

    // 2. Search Dahua segments
    const dahuaSearch = await fetch(`${baseUrl}/api/v1/playback/search`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        channel_id: dahuaCh.id,
        from: '2026-12-12T00:00:00Z',
        to: '2026-12-12T23:59:59Z',
      }),
    });
    assert.equal(dahuaSearch.status, 200);
    const dahuaJson = await dahuaSearch.json();
    assert.equal(dahuaJson.segments.length, 1);

    // 3. Start Playback seek at 02:15 with speed 4x
    const pbStart = await fetch(`${baseUrl}/api/v1/playback/start`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        channel_id: isapiCh.id,
        seek_time: '2026-12-12T02:15:00Z',
        end_time: '2026-12-12T03:00:00Z',
        speed: 4,
        browser_supports_h265: true,
      }),
    });
    assert.equal(pbStart.status, 200);
    const pbBody = await pbStart.text();
    assert.ok(!pbBody.includes('DvrSecret'));
    const pbJson = JSON.parse(pbBody);
    assert.equal(pbJson.speed, 4);

    const cfg = mtxPaths.get(pbJson.path_name);
    assert.equal(cfg.record, false);
    assert.ok(cfg.runOnDemand.includes('setpts=PTS/4.00'));
    assert.ok(cfg.runOnDemand.includes('starttime=20261212T021500Z'));

    // 4. Reject invalid playback speed (> 8x)
    const badSpeed = await fetch(`${baseUrl}/api/v1/playback/start`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        channel_id: isapiCh.id,
        seek_time: '2026-12-12T02:15:00Z',
        end_time: '2026-12-12T03:00:00Z',
        speed: 16,
      }),
    });
    assert.equal(badSpeed.status, 400);
  } finally {
    delete process.env.CCTV_ALLOW_LOOPBACK_FOR_TEST;
    delete process.env.ENABLE_H265_TRANSCODE;
    delete process.env.MEDIAMTX_API_URL;
    await Promise.all([
      new Promise((r) => apiServer.close(r)),
      new Promise((r) => mockMtx.close(r)),
      new Promise((r) => mockIsapi.close(r)),
      new Promise((r) => mockDahua.close(r)),
    ]);
  }
});

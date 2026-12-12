import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

process.env.CCTV_TEST = 'true';
const streaming = await import('../server/streaming.ts');
const { createApp } = await import('../server.ts');

test('M3 Unit Tests: MediaMTX path naming, passthrough vs H.265 transcode, and path traversal guard', () => {
  const pathName = streaming.buildMediaMtxPathName(
    '12345678-1234-1234-1234-1234567890ab',
    2,
    'sub',
  );
  assert.equal(pathName, 'cam_123456781234_ch2_sub');

  const passthrough = streaming.buildMediaMtxPathConfig(
    pathName,
    'rtsp://192.168.1.50:554/Streaming/Channels/202',
    'admin',
    'SecretPass',
    'H265',
    true,
    true,
  );
  assert.equal(passthrough.transcoded, false);
  assert.equal(passthrough.config.record, false);
  assert.equal(passthrough.config.sourceOnDemand, true);
  assert.equal(
    passthrough.config.source,
    'rtsp://admin:SecretPass@192.168.1.50:554/Streaming/Channels/202',
  );
  assert.equal(passthrough.config.runOnDemand, undefined);

  const transcoded = streaming.buildMediaMtxPathConfig(
    pathName,
    'rtsp://192.168.1.50:554/Streaming/Channels/201',
    'admin',
    'SecretPass',
    'H.265',
    true,
    false,
  );
  assert.equal(transcoded.transcoded, true);
  assert.equal(transcoded.config.record, false);
  assert.equal(transcoded.config.source, 'publisher');
  assert.ok(transcoded.config.runOnDemand?.includes('libx264'));
  assert.ok(transcoded.config.runOnDemand?.includes(`rtsp://127.0.0.1:8554/${pathName}`));

  assert.equal(streaming.isSafePathSegment('cam_1234_ch1_sub'), true);
  assert.equal(streaming.isSafePathSegment('index.m3u8'), true);
  assert.equal(streaming.isSafePathSegment('..'), false);
  assert.equal(streaming.isSafePathSegment('../secret'), false);
});

test('M3 Integration: Shared MediaMTX provisioning, conditional H.265 transcode, WHEP & HLS proxy', async () => {
  process.env.CCTV_ALLOW_LOOPBACK_FOR_TEST = 'true';
  process.env.ENABLE_H265_TRANSCODE = 'true';

  const mtxPaths = new Map();
  let addCount = 0;
  let patchCount = 0;

  // Mock MediaMTX HTTP API + WHEP + HLS server
  const mockMtxServer = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      if (req.url?.startsWith('/v3/config/paths/add/')) {
        const name = req.url.replace('/v3/config/paths/add/', '');
        if (mtxPaths.has(name)) {
          res.writeHead(409, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'already exists' }));
          return;
        }
        addCount += 1;
        mtxPaths.set(name, JSON.parse(body));
        res.writeHead(200);
        res.end('{}');
        return;
      }

      if (req.url?.startsWith('/v3/config/paths/patch/')) {
        const name = req.url.replace('/v3/config/paths/patch/', '');
        patchCount += 1;
        mtxPaths.set(name, JSON.parse(body));
        res.writeHead(200);
        res.end('{}');
        return;
      }

      if (req.url?.endsWith('/whep') && req.method === 'POST') {
        res.writeHead(201, { 'Content-Type': 'application/sdp' });
        res.end('v=0\r\no=- 12345 1 IN IP4 127.0.0.1\r\ns=MockAnswer\r\n');
        return;
      }

      if (req.url?.endsWith('/index.m3u8') && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
        res.end('#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:2\n');
        return;
      }

      res.writeHead(404);
      res.end();
    });
  });

  await new Promise((r) => mockMtxServer.listen(0, '127.0.0.1', r));
  const mtxPort = mockMtxServer.address().port;
  const mtxBase = `http://127.0.0.1:${mtxPort}`;

  process.env.MEDIAMTX_API_URL = mtxBase;
  process.env.MEDIAMTX_WHEP_BASE_URL = mtxBase;
  process.env.MEDIAMTX_HLS_BASE_URL = mtxBase;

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
        display_name: 'Admin M3',
        password: 'AdminPassword!2026',
      }),
    });
    const { access_token: token } = await bootRes.json();

    // Save a device with 1 H.265 channel via wizard-save
    const wizRes = await fetch(`${baseUrl}/api/v1/devices/wizard-save`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: 'NVR Lantai 1',
        host: '127.0.0.1',
        port: 80,
        rtsp_port: 554,
        protocol: 'onvif',
        username: 'dvradmin',
        password: 'SuperSecretDvrPassword!',
        channels: [
          {
            channel_number: 1,
            name: 'Lobby Utama',
            codec: 'H265',
            resolution: '2560x1440',
            fps: 25,
            main_stream_url: 'rtsp://127.0.0.1:554/Streaming/Channels/101',
            sub_stream_url: 'rtsp://127.0.0.1:554/Streaming/Channels/102',
            ptz_supported: true,
            is_enabled: true,
          },
        ],
      }),
    });
    assert.equal(wizRes.status, 201);

    // 1. List live channels
    const chRes = await fetch(`${baseUrl}/api/v1/streams/channels`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(chRes.status, 200);
    const channels = await chRes.json();
    assert.equal(channels.length, 1);
    const lobby = channels[0];
    assert.equal(lobby.name, 'Lobby Utama');

    // 2. Start Sub stream (browser supports H265 -> passthrough, record: false)
    const startSub = await fetch(`${baseUrl}/api/v1/streams/start`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        channel_id: lobby.id,
        quality: 'sub',
        browser_supports_h265: true,
      }),
    });
    assert.equal(startSub.status, 200);
    const subBody = await startSub.text();
    assert.ok(!subBody.includes('SuperSecretDvrPassword'), 'Must never leak DVR password');
    const subSession = JSON.parse(subBody);
    assert.equal(subSession.quality, 'sub');
    assert.equal(subSession.transcoded, false);
    assert.equal(addCount, 1);

    // Second viewer opens same sub stream -> idempotent patch reusing single shared path
    const startSubViewer2 = await fetch(`${baseUrl}/api/v1/streams/start`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        channel_id: lobby.id,
        quality: 'sub',
        browser_supports_h265: true,
      }),
    });
    assert.equal(startSubViewer2.status, 200);
    assert.equal(addCount, 1);
    assert.equal(patchCount, 1);

    const storedSubCfg = mtxPaths.get(subSession.path_name);
    assert.equal(storedSubCfg.record, false);
    assert.equal(storedSubCfg.sourceOnDemand, true);
    assert.ok(storedSubCfg.source.includes('Channels/102'));

    // 3. Start Main stream for non-HEVC browser -> triggers FFmpeg H.265 -> H.264 transcode
    const startMainNoHevc = await fetch(`${baseUrl}/api/v1/streams/start`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        channel_id: lobby.id,
        quality: 'main',
        browser_supports_h265: false,
      }),
    });
    assert.equal(startMainNoHevc.status, 200);
    const mainSession = await startMainNoHevc.json();
    assert.equal(mainSession.transcoded, true);
    assert.equal(mainSession.codec, 'H264');
    const storedMainCfg = mtxPaths.get(mainSession.path_name);
    assert.equal(storedMainCfg.record, false);
    assert.ok(storedMainCfg.runOnDemand.includes('libx264'));

    // 4. WHEP proxy requires auth and relays SDP
    const unauthWhep = await fetch(`${baseUrl}${subSession.whep_url}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/sdp' },
      body: 'v=0\r\n',
    });
    assert.equal(unauthWhep.status, 401);

    const whepRes = await fetch(`${baseUrl}${subSession.whep_url}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/sdp',
      },
      body: 'v=0\r\n',
    });
    assert.equal(whepRes.status, 201);
    const sdpAnswer = await whepRes.text();
    assert.ok(sdpAnswer.includes('MockAnswer'));

    // 5. HLS proxy relays playlist
    const hlsRes = await fetch(`${baseUrl}${subSession.hls_url}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(hlsRes.status, 200);
    const m3u8 = await hlsRes.text();
    assert.ok(m3u8.includes('#EXTM3U'));
  } finally {
    delete process.env.CCTV_ALLOW_LOOPBACK_FOR_TEST;
    delete process.env.ENABLE_H265_TRANSCODE;
    delete process.env.MEDIAMTX_API_URL;
    delete process.env.MEDIAMTX_WHEP_BASE_URL;
    delete process.env.MEDIAMTX_HLS_BASE_URL;
    await new Promise((r) => apiServer.close(r));
    await new Promise((r) => mockMtxServer.close(r));
  }
});

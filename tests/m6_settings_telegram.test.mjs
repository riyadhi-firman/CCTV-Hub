import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

process.env.CCTV_TEST = 'true';
const { createApp, validateSafeLogoUrl, maskBotToken } = await import('../server.ts');

test('Settings & Telegram Unit Tests: logo XSS sanitizer and bot token masking', () => {
  assert.equal(validateSafeLogoUrl('https://cdn.example.com/logo.png').ok, true);
  assert.equal(validateSafeLogoUrl('data:image/png;base64,iVBORw0KGgo=').ok, true);
  assert.equal(validateSafeLogoUrl('javascript:alert(1)').ok, false);
  assert.equal(validateSafeLogoUrl('data:text/html;base64,PHNjcmlwdD4=').ok, false);

  const badSvg = `data:image/svg+xml;base64,${Buffer.from('<svg onload="alert(1)"><script>x()</script></svg>').toString('base64')}`;
  assert.equal(validateSafeLogoUrl(badSvg).ok, false);

  const masked = maskBotToken('123456789:ABCdefGHIjklMNOpqrSTUvwxYZ');
  assert.equal(masked, '123456***wxYZ');
  assert.ok(!masked.includes('ABCdef'));
});

test('Settings & Telegram Integration: Branding, Encrypted Bot Token, Test Bot, Alert Dispatch & RBAC', async () => {
  process.env.CCTV_ALLOW_LOOPBACK_FOR_TEST = 'true';

  const telegramCalls = [];
  const mockTelegram = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      telegramCalls.push({ url: req.url, body: JSON.parse(body || '{}') });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, result: { message_id: 101 } }));
    });
  });

  await new Promise((r) => mockTelegram.listen(0, '127.0.0.1', r));
  const tgPort = mockTelegram.address().port;
  process.env.TELEGRAM_API_BASE_URL = `http://127.0.0.1:${tgPort}`;

  const app = createApp();
  const apiServer = http.createServer(app);
  await new Promise((r) => apiServer.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${apiServer.address().port}`;

  try {
    // 1. Unauthenticated public settings endpoint exposes branding only
    const pubBefore = await fetch(`${baseUrl}/api/v1/settings/public`);
    assert.equal(pubBefore.status, 200);
    const pubBeforeJson = await pubBefore.json();
    assert.equal(pubBeforeJson.app_name, 'CCTV Hub');
    assert.equal('telegram_chat_id' in pubBeforeJson, false);

    // 2. Bootstrap Admin + create Operator
    const bootRes = await fetch(`${baseUrl}/api/v1/auth/bootstrap`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'admin',
        display_name: 'Admin Settings',
        password: 'AdminPassword!2026',
      }),
    });
    const { access_token: adminToken } = await bootRes.json();

    await fetch(`${baseUrl}/api/v1/users`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'operator1',
        display_name: 'Operator Satu',
        password: 'OperatorPassword!2026',
        role: 'operator',
      }),
    });
    const opLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'operator1', password: 'OperatorPassword!2026' }),
    });
    const { access_token: opToken } = await opLogin.json();

    // 3. Operator cannot read or update Admin settings
    const opGet = await fetch(`${baseUrl}/api/v1/settings`, {
      headers: { Authorization: `Bearer ${opToken}` },
    });
    assert.equal(opGet.status, 403);

    const opPatch = await fetch(`${baseUrl}/api/v1/settings`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${opToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ app_name: 'Hack' }),
    });
    assert.equal(opPatch.status, 403);

    // 4. Reject unsafe XSS logo payload
    const badLogoRes = await fetch(`${baseUrl}/api/v1/settings`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ logo_data_url: 'javascript:alert(1)' }),
    });
    assert.equal(badLogoRes.status, 400);

    // 5. Admin updates branding, logo, grid default & encrypted Telegram Bot settings
    const secretBotToken = '99887766:SECRET_TELEGRAM_TOKEN_XYZ9';
    const patchRes = await fetch(`${baseUrl}/api/v1/settings`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        app_name: 'Sentinel Command',
        app_subtitle: 'Pusat Monitoring Gudang Utama',
        logo_data_url: 'data:image/png;base64,iVBORw0KGgo=',
        accent_color: '#10B981',
        default_grid_layout: 9,
        telegram_enabled: true,
        telegram_bot_token: secretBotToken,
        telegram_chat_id: '-10099887766',
        telegram_notify_events: ['device_offline', 'video_loss'],
      }),
    });
    assert.equal(patchRes.status, 200);
    const patchText = await patchRes.text();
    assert.ok(!patchText.includes('SECRET_TELEGRAM_TOKEN'), 'Must never return plaintext bot token');
    const patchJson = JSON.parse(patchText);
    assert.equal(patchJson.app_name, 'Sentinel Command');
    assert.equal(patchJson.default_grid_layout, 9);
    assert.equal(patchJson.has_telegram_bot_token, true);
    assert.equal(patchJson.telegram_bot_token_masked, '998877***XYZ9');

    // Public settings updated
    const pubAfter = await (await fetch(`${baseUrl}/api/v1/settings/public`)).json();
    assert.equal(pubAfter.app_name, 'Sentinel Command');
    assert.equal(pubAfter.accent_color, '#10B981');
    assert.equal(pubAfter.default_grid_layout, 9);

    // 6. Test Telegram endpoint uses stored encrypted token & chat ID
    const testTg = await fetch(`${baseUrl}/api/v1/settings/telegram/test`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(testTg.status, 200);
    assert.equal(telegramCalls.length, 1);
    assert.equal(telegramCalls[0].url, `/bot${secretBotToken}/sendMessage`);
    assert.equal(telegramCalls[0].body.chat_id, '-10099887766');
    assert.ok(telegramCalls[0].body.text.includes('[Sentinel Command]'));

    // 7. Register an unreachable device and trigger monitor sweep -> auto-forwards alert to Telegram
    await fetch(`${baseUrl}/api/v1/devices`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'NVR Pintu Selatan',
        host: '127.0.0.1',
        port: 1,
        rtsp_port: 554,
        protocol: 'rtsp',
        username: 'admin',
        password: 'DvrPassword!123',
      }),
    });

    await fetch(`${baseUrl}/api/v1/monitor/check-now`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
    });

    // Wait briefly for async Telegram fetch
    await new Promise((r) => setTimeout(r, 120));
    assert.ok(
      telegramCalls.some(
        (c) =>
          c.body.text.includes('DEVICE_OFFLINE') &&
          c.body.text.includes('NVR Pintu Selatan'),
      ),
      'Expected offline monitoring alert to be forwarded to Telegram Bot API',
    );

    // 8. Verify settings update is recorded in Audit Log
    const auditRes = await fetch(`${baseUrl}/api/v1/audit-logs?action=settings`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const auditList = await auditRes.json();
    assert.equal(auditList.length, 1);
    assert.equal(auditList[0].action, 'settings.update');

    // 9. Verify allowed_device_cidrs allows whitelisted public IP while still blocking loopback & metadata
    delete process.env.CCTV_ALLOW_LOOPBACK_FOR_TEST;

    const blockedPublic = await fetch(`${baseUrl}/api/v1/devices`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'BAP RT 01',
        host: '103.140.131.161',
        port: 80,
        rtsp_port: 5554,
        username: 'admin',
        password: 'DvrPassword!123',
      }),
    });
    assert.equal(blockedPublic.status, 400);

    const updateCidrsRes = await fetch(`${baseUrl}/api/v1/settings`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        allowed_device_cidrs: '10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,103.140.131.161',
      }),
    });
    assert.equal(updateCidrsRes.status, 200);
    const updatedCidrsJson = await updateCidrsRes.json();
    assert.ok(updatedCidrsJson.allowed_device_cidrs.includes('103.140.131.161/32'));

    const allowedPublic = await fetch(`${baseUrl}/api/v1/devices`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'BAP RT 01',
        host: '103.140.131.161',
        port: 80,
        rtsp_port: 5554,
        username: 'admin',
        password: 'DvrPassword!123',
      }),
    });
    assert.equal(allowedPublic.status, 201);

    // Even when 0.0.0.0/0 is enabled, loopback & cloud metadata remain permanently blocked
    await fetch(`${baseUrl}/api/v1/settings`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ allowed_device_cidrs: '0.0.0.0/0' }),
    });
    for (const alwaysBlocked of ['127.0.0.1', '169.254.169.254']) {
      const resBlocked = await fetch(`${baseUrl}/api/v1/devices`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Blocked Probe',
          host: alwaysBlocked,
          port: 80,
          username: 'admin',
          password: 'DvrPassword!123',
        }),
      });
      assert.equal(resBlocked.status, 400, `Expected ${alwaysBlocked} to remain blocked`);
    }
  } finally {
    delete process.env.CCTV_ALLOW_LOOPBACK_FOR_TEST;
    delete process.env.TELEGRAM_API_BASE_URL;
    await Promise.all([
      new Promise((r) => apiServer.close(r)),
      new Promise((r) => mockTelegram.close(r)),
    ]);
  }
});

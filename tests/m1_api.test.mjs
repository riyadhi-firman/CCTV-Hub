import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

process.env.CCTV_TEST = 'true';
const { createApp } = await import('../server.ts');

async function startTestServer() {
  const app = createApp();
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  return { server, baseUrl };
}

test('M1 Auth bootstrap, RBAC, SSRF guard, and Device CRUD without credential leaks', async () => {
  const { server, baseUrl } = await startTestServer();
  try {
    // 1. Bootstrap status starts needing setup
    const statusRes = await fetch(`${baseUrl}/api/v1/auth/bootstrap-status`);
    assert.equal(statusRes.status, 200);
    const statusJson = await statusRes.json();
    assert.equal(statusJson.needs_setup, true);

    // 2. Bootstrap initial admin
    const bootRes = await fetch(`${baseUrl}/api/v1/auth/bootstrap`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'admin',
        display_name: 'Ops Admin',
        password: 'AdminPassword!2026',
      }),
    });
    assert.equal(bootRes.status, 201);
    const bootAuth = await bootRes.json();
    assert.ok(bootAuth.access_token);
    assert.ok(bootAuth.refresh_token);
    assert.equal(bootAuth.user.role, 'admin');

    // 3. Second bootstrap must fail with 409
    const bootAgain = await fetch(`${baseUrl}/api/v1/auth/bootstrap`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'admin2',
        display_name: 'Evil Admin',
        password: 'AdminPassword!2026',
      }),
    });
    assert.equal(bootAgain.status, 409);

    // 4. Reject SSRF loopback & cloud metadata IPs
    for (const blockedHost of ['127.0.0.1', 'localhost', '169.254.169.254', '8.8.8.8']) {
      const ssrfRes = await fetch(`${baseUrl}/api/v1/devices`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${bootAuth.access_token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          name: 'Blocked Probe',
          host: blockedHost,
          port: 80,
          username: 'admin',
          password: 'secret',
        }),
      });
      assert.equal(ssrfRes.status, 400, `Expected 400 for blocked host ${blockedHost}`);
    }

    // 5. Create LAN DVR device and ensure password/ciphertext never returned
    const secretPass = 'DvrUltraSecret#99';
    const createRes = await fetch(`${baseUrl}/api/v1/devices`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${bootAuth.access_token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: 'NVR Gudang Timur',
        host: '192.168.10.25',
        port: 80,
        rtsp_port: 554,
        protocol: 'onvif',
        brand: 'Hikvision',
        username: 'admin',
        password: secretPass,
      }),
    });
    assert.equal(createRes.status, 201);
    const createdText = await createRes.text();
    assert.ok(!createdText.includes(secretPass));
    assert.ok(!createdText.includes('encrypted_password'));
    const createdDevice = JSON.parse(createdText);
    assert.equal(createdDevice.has_credentials, true);

    // 6. Create viewer user and enforce RBAC on device creation
    const userRes = await fetch(`${baseUrl}/api/v1/users`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${bootAuth.access_token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        username: 'viewer1',
        display_name: 'Petugas Pantau',
        password: 'ViewerPassword!99',
        role: 'viewer',
      }),
    });
    assert.equal(userRes.status, 201);

    const viewerLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'viewer1', password: 'ViewerPassword!99' }),
    });
    assert.equal(viewerLogin.status, 200);
    const viewerAuth = await viewerLogin.json();

    const forbiddenCreate = await fetch(`${baseUrl}/api/v1/devices`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${viewerAuth.access_token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: 'Unauthorized NVR',
        host: '192.168.10.30',
        port: 80,
        username: 'admin',
        password: 'secret',
      }),
    });
    assert.equal(forbiddenCreate.status, 403);

    // 7. Refresh token rotation invalidates old refresh token
    const refresh1 = await fetch(`${baseUrl}/api/v1/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: bootAuth.refresh_token }),
    });
    assert.equal(refresh1.status, 200);
    const refreshReuse = await fetch(`${baseUrl}/api/v1/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: bootAuth.refresh_token }),
    });
    assert.equal(refreshReuse.status, 401);

    const metricsUnauth = await fetch(`${baseUrl}/api/v1/system/metrics`);
    assert.equal(metricsUnauth.status, 401);

    const metricsRes = await fetch(`${baseUrl}/api/v1/system/metrics`, {
      headers: { Authorization: `Bearer ${bootAuth.access_token}` },
    });
    assert.equal(metricsRes.status, 200);
    const metrics = await metricsRes.json();
    assert.equal(typeof metrics.cpu?.percent, 'number');
    assert.equal(typeof metrics.cpu?.cores, 'number');
    assert.ok(metrics.ram?.total_bytes > 0);
    assert.ok(metrics.disk?.total_bytes > 0);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

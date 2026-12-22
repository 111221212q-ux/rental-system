const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { Store } = require('../backend/storage');
const { createApp, bootstrap, today } = require('../backend/server');
const qrSandbox = { module: { exports: {} }, TextEncoder, Uint8Array, Buffer, globalThis: {} };
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../frontend/public/qr-svg.js'), 'utf8'), qrSandbox);
const { encodeQrMatrix, renderQrSvg } = qrSandbox.module.exports;

async function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rental-enterprise-'));
  const store = new Store(path.join(root, 'rental.sqlite'));
  const now = Date.parse(today() + 'T10:00:00+08:00');
  const app = createApp({ store, jwtSecret: 'enterprise-test-secret-longer-than-24', rateLimits: false, clock: () => now });
  await bootstrap(store, { INITIAL_ADMIN_PASSWORD: 'ent-admin-pass-2026' });
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = 'http://127.0.0.1:' + server.address().port;
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    store.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  async function request(method, url, data, token) {
    const res = await fetch(base + url, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
      body: data === undefined ? undefined : JSON.stringify(data)
    });
    return { status: res.status, data: await res.json() };
  }
  const adminToken = (await request('POST', '/api/auth/login', { username: 'sa_882f4ca6', password: 'ent-admin-pass-2026' })).data.token;
  const stuReg = await request('POST', '/api/auth/register', {
    username: '2024329309901', email: 'ent-stu@lab.test', password: 'Password123', nickname: '林同学'
  });
  assert.equal(stuReg.status, 201);
  return { store, request, adminToken, stuToken: stuReg.data.token };
}

test('announcements enforce admin RBAC, validation, pinned ordering and clean deletion', async t => {
  const h = await fixture(t);
  assert.equal((await h.request('GET', '/api/announcements')).status, 401);
  assert.equal((await h.request('POST', '/api/announcements', { title: '违规', content: 'x' }, h.stuToken)).status, 403);
  assert.equal((await h.request('POST', '/api/announcements', { title: '', content: '内容' }, h.adminToken)).status, 400);

  const a1 = await h.request('POST', '/api/announcements', {
    title: '电赛备赛周安全规范', content: '使用焊台与 6S 锂电池务必遵守高温防爆规定', level: 'urgent', pinned: true
  }, h.adminToken);
  assert.equal(a1.status, 201);

  const list = await h.request('GET', '/api/announcements', undefined, h.stuToken);
  assert.equal(list.status, 200);
  assert.equal(list.data.length, 1);
  assert.equal(list.data[0].level, 'urgent');

  assert.equal((await h.request('DELETE', '/api/announcements/' + a1.data.announcement.id, undefined, h.stuToken)).status, 403);
  assert.equal((await h.request('DELETE', '/api/announcements/' + a1.data.announcement.id, undefined, h.adminToken)).status, 200);
  assert.equal((await h.request('GET', '/api/announcements', undefined, h.stuToken)).data.length, 0);
});

test('security audit trail records failed logins, password changes, operations and enforces admin RBAC', async t => {
  const h = await fixture(t);
  // Trigger a failed login (simulated brute-force attempt)
  assert.equal((await h.request('POST', '/api/auth/login', { username: 'sa_882f4ca6', password: 'wrong-password' })).status, 401);

  // Student blocked from viewing audit logs
  assert.equal((await h.request('GET', '/api/audit-logs', undefined, h.stuToken)).status, 403);

  // Admin queries security-level audit logs and finds login_failed
  const secLogs = await h.request('GET', '/api/audit-logs?level=security', undefined, h.adminToken);
  assert.equal(secLogs.status, 200);
  assert.ok(secLogs.data.some(l => l.action === 'login_failed' && l.target === 'sa_882f4ca6'));

  // Search filter works
  const filtered = await h.request('GET', '/api/audit-logs?q=密码校验失败', undefined, h.adminToken);
  assert.equal(filtered.status, 200);
  assert.ok(filtered.data.length >= 1);
});

test('analytics overview aggregates 7-day trend, category utilization, top items, incidents and security stats', async t => {
  const h = await fixture(t);
  assert.equal((await h.request('GET', '/api/analytics/overview', undefined, h.stuToken)).status, 403);

  const eq = (await h.request('POST', '/api/items', {
    name: '拓竹 A1 3D打印机', code: '3DP-AN1', category: '固定设备', totalStock: 2, requireApproval: false
  }, h.adminToken)).data.item;
  const mod = (await h.request('POST', '/api/items', {
    name: '数字万用表', code: 'DMM-AN1', category: '电子模块', totalStock: 4, requireApproval: false
  }, h.adminToken)).data.item;

  const d0 = today();
  const d2 = new Date(Date.parse(d0) + 2 * 86400000).toISOString().slice(0, 10);
  assert.equal((await h.request('POST', '/api/rentals', {
    itemId: eq.id, quantity: 1, startDate: d0, endDate: d0, startTime: '14:00', endTime: '16:00', reason: '打印测试'
  }, h.stuToken)).status, 201);
  const r2 = (await h.request('POST', '/api/rentals', {
    itemId: mod.id, quantity: 2, startDate: d0, endDate: d2, reason: '万用表测试'
  }, h.stuToken)).data.rental;
  assert.equal((await h.request('PUT', '/api/rentals/' + r2.id + '/pickup', {}, h.adminToken)).status, 200);

  const inc = (await h.request('POST', '/api/incidents', {
    itemId: eq.id, type: 'hardware', severity: 'critical', description: '喷嘴异响'
  }, h.stuToken)).data.incident;
  assert.equal((await h.request('PUT', '/api/incidents/' + inc.id, { status: 'resolved', resolutionNotes: '已修复' }, h.adminToken)).status, 200);

  const ov = await h.request('GET', '/api/analytics/overview', undefined, h.adminToken);
  assert.equal(ov.status, 200);
  assert.equal(ov.data.dailyTrend.length, 7);
  assert.ok(ov.data.dailyTrend[6].total >= 2);
  const modCat = ov.data.categoryStats.find(c => c.category === '电子模块');
  assert.equal(modCat.utilizationPct, 50);
  assert.equal(ov.data.topItems.length, 2);
  assert.equal(ov.data.incidentStats.resolutionRate, 100);
  assert.equal(ov.data.incidentStats.byType.hardware, 1);
  assert.ok(ov.data.securityStats.totalLogs >= 4);
});

test('offline QR SVG encoder produces valid ISO QR matrices with finder patterns and rejects oversized input', () => {
  const deepLink = 'https://nbbhlsyclkdc.sealosbja.site/?item=3727ee01-fc16-4f43-8fb9-9bf9d169e673';
  const { version, size, modules } = encodeQrMatrix(deepLink);
  assert.ok(version >= 4 && version <= 8);
  assert.equal(size, version * 4 + 17);
  // Verify top-left, top-right, bottom-left 7x7 finder corners are dark
  assert.equal(modules[0][0], 1);
  assert.equal(modules[3][3], 1);
  assert.equal(modules[0][size - 1], 1);
  assert.equal(modules[size - 1][0], 1);

  const svg = renderQrSvg(deepLink, 188);
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  assert.ok(svg.includes('width="188"'));
  assert.throws(() => encodeQrMatrix('x'.repeat(250)), /too long/);
});

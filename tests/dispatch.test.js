const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Store } = require('../backend/storage');
const { createApp, bootstrap, today } = require('../backend/server');

const day = offset => new Date(Date.parse(today()) + offset * 86400000).toISOString().slice(0, 10);

async function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rental-dispatch-'));
  const store = new Store(path.join(root, 'rental.sqlite'));
  let now = Date.parse(day(1) + 'T10:30:00+08:00');
  const app = createApp({ store, jwtSecret: 'dispatch-test-secret-longer-than-24', rateLimits: false, clock: () => now });
  await bootstrap(store, { INITIAL_ADMIN_PASSWORD: 'dispatch-admin-pass' });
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
  const adminToken = (await request('POST', '/api/auth/login', { username: 'sa_882f4ca6', password: 'dispatch-admin-pass' })).data.token;
  async function registerStudent(username, nickname) {
    const r = await request('POST', '/api/auth/register', {
      username,
      email: username + '@lab.test',
      password: 'Password123',
      nickname,
      phone: '13800138000',
      department: '电子工程'
    });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    return r.data.token;
  }
  return { store, request, adminToken, registerStudent, setClock: iso => { now = Date.parse(iso); } };
}

test('incidents validate inputs, persist across item deletion, and enforce RBAC/privacy', async t => {
  const h = await fixture(t);
  const stuA = await h.registerStudent('2024329300001', '学生甲');
  const stuB = await h.registerStudent('2024329300002', '学生乙');

  const created = await h.request('POST', '/api/items', {
    name: '拓竹 A1 3D打印机',
    code: '3DP-TEST-1',
    category: '固定设备',
    totalStock: 1,
    requireApproval: false
  }, h.adminToken);
  assert.equal(created.status, 201);
  const item = created.data.item;

  // Unauthenticated rejected
  assert.equal((await h.request('GET', '/api/incidents')).status, 401);
  assert.equal((await h.request('POST', '/api/incidents', { itemId: item.id, type: 'hardware', severity: 'critical', description: '喷嘴堵塞' })).status, 401);

  // Invalid inputs rejected
  assert.equal((await h.request('POST', '/api/incidents', { itemId: 'missing', type: 'hardware', severity: 'critical', description: 'x' }, stuA)).status, 404);
  assert.equal((await h.request('POST', '/api/incidents', { itemId: item.id, type: 'unknown', severity: 'critical', description: 'x' }, stuA)).status, 400);
  assert.equal((await h.request('POST', '/api/incidents', { itemId: item.id, type: 'hardware', severity: 'urgent', description: 'x' }, stuA)).status, 400);
  assert.equal((await h.request('POST', '/api/incidents', { itemId: item.id, type: 'hardware', severity: 'critical', description: '   ' }, stuA)).status, 400);

  // Student A reports a critical hardware incident
  const rep = await h.request('POST', '/api/incidents', {
    itemId: item.id,
    type: 'hardware',
    severity: 'critical',
    description: '挤出机异常异响且不出丝'
  }, stuA);
  assert.equal(rep.status, 201);
  const incId = rep.data.incident.id;
  assert.equal(rep.data.incident.status, 'open');
  assert.equal(rep.data.incident.reporterName, '学生甲');

  // Student B sees the active incident as anonymized safety alert without reporter PII
  const listB = await h.request('GET', '/api/incidents', undefined, stuB);
  assert.equal(listB.status, 200);
  assert.equal(listB.data.length, 1);
  assert.equal(listB.data[0].reporterName, '实验室成员');
  assert.equal(listB.data[0].reporterId, '');

  // Student cannot update incident status
  assert.equal((await h.request('PUT', '/api/incidents/' + incId, { status: 'resolved', resolutionNotes: '自行处理' }, stuA)).status, 403);

  // Admin transitions open -> in_progress -> resolved
  const triage = await h.request('PUT', '/api/incidents/' + incId, { status: 'in_progress', resolutionNotes: '已安排清理热端喷嘴' }, h.adminToken);
  assert.equal(triage.status, 200);
  assert.equal(triage.data.incident.status, 'in_progress');
  assert.equal(triage.data.incident.resolvedAt, null);

  const resolved = await h.request('PUT', '/api/incidents/' + incId, { status: 'resolved', resolutionNotes: '已更换 0.4mm 喷嘴并测试打印正常' }, h.adminToken);
  assert.equal(resolved.status, 200);
  assert.equal(resolved.data.incident.status, 'resolved');
  assert.ok(resolved.data.incident.resolvedAt);

  // Once resolved: student A still sees own ticket; student B no longer sees resolved other-user ticket
  const listAAfter = await h.request('GET', '/api/incidents', undefined, stuA);
  assert.equal(listAAfter.data.length, 1);
  const listBAfter = await h.request('GET', '/api/incidents', undefined, stuB);
  assert.equal(listBAfter.data.length, 0);

  // Deleting the item preserves incident history snapshot with empty itemId
  assert.equal((await h.request('DELETE', '/api/items/' + item.id, undefined, h.adminToken)).status, 200);
  const adminList = await h.request('GET', '/api/incidents', undefined, h.adminToken);
  assert.equal(adminList.data.length, 1);
  assert.equal(adminList.data[0].itemId, '');
  assert.equal(adminList.data[0].itemCode, '3DP-TEST-1');
  assert.equal(adminList.data[0].itemName, '拓竹 A1 3D打印机');
});

test('dispatch overview aggregates multi-device Gantt slots, open incidents, and masks student PII', async t => {
  const h = await fixture(t);
  const stuA = await h.registerStudent('2024329300011', '张同学');
  const stuB = await h.registerStudent('2024329300012', '李同学');
  const targetDate = day(1);

  const eq1 = (await h.request('POST', '/api/items', {
    name: '泰克数字示波器',
    code: 'OSC-D01',
    category: '固定设备',
    totalStock: 2,
    maxRentalQty: 1,
    requireApproval: false
  }, h.adminToken)).data.item;

  const mod1 = (await h.request('POST', '/api/items', {
    name: '数字万用表',
    code: 'DMM-D01',
    category: '电子模块',
    totalStock: 3,
    requireApproval: true
  }, h.adminToken)).data.item;

  // Book a timeslot (10:00-12:00) at 09:30, then advance clock to 10:30 so it auto-activates; plus book 14:00-16:00
  h.setClock(targetDate + 'T09:30:00+08:00');
  const slot1 = await h.request('POST', '/api/rentals', {
    itemId: eq1.id, quantity: 1, startDate: targetDate, endDate: targetDate,
    startTime: '10:00', endTime: '12:00', reason: 'PWM波形测量'
  }, stuA);
  assert.equal(slot1.status, 201, JSON.stringify(slot1.data));
  assert.equal(slot1.data.rental.status, 'approved');

  const slot2 = await h.request('POST', '/api/rentals', {
    itemId: eq1.id, quantity: 1, startDate: targetDate, endDate: targetDate,
    startTime: '14:00', endTime: '16:00', reason: '电源纹波测试'
  }, stuB);
  assert.equal(slot2.status, 201, JSON.stringify(slot2.data));

  h.setClock(targetDate + 'T10:30:00+08:00');

  // Create a pending daily rental and a critical incident on eq1
  assert.equal((await h.request('POST', '/api/rentals', {
    itemId: mod1.id, quantity: 1, startDate: targetDate, endDate: day(3), reason: '电路板调试'
  }, stuA)).status, 201);

  assert.equal((await h.request('POST', '/api/incidents', {
    itemId: eq1.id, type: 'calibration', severity: 'critical', description: '通道1探头补偿偏漂'
  }, stuA)).status, 201);

  // Unauthenticated blocked
  assert.equal((await h.request('GET', '/api/dispatch/overview?date=' + targetDate)).status, 401);

  // Invalid date rejected
  assert.equal((await h.request('GET', '/api/dispatch/overview?date=2026-02-31', undefined, stuA)).status, 400);

  // Admin overview sees full KPIs, schedule bookings, and real actor names
  const adminView = await h.request('GET', '/api/dispatch/overview?date=' + targetDate, undefined, h.adminToken);
  assert.equal(adminView.status, 200);
  assert.equal(adminView.data.date, targetDate);
  assert.equal(adminView.data.summary.todaySlots, 2);
  assert.equal(adminView.data.summary.activeSlots, 1);
  assert.equal(adminView.data.summary.pendingRentals, 1);
  assert.equal(adminView.data.summary.openIncidents, 1);
  assert.equal(adminView.data.summary.criticalIncidents, 1);
  assert.equal(adminView.data.equipmentSchedules.length, 1);
  assert.equal(adminView.data.equipmentSchedules[0].hasCriticalIncident, true);
  assert.equal(adminView.data.equipmentSchedules[0].bookings.length, 2);
  assert.equal(JSON.stringify(adminView.data.equipmentSchedules).includes('张同学'), false);
  assert.ok(adminView.data.recentEvents.some(e => e.actor === '张同学'));

  // Student B overview masks Student A's actor name in recentEvents while keeping own name
  const stuBView = await h.request('GET', '/api/dispatch/overview?date=' + targetDate, undefined, stuB);
  assert.equal(stuBView.status, 200);
  assert.equal(stuBView.data.recentEvents.some(e => e.actor === '张同学'), false);
  assert.ok(stuBView.data.recentEvents.some(e => e.actor === '李同学'));
  assert.ok(stuBView.data.recentEvents.some(e => e.actor === '实验室成员'));
});

test('incident update rejects invalid status and unknown ticket IDs cleanly', async t => {
  const h = await fixture(t);
  const stu = await h.registerStudent('2024329300021', '测试同学');
  const item = (await h.request('POST', '/api/items', {
    name: '直流稳压电源', code: 'PSU-ERR-1', category: '固定设备', totalStock: 1
  }, h.adminToken)).data.item;

  const inc = (await h.request('POST', '/api/incidents', {
    itemId: item.id, type: 'consumable', severity: 'low', description: '香蕉头测试线接触不良'
  }, stu)).data.incident;

  assert.equal((await h.request('PUT', '/api/incidents/non-existent-id', { status: 'resolved' }, h.adminToken)).status, 404);
  assert.equal((await h.request('PUT', '/api/incidents/' + inc.id, { status: 'closed_invalid' }, h.adminToken)).status, 400);
  // Reopening a resolved ticket clears resolvedAt
  assert.equal((await h.request('PUT', '/api/incidents/' + inc.id, { status: 'resolved', resolutionNotes: '已更换线材' }, h.adminToken)).status, 200);
  const reopened = await h.request('PUT', '/api/incidents/' + inc.id, { status: 'in_progress', resolutionNotes: '复测发现偶发断触，继续排查' }, h.adminToken);
  assert.equal(reopened.status, 200);
  assert.equal(reopened.data.incident.resolvedAt, null);
});

test('incidents survive SQLite backup and reopen with intact schema version', async t => {
  const h = await fixture(t);
  const stu = await h.registerStudent('2024329300031', '备份验证同学');
  const item = (await h.request('POST', '/api/items', {
    name: '焊接工作台', code: 'SLD-BK-1', category: '固定设备', totalStock: 2
  }, h.adminToken)).data.item;

  const rep = await h.request('POST', '/api/incidents', {
    itemId: item.id, type: 'missing_part', severity: 'medium', description: '缺一把尖嘴镊子'
  }, stu);
  assert.equal(rep.status, 201);

  const backupDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rental-dispatch-bk-'));
  t.after(() => fs.rmSync(backupDir, { recursive: true, force: true }));
  const backupFile = await h.store.backup(backupDir);
  const restored = new Store(backupFile);
  try {
    const rows = restored.all('incidents');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].itemCode, 'SLD-BK-1');
    assert.equal(rows[0].description, '缺一把尖嘴镊子');
    assert.equal(restored.db.prepare('PRAGMA user_version').get().user_version, 2);
  } finally {
    restored.close();
  }
});

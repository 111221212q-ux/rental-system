const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Store } = require('../backend/storage');
const { createApp, bootstrap, today } = require('../backend/server');

async function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rental-teaching-'));
  const store = new Store(path.join(root, 'rental.sqlite'));
  let now = Date.parse(today() + 'T10:00:00+08:00');
  const app = createApp({ store, jwtSecret: 'teaching-test-secret-longer-than-24', rateLimits: false, clock: () => now });
  await bootstrap(store, { INITIAL_ADMIN_PASSWORD: 'teach-admin-pass-2026' });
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
  async function registerUser(username, nickname) {
    const r = await request('POST', '/api/auth/register', {
      username, email: `${username}@lab.test`, password: 'Password123', nickname
    });
    assert.equal(r.status, 201);
    return { token: r.data.token, user: r.data.user };
  }
  const adminLogin = await request('POST', '/api/auth/login', { username: 'sa_882f4ca6', password: 'teach-admin-pass-2026' });
  assert.equal(adminLogin.status, 200);
  return {
    store,
    request,
    registerUser,
    advanceMs: ms => { now += ms; },
    adminToken: adminLogin.data.token,
    adminUser: adminLogin.data.user
  };
}

test('resources support visibility scopes, global single-edit sync, model-matched item bundle, and broken-link feedback', async t => {
  const h = await fixture(t);
  const stuA = await h.registerUser('2024329301001', '学生A');
  const stuB = await h.registerUser('2024329301002', '学生B');

  const osc = (await h.request('POST', '/api/items', {
    name: '泰克 TBS1052B-EDU 数字示波器', code: 'OSC-001', category: '固定设备', totalStock: 2, requireApproval: true
  }, h.adminToken)).data.item;
  const m0 = (await h.request('POST', '/api/items', {
    name: 'MSPM0G3507 最小系统板', code: 'MOV-M0', category: '电子模块', totalStock: 10, requireApproval: false
  }, h.adminToken)).data.item;

  // 1. Create public Bilibili video, model-matched manual, and course-scoped guide
  const rVideo = (await h.request('POST', '/api/teaching/resources', {
    title: 'MSPM0G3507 开发与灰度调试视频',
    type: 'bilibili',
    url: 'https://www.bilibili.com/video/BV1ZA4m1w7nW/',
    purpose: '接线与工程导入演示',
    suggestedSegment: '建议看 02:10–04:30',
    scope: 'public',
    linkedItemIds: [m0.id]
  }, h.adminToken)).data.resource;

  const rManual = (await h.request('POST', '/api/teaching/resources', {
    title: 'TBS1052B-EDU 示波器官方手册',
    type: 'manual',
    url: 'https://www.tek.com/manuals',
    manufacturer: 'Tektronix',
    model: 'TBS1052B-EDU',
    versionDate: '2026-01',
    source: '泰克官网',
    scope: 'public',
    linkedItemIds: [osc.id]
  }, h.adminToken)).data.resource;

  const rCourse = (await h.request('POST', '/api/teaching/resources', {
    title: '电赛班内部参考源码包',
    type: 'sample',
    url: 'https://pan.baidu.com/s/16wMSfxYs3kNHM7kWhatVxg',
    scope: 'course',
    scopeValue: '嵌入式系统实训',
    linkedItemIds: [m0.id]
  }, h.adminToken)).data.resource;

  // Create published template referencing the video & manual
  const tpl = (await h.request('POST', '/api/teaching/templates', {
    title: 'MSPM0 灰度循迹与示波器调试实验',
    course: '嵌入式系统实训',
    audience: '大二本科生',
    durationMinutes: 90,
    status: 'published',
    checklist: [
      { id: 'c1', kind: 'required', itemId: m0.id, name: m0.name, code: m0.code, quantity: 1 },
      { id: 'c2', kind: 'station', itemId: osc.id, name: osc.name, code: osc.code, quantity: 1 }
    ],
    steps: [
      { id: 'step-1', title: '烧录与串口检查', instruction: '先看视频再连接调试器', expectedResult: '指示灯闪烁', resourceIds: [rVideo.id, rCourse.id] },
      { id: 'step-2', title: '示波器探头校准', instruction: '使用10X探头测量方波', expectedResult: '稳定1kHz方波', resourceIds: [rManual.id] }
    ]
  }, h.adminToken)).data.template;

  // Public visitor & unenrolled student B cannot see course-scoped resource
  const pubRes = await h.request('GET', '/api/teaching/resources');
  assert.equal(pubRes.status, 200);
  assert.ok(pubRes.data.some(r => r.id === rVideo.id));
  assert.ok(!pubRes.data.some(r => r.id === rCourse.id));

  // Enroll stuA in a session of course '嵌入式系统实训' -> stuA can now see rCourse, stuB still cannot
  const sess = (await h.request('POST', '/api/teaching/sessions', {
    templateId: tpl.id, course: '嵌入式系统实训', className: '电赛1班'
  }, h.adminToken)).data.session;
  assert.equal((await h.request('POST', '/api/teaching/sessions/join', { joinCode: sess.joinCode, groupName: 'A组' }, stuA.token)).status, 200);

  const resForA = (await h.request('GET', '/api/teaching/resources', undefined, stuA.token)).data;
  const resForB = (await h.request('GET', '/api/teaching/resources', undefined, stuB.token)).data;
  assert.ok(resForA.some(r => r.id === rCourse.id));
  assert.ok(!resForB.some(r => r.id === rCourse.id));

  // Model-matched equipment bundle prioritizes TBS1052B-EDU manual first and lists applicable template
  const bundle = await h.request('GET', `/api/teaching/items/${osc.id}/bundle`, undefined, stuA.token);
  assert.equal(bundle.status, 200);
  assert.equal(bundle.data.resources[0].id, rManual.id);
  assert.ok(bundle.data.templates.some(x => x.id === tpl.id));

  // Single-edit global sync: admin updates manual title -> reflected immediately in template step & item bundle
  assert.equal((await h.request('PUT', `/api/teaching/resources/${rManual.id}`, {
    title: 'TBS1052B-EDU 官方操作手册（2026修订版）'
  }, h.adminToken)).status, 200);

  const bundleAfter = await h.request('GET', `/api/teaching/items/${osc.id}/bundle`, undefined, stuA.token);
  assert.equal(bundleAfter.data.resources[0].title, 'TBS1052B-EDU 官方操作手册（2026修订版）');
  const tplAfter = await h.request('GET', `/api/teaching/templates/${tpl.id}`, undefined, stuA.token);
  assert.equal(tplAfter.data.steps[1].resources[0].title, 'TBS1052B-EDU 官方操作手册（2026修订版）');

  // Student submits broken-link feedback -> admin sees affectedItems & affectedTemplates, then resolves it
  const fbRes = await h.request('POST', `/api/teaching/resources/${rManual.id}/feedback`, {
    issueType: 'broken_link', description: '外链打开超时，请补充镜像地址'
  }, stuA.token);
  assert.equal(fbRes.status, 201);

  const fbList = await h.request('GET', '/api/teaching/feedback', undefined, h.adminToken);
  assert.equal(fbList.status, 200);
  assert.equal(fbList.data.length, 1);
  assert.equal(fbList.data[0].affectedItems[0].id, osc.id);
  assert.equal(fbList.data[0].affectedTemplates[0].id, tpl.id);

  assert.equal((await h.request('PUT', `/api/teaching/feedback/${fbRes.data.feedback.id}`, {
    status: 'resolved', resolutionNotes: '已更新为校园网可访问链接'
  }, h.adminToken)).status, 200);
});

test('template version freezes for active sessions while checklist links directly to real rentals & bookings', async t => {
  const h = await fixture(t);
  const stu = await h.registerUser('2024329301010', '张同学');

  const osc = (await h.request('POST', '/api/items', {
    name: '泰克 TBS1052B-EDU 示波器', code: 'OSC-002', category: '固定设备', totalStock: 1, requireApproval: true
  }, h.adminToken)).data.item;
  const altOsc = (await h.request('POST', '/api/items', {
    name: '普源 DS1102Z-E 示波器（替代机）', code: 'OSC-ALT', category: '固定设备', totalStock: 2, requireApproval: false
  }, h.adminToken)).data.item;
  const mod = (await h.request('POST', '/api/items', {
    name: '12路灰度循迹模块', code: 'MOV-GRAY12', category: '电子模块', totalStock: 5, requireApproval: true
  }, h.adminToken)).data.item;

  // Draft template blocked for students
  const draft = (await h.request('POST', '/api/teaching/templates', {
    title: '版本与借用联动测试实验',
    course: '软件技术基础',
    status: 'draft',
    checklist: [
      { id: 'chk-mod', kind: 'required', itemId: mod.id, name: mod.name, code: mod.code, quantity: 1 },
      { id: 'chk-osc', kind: 'station', itemId: osc.id, name: osc.name, code: osc.code, quantity: 1, altItemIds: [altOsc.id] }
    ],
    steps: [{ id: 's1', title: '步骤1（v1原版）', instruction: '按v1说明操作', expectedResult: '正常' }]
  }, h.adminToken)).data.template;
  assert.equal((await h.request('GET', `/api/teaching/templates/${draft.id}`, undefined, stu.token)).status, 403);

  // Publish template v1 & create active training session
  assert.equal((await h.request('PUT', `/api/teaching/templates/${draft.id}/status`, { status: 'published' }, h.adminToken)).status, 200);
  const sess = (await h.request('POST', '/api/teaching/sessions', { templateId: draft.id }, h.adminToken)).data.session;
  assert.equal(sess.templateVersion, 1);

  // Teacher edits template -> bumps to v2, while active session retains frozen v1 snapshot!
  const updatedTpl = (await h.request('PUT', `/api/teaching/templates/${draft.id}`, {
    steps: [{ id: 's1', title: '步骤1（v2新版）', instruction: '按v2新版操作', expectedResult: '新版结果' }]
  }, h.adminToken)).data.template;
  assert.equal(updatedTpl.version, 2);

  assert.equal((await h.request('POST', '/api/teaching/sessions/join', { joinCode: sess.joinCode, groupName: 'A组' }, stu.token)).status, 200);
  const ws1 = (await h.request('GET', `/api/teaching/sessions/${sess.id}/workspace`, undefined, stu.token)).data;
  assert.equal(ws1.template.steps[0].title, '步骤1（v1原版）');
  assert.equal(ws1.template.checklist[0].orderState, 'unapplied');

  // Teacher posts live correction notice to the active session
  assert.equal((await h.request('POST', `/api/teaching/sessions/${sess.id}/notices`, {
    title: '步骤1参数更正提醒', content: '本场将上拉电阻调整为 4.7kΩ', stepId: 's1'
  }, h.adminToken)).status, 201);

  // Student applies for portable item & fixed equipment FROM experiment checklist (carrying experimentContext)
  const d0 = today();
  const d2 = new Date(Date.parse(d0) + 2 * 86400000).toISOString().slice(0, 10);
  const rentMod = await h.request('POST', '/api/rentals', {
    itemId: mod.id, quantity: 1, startDate: d0, endDate: d2, reason: '实训必需模块',
    experimentContext: { templateId: draft.id, sessionId: sess.id, checklistItemId: 'chk-mod' }
  }, stu.token);
  assert.equal(rentMod.status, 201);

  const rentOsc = await h.request('POST', '/api/rentals', {
    itemId: osc.id, quantity: 1, startDate: d0, endDate: d0, startTime: '14:00', endTime: '16:00', reason: '实训示波器工位',
    experimentContext: { templateId: draft.id, sessionId: sess.id, checklistItemId: 'chk-osc' }
  }, stu.token);
  assert.equal(rentOsc.status, 201);

  // Immediately check experiment page -> both show 'pending' ('待审核'), matching /api/rentals/my
  const wsPending = (await h.request('GET', `/api/teaching/sessions/${sess.id}/workspace`, undefined, stu.token)).data;
  assert.equal(wsPending.notices.length, 1);
  assert.equal(wsPending.template.checklist[0].orderState, 'pending');
  assert.equal(wsPending.template.checklist[1].orderState, 'pending');
  assert.equal(wsPending.template.checklist[0].latestRental.id, rentMod.data.rental.id);

  // Admin approves both rentals -> experiment page AND /api/rentals/my BOTH reflect 'approved' / '已确认'
  assert.equal((await h.request('PUT', `/api/rentals/${rentMod.data.rental.id}/approve`, { status: 'approved' }, h.adminToken)).status, 200);
  assert.equal((await h.request('PUT', `/api/rentals/${rentOsc.data.rental.id}/approve`, { status: 'approved' }, h.adminToken)).status, 200);

  const myRentals = (await h.request('GET', '/api/rentals/my', undefined, stu.token)).data;
  const wsConfirmed = (await h.request('GET', `/api/teaching/sessions/${sess.id}/workspace`, undefined, stu.token)).data;
  assert.equal(myRentals.find(r => r.id === rentOsc.data.rental.id).status, 'approved');
  assert.equal(wsConfirmed.template.checklist[0].orderState, 'confirmed');
  assert.equal(wsConfirmed.template.checklist[1].orderState, 'confirmed');
  assert.equal(wsConfirmed.template.checklist[1].latestRental.status, 'approved');

  // If fixed equipment gets a critical incident, checklist automatically flips to 'attention' ('需处理') & suggests teacher-approved altItem!
  assert.equal((await h.request('POST', '/api/incidents', {
    itemId: osc.id, type: 'hardware', severity: 'critical', description: '通道1输入异常'
  }, h.adminToken)).status, 201);
  const wsIncident = (await h.request('GET', `/api/teaching/sessions/${sess.id}/workspace`, undefined, stu.token)).data;
  assert.equal(wsIncident.template.checklist[1].orderState, 'attention');
  assert.equal(wsIncident.template.checklist[1].hasCriticalIncident, true);
  assert.equal(wsIncident.template.checklist[1].altItems[0].id, altOsc.id);
});

test('full acceptance scenario: 3 groups, session-scoped TA RBAC, atomic claim, batch reply, confirm/reopen, escalate-to-incident, FAQ reuse, analytics & audit', async t => {
  const h = await fixture(t);
  const stuA = await h.registerUser('2024329302001', 'A组-陈同学');
  const stuB = await h.registerUser('2024329302002', 'B组-林同学');
  const stuC = await h.registerUser('2024329302003', 'C组-周同学');
  const ta1 = await h.registerUser('2024329302011', '助教甲');
  const ta2 = await h.registerUser('2024329302012', '助教乙');
  const outsider = await h.registerUser('2024329302099', '旁听生');

  const osc = (await h.request('POST', '/api/items', {
    name: '泰克 TBS1052B-EDU 示波器', code: 'OSC-003', category: '固定设备', totalStock: 2, requireApproval: false
  }, h.adminToken)).data.item;

  const tpl = (await h.request('POST', '/api/teaching/templates', {
    title: '智能小车循迹与示波器综合验收实验',
    course: '软件技术基础',
    status: 'published',
    checklist: [{ id: 'c1', kind: 'station', itemId: osc.id, name: osc.name, code: osc.code, quantity: 1 }],
    steps: [
      { id: 'step-1', title: '12路灰度接线与电平测试', instruction: '连接12路灰度并读取D5/D6电平', expectedResult: '黑白线电平变化清晰' },
      { id: 'step-2', title: '示波器抓取PWM波形', instruction: '连接示波器测量电机PWM', expectedResult: '10kHz稳定方波' }
    ]
  }, h.adminToken)).data.template;

  // Create session assigned strictly to ta1 & ta2 (regular 'user' accounts acting as session TAs!)
  const sess = (await h.request('POST', '/api/teaching/sessions', {
    templateId: tpl.id,
    taIds: [ta1.user.id, ta2.user.id],
    groups: [
      { name: 'A组', tableNo: '15-234-01号桌' },
      { name: 'B组', tableNo: '15-234-02号桌' },
      { name: 'C组', tableNo: '15-234-03号桌' }
    ]
  }, h.adminToken)).data.session;

  // Students A, B, C join their groups
  assert.equal((await h.request('POST', '/api/teaching/sessions/join', { joinCode: sess.joinCode, groupName: 'A组', tableNo: '15-234-01号桌' }, stuA.token)).status, 200);
  assert.equal((await h.request('POST', '/api/teaching/sessions/join', { joinCode: sess.joinCode, groupName: 'B组', tableNo: '15-234-02号桌' }, stuB.token)).status, 200);
  assert.equal((await h.request('POST', '/api/teaching/sessions/join', { joinCode: sess.joinCode, groupName: 'C组', tableNo: '15-234-03号桌' }, stuC.token)).status, 200);

  // RBAC: outsider cannot view TA queue or analytics
  assert.equal((await h.request('GET', `/api/teaching/sessions/${sess.id}/help-requests`, undefined, outsider.token)).status, 403);
  assert.equal((await h.request('GET', `/api/teaching/sessions/${sess.id}/analytics`, undefined, outsider.token)).status, 403);

  // Acceptance #3a: Group A submits help twice with same clientRequestKey -> idempotent single record!
  const helpA1 = await h.request('POST', `/api/teaching/sessions/${sess.id}/help-requests`, {
    stepId: 'step-1', category: 'wiring', description: '12路灰度 D5/D6 通道电平只有 1.1V 无法识别高电平',
    clientRequestKey: 'idem-key-A-001'
  }, stuA.token);
  assert.equal(helpA1.status, 201);
  const helpA2 = await h.request('POST', `/api/teaching/sessions/${sess.id}/help-requests`, {
    stepId: 'step-1', category: 'wiring', description: '12路灰度 D5/D6 通道电平只有 1.1V 无法识别高电平',
    clientRequestKey: 'idem-key-A-001'
  }, stuA.token);
  assert.equal(helpA2.status, 200);
  assert.equal(helpA2.data.duplicate, true);
  assert.equal(helpA2.data.helpRequest.id, helpA1.data.helpRequest.id);

  // Group B submits related help (same session, step-1, wiring)
  const helpB = await h.request('POST', `/api/teaching/sessions/${sess.id}/help-requests`, {
    stepId: 'step-1', category: 'wiring', description: '我们也遇到 D5/D6 脚一直读不到高电平'
  }, stuB.token);
  assert.equal(helpB.status, 201);

  // Atomic concurrent TA claim: ta1 & ta2 click claim simultaneously -> strictly one 200 and one 409!
  const [c1, c2] = await Promise.all([
    h.request('PUT', `/api/teaching/help-requests/${helpA1.data.helpRequest.id}/claim`, {}, ta1.token),
    h.request('PUT', `/api/teaching/help-requests/${helpA1.data.helpRequest.id}/claim`, {}, ta2.token)
  ]);
  const claimStatuses = [c1.status, c2.status].sort();
  assert.deepEqual(claimStatuses, [200, 409]);

  // TA queue surfaces A & B as '可能相关' (relatedIds includes each other)
  const queue = (await h.request('GET', `/api/teaching/sessions/${sess.id}/help-requests`, undefined, ta1.token)).data;
  const qA = queue.find(x => x.id === helpA1.data.helpRequest.id);
  assert.ok(qA.relatedIds.includes(helpB.data.helpRequest.id));

  // TA batch replies once to both A and B
  const batchRes = await h.request('POST', '/api/teaching/help-requests/batch-reply', {
    helpRequestIds: [helpA1.data.helpRequest.id, helpB.data.helpRequest.id],
    text: '硬件已知特性：请把 D5/D6 对应单片机引脚配置为上拉输入，或改用串口读取 12 路数据。'
  }, ta1.token);
  assert.equal(batchRes.status, 200);
  assert.equal(batchRes.data.helpRequests.length, 2);

  // Advance clock by 5 minutes; Group A confirms resolved, Group B clicks '仍需帮助'
  const origBTime = helpB.data.helpRequest.firstRequestedAt;
  h.advanceMs(5 * 60000);

  const confA = await h.request('PUT', `/api/teaching/help-requests/${helpA1.data.helpRequest.id}/confirm`, {
    resolved: true, note: '改成上拉输入后立刻正常了！'
  }, stuA.token);
  assert.equal(confA.status, 200);
  assert.equal(confA.data.helpRequest.status, 'resolved');

  const reopenB = await h.request('PUT', `/api/teaching/help-requests/${helpB.data.helpRequest.id}/confirm`, {
    resolved: false, note: '改完上拉后依然读数为 0，请助教现场看看接线'
  }, stuB.token);
  assert.equal(reopenB.status, 200);
  assert.equal(reopenB.data.helpRequest.status, 'pending');
  assert.equal(reopenB.data.helpRequest.firstRequestedAt, origBTime);
  assert.ok(reopenB.data.helpRequest.waitMinutes >= 5);
  assert.equal(reopenB.data.helpRequest.replies.length, 2); // original TA batch reply preserved + student note!

  // Acceptance #4: Group C reports equipment anomaly -> TA escalates twice -> idempotent single incident linked to help
  const helpC = await h.request('POST', `/api/teaching/sessions/${sess.id}/help-requests`, {
    stepId: 'step-2', category: 'equipment', deviceCode: 'OSC-003',
    description: '示波器 CH1 探头接触不良且波形飘移'
  }, stuC.token);
  assert.equal(helpC.status, 201);

  const esc1 = await h.request('POST', `/api/teaching/help-requests/${helpC.data.helpRequest.id}/escalate`, {
    deviceCode: 'OSC-003', type: 'hardware', severity: 'medium'
  }, ta1.token);
  assert.equal(esc1.status, 201);
  assert.equal(esc1.data.idempotent, false);

  const esc2 = await h.request('POST', `/api/teaching/help-requests/${helpC.data.helpRequest.id}/escalate`, {
    deviceCode: 'OSC-003', type: 'hardware', severity: 'medium'
  }, ta1.token);
  assert.equal(esc2.status, 200);
  assert.equal(esc2.data.idempotent, true);
  assert.equal(esc2.data.incident.id, esc1.data.incident.id);

  // Original help request visible to Group C shows live incident status!
  const wsC = (await h.request('GET', `/api/teaching/sessions/${sess.id}/workspace`, undefined, stuC.token)).data;
  const cHelp = wsC.helpRequests.find(x => x.id === helpC.data.helpRequest.id);
  assert.equal(cHelp.incident.id, esc1.data.incident.id);
  assert.equal(cHelp.incident.status, 'open');

  // Acceptance #5: TA creates FAQ draft -> forced to 'draft' -> teacher publishes -> next session sees it on step-1!
  const faqDraft = await h.request('POST', '/api/teaching/faqs', {
    title: '12路灰度 D5/D6 通道 1.1V 高电平识别异常',
    symptom: 'D5/D6 在白线区域输出仅约 1.1V',
    conditionText: '使用 12路灰度模块并行 GPIO 读取时',
    solution: '将对应 MCU 引脚设为上拉输入（Pull-Up），或改用串口读取协议',
    verification: '黑白线切换时高低电平稳定翻转',
    templateId: tpl.id,
    stepId: 'step-1',
    itemId: osc.id,
    sourceHelpId: helpA1.data.helpRequest.id,
    status: 'published' // TA attempting direct publish must be downgraded to 'draft'
  }, ta1.token);
  assert.equal(faqDraft.status, 201);
  assert.equal(faqDraft.data.faq.status, 'draft');

  // TA cannot publish via PUT either
  assert.equal((await h.request('PUT', `/api/teaching/faqs/${faqDraft.data.faq.id}`, { status: 'published' }, ta1.token)).status, 403);
  // Admin publishes FAQ
  assert.equal((await h.request('PUT', `/api/teaching/faqs/${faqDraft.data.faq.id}`, { status: 'published' }, h.adminToken)).status, 200);

  // Next cohort creates a new session and joins -> step-1 immediately displays the published FAQ!
  const nextSess = (await h.request('POST', '/api/teaching/sessions', { templateId: tpl.id, className: '下周实训班' }, h.adminToken)).data.session;
  assert.equal((await h.request('POST', '/api/teaching/sessions/join', { joinCode: nextSess.joinCode, groupName: 'A组' }, outsider.token)).status, 200);
  const nextWs = (await h.request('GET', `/api/teaching/sessions/${nextSess.id}/workspace`, undefined, outsider.token)).data;
  assert.ok(nextWs.template.steps[0].faqs.some(f => f.id === faqDraft.data.faq.id));

  // Student submits result & TA reviews; Session ends yet unresolved help B can still be replied to!
  assert.equal((await h.request('PUT', `/api/teaching/sessions/${sess.id}/progress`, {
    completedStepIds: ['step-1', 'step-2'], submissionText: 'A组已完成全部测试，波形稳定 10kHz'
  }, stuA.token)).status, 200);
  const wsA = (await h.request('GET', `/api/teaching/sessions/${sess.id}/workspace`, undefined, stuA.token)).data;
  assert.equal(wsA.enrollment.submissionStatus, 'submitted');

  assert.equal((await h.request('PUT', `/api/teaching/sessions/${sess.id}/enrollments/${wsA.enrollment.id}/review`, {
    submissionStatus: 'confirmed', submissionFeedback: '数据完整，准予通过'
  }, ta1.token)).status, 200);

  // End session -> unresolved help B can STILL be answered post-class!
  assert.equal((await h.request('PUT', `/api/teaching/sessions/${sess.id}`, { status: 'ended' }, ta1.token)).status, 200);
  assert.equal((await h.request('POST', `/api/teaching/help-requests/${helpB.data.helpRequest.id}/reply`, {
    text: '课后跟进：已核查是排线松动，重新插紧即可'
  }, ta1.token)).status, 200);

  // Post-class analytics & audit logs verify every key action
  const analytics = (await h.request('GET', `/api/teaching/sessions/${sess.id}/analytics`, undefined, ta1.token)).data;
  assert.equal(analytics.totalHelps, 3);
  assert.equal(analytics.resolvedHelps, 1);
  assert.equal(analytics.escalatedHelps, 1);
  assert.equal(analytics.submittedCount, 1);
  assert.equal(analytics.confirmedCount, 1);
  assert.equal(analytics.byStep[0].stepId, 'step-1');
  assert.equal(analytics.byStep[0].total, 2);

  const logs = (await h.request('GET', '/api/audit-logs', undefined, h.adminToken)).data;
  const actions = new Set(logs.map(l => l.action));
  for (const requiredAction of ['help_claim', 'help_batch_reply', 'help_confirm_resolved', 'help_reopen', 'help_escalate_incident', 'faq_publish']) {
    assert.ok(actions.has(requiredAction), `missing audit action: ${requiredAction}`);
  }
});

test('security hardening blocks resource feedback IDOR, cross-course TA leak, group spoofing, ended-session joins and invalid URLs', async t => {
  const h = await fixture(t);
  const stuA = await h.registerUser('2024329303001', 'A组学生');
  const stuB = await h.registerUser('2024329303002', 'B组学生');
  const ta1 = await h.registerUser('2024329303010', '课程1助教');

  // 1. javascript: URL rejected
  assert.equal((await h.request('POST', '/api/teaching/resources', {
    title: '恶意链接', type: 'webpage', url: 'javascript:alert(1)'
  }, h.adminToken)).status, 400);

  const tpl = (await h.request('POST', '/api/teaching/templates', {
    title: '安全边界测试实验', course: '课程A', status: 'published',
    steps: [{ id: 's1', title: '步骤1', instruction: '测试' }]
  }, h.adminToken)).data.template;
  const sessA = (await h.request('POST', '/api/teaching/sessions', { templateId: tpl.id, course: '课程A', taIds: [ta1.user.id] }, h.adminToken)).data.session;
  const sessEnded = (await h.request('POST', '/api/teaching/sessions', { templateId: tpl.id, course: '课程A', status: 'ended' }, h.adminToken)).data.session;

  // 2. Unenrolled student blocked from joining ended session
  assert.equal((await h.request('POST', '/api/teaching/sessions/join', { sessionId: sessEnded.id, groupName: 'A组' }, stuB.token)).status, 400);

  // 3. Private session-scoped resource cannot receive feedback from unenrolled user
  const privRes = (await h.request('POST', '/api/teaching/resources', {
    title: '仅本场可见资料', type: 'pdf', url: 'https://example.com/a.pdf', scope: 'session', scopeValue: sessA.id
  }, h.adminToken)).data.resource;
  assert.equal((await h.request('POST', `/api/teaching/resources/${privRes.id}/feedback`, {
    issueType: 'broken_link', description: '越权探测'
  }, stuB.token)).status, 403);

  // 4. TA assigned to Course A cannot view course-scoped resources of Course B
  const courseBRes = (await h.request('POST', '/api/teaching/resources', {
    title: '课程B内部资料', type: 'guide', scope: 'course', scopeValue: '课程B'
  }, h.adminToken)).data.resource;
  const taResources = (await h.request('GET', '/api/teaching/resources', undefined, ta1.token)).data;
  assert.ok(!taResources.some(r => r.id === courseBRes.id));

  // 5. Enrolled student cannot spoof another group in help-requests or switch groupName via progress
  assert.equal((await h.request('POST', '/api/teaching/sessions/join', { joinCode: sessA.joinCode, groupName: 'A组', tableNo: '01' }, stuA.token)).status, 200);
  const helpSpoof = await h.request('POST', `/api/teaching/sessions/${sessA.id}/help-requests`, {
    stepId: 's1', category: 'wiring', groupName: 'B组', tableNo: '99', description: '尝试冒充B组'
  }, stuA.token);
  assert.equal(helpSpoof.status, 201);
  assert.equal(helpSpoof.data.helpRequest.groupName, 'A组');
  assert.equal(helpSpoof.data.helpRequest.tableNo, '01');

  assert.equal((await h.request('PUT', `/api/teaching/sessions/${sessA.id}/progress`, { groupName: 'B组' }, stuA.token)).status, 403);
});


// Modular Frontend Controller for 「实验教学区」 (Teaching Hub, Manuals, My Training, TA Desk & Admin)
(function (root) {
  'use strict';

  const RES_TYPE_LABEL = {
    bilibili: 'B站教程', manual: '产品手册', guide: '实验室规范/入门',
    webpage: '厂家网页', pdf: 'PDF文档', image: '电路/参考图', sample: '示例工程'
  };
  const KIND_LABEL = {
    required: '必需器材', optional: '可选器材', consumable: '耗材', station: '固定工位'
  };
  const HELP_CAT_LABEL = {
    wiring: '接线/引脚', software: '代码/烧录', equipment: '设备故障',
    measurement: '测量异常', material: '资料/参数疑问', other: '其他问题'
  };
  const HELP_ST_LABEL = { pending: '待处理', claimed: '处理中', answered: '待学生确认', resolved: '已解决' };
  const HELP_ST_CLS = { pending: 'pill-red', claimed: 'pill-amber', answered: 'pill-blue', resolved: 'pill-green' };
  const ORDER_ST_CLS = { unapplied: 'pill-gray', pending: 'pill-amber', confirmed: 'pill-green', attention: 'pill-red' };
  const SUB_ST_LABEL = { none: '未提交', submitted: '已提交', needs_revision: '需补充', confirmed: '已确认' };
  const FB_TYPE_LABEL = { broken_link: '链接打不开', model_mismatch: '型号不匹配', outdated: '内容过期', other: '其他反馈' };

  const state = {
    templates: [],
    resources: [],
    sessions: [],
    currentTemplate: null,
    currentSessionId: null,
    currentWorkspace: null,
    activeStepId: null,
    taSessionId: null,
    taSubTab: 'queue',
    taHelps: [],
    taAnalytics: null,
    selectedBatchIds: new Set(),
    activeRentalContext: null,
    returnAfterRental: null,
    adminSubTab: 'templates',
    adminFaqs: [],
    adminFeedback: [],
    myOverview: null
  };

  const $ = id => document.getElementById(id);
  const esc = s => typeof root.esc === 'function' ? root.esc(s) : String(s || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const escJs = s => String(s ?? '').replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\r?\n/g, ' ');
  const escUrl = s => typeof root.escUrl === 'function' ? root.escUrl(s) : String(s || '');
  const api = (...args) => root.api(...args);
  const toast = (m, t) => root.toast ? root.toast(m, t) : alert(m);
  const bjTime = iso => iso ? new Date(iso).toLocaleString('sv-SE', { timeZone: 'Asia/Shanghai' }).slice(0, 16) : '';
  const isAdmin = () => root.currentUser && ['admin', 'superadmin'].includes(root.currentUser.role);

  // ── 1. Dashboard Student Quick Entry & My Current Training Card ────────
  async function loadDashboardTeachingWidget() {
    const host = $('dash-teaching-strip');
    if (!host || !root.currentUser) return;
    try {
      const ov = await api('GET', '/teaching/my-overview');
      state.myOverview = ov;
      const tasks = ov.activeTasks || [];
      const first = tasks[0];
      const badge = $('teaching-my-nav-badge');
      if (badge) {
        if (ov.totalAwaitingConfirm > 0) { badge.textContent = ov.totalAwaitingConfirm; badge.classList.remove('hidden'); }
        else badge.classList.add('hidden');
      }
      const taskHtml = first ? `
        <div class="teach-task-card">
          <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;flex-wrap:wrap">
            <div>
              <div style="font-size:12px;color:#4f46e5;font-weight:700">当前实训任务 · ${esc(first.enrollment.groupName)}（${esc(first.enrollment.tableNo)}）</div>
              <div style="font-size:15.5px;font-weight:700;color:#0f172a;margin-top:2px">${esc(first.session.title)}</div>
              <div style="font-size:12.5px;color:#475569;margin-top:4px">
                进度：<strong>${first.completedSteps}/${first.totalSteps}</strong> 步
                ${first.nextStep ? ` · 下一步：<strong>第 ${first.nextStep.order} 步 ${esc(first.nextStep.title)}</strong>` : ''}
              </div>
            </div>
            <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
              ${first.awaitingConfirmCount > 0 ? `<span class="pill-mini pill-red">🔔 ${first.awaitingConfirmCount} 条助教答复待确认</span>` : ''}
              <button class="btn btn-primary btn-sm" onclick="TeachingUI.openSessionWorkspace('${escJs(first.session.id)}','${escJs(first.nextStep ? first.nextStep.id : '')}')">继续实训 →</button>
            </div>
          </div>
        </div>` : `
        <div style="font-size:13px;color:#64748b;padding:4px 0">暂未加入进行中的实训场次，可点击左侧进入「找实验」或凭加入码进入「我的实训」。</div>`;

      host.innerHTML = `
        <div class="card" style="margin-bottom:20px;border-left:4px solid #4f46e5">
          <div class="card-header" style="margin-bottom:12px">
            <div>
              <div class="card-title">实验教学区快捷入口</div>
              <div class="card-desc">按实验找教程、按型号查手册、按清单借器材、分步实训与举手求助一站贯通</div>
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap">
              <button class="btn btn-primary btn-sm" onclick="switchPage('teaching-experiments')">📚 找实验</button>
              <button class="btn btn-outline btn-sm" onclick="switchPage('teaching-manuals')">📖 查器材手册</button>
              <button class="btn btn-outline btn-sm" onclick="switchPage('teaching-my')">🧪 我的实训</button>
              ${(ov.taSessions && ov.taSessions.length) ? `<button class="btn btn-outline btn-sm" style="border-color:#0284c7;color:#0369a1" onclick="switchPage('dispatch');TeachingUI.switchDispatchTab('training')">🎓 本场实训助教台</button>` : ''}
            </div>
          </div>
          ${taskHtml}
        </div>`;
    } catch (_) {}
  }

  // ── 2. Resource Card Renderer (shared across Steps, Manuals, Item Detail)
  function renderResourceCard(r, opts = {}) {
    const typeLbl = RES_TYPE_LABEL[r.type] || r.type;
    const isBili = r.type === 'bilibili';
    const isManual = r.type === 'manual';
    const metaBits = [
      r.manufacturer && `厂家：${r.manufacturer}`,
      r.model && `型号：${r.model}`,
      r.versionDate && `版本/更新：${r.versionDate}`,
      r.source && `来源：${r.source}`,
      r.applicableRange && `适用：${r.applicableRange}`
    ].filter(Boolean).join(' · ');
    return `<div class="teach-res-card">
      <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;flex-wrap:wrap">
        <div style="min-width:0;flex:1">
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:4px">
            <span class="pill-mini ${isBili ? 'pill-red' : isManual ? 'pill-blue' : 'pill-green'}">${esc(typeLbl)}</span>
            ${r.scope !== 'public' ? `<span class="pill-mini pill-amber">${r.scope === 'course' ? '课程可见' : '场次限定'}</span>` : ''}
            ${r.brokenCount > 0 ? `<span class="pill-mini pill-red">⚠ 已收到 ${r.brokenCount} 次链接异常反馈</span>` : ''}
            <strong style="font-size:14px;color:#0f172a">${esc(r.title)}</strong>
          </div>
          ${isBili && (r.purpose || r.suggestedSegment) ? `<div style="font-size:12.5px;color:#b91c1c;background:#fef2f2;padding:4px 8px;border-radius:6px;display:inline-block;margin-bottom:5px">▶ ${esc(r.purpose || '视频演示')}${r.suggestedSegment ? '，' + esc(r.suggestedSegment) : ''}</div>` : ''}
          ${metaBits ? `<div style="font-size:12px;color:#475569;margin-bottom:4px">${esc(metaBits)}</div>` : ''}
          ${r.summary ? `<div style="font-size:12.5px;color:#64748b;line-height:1.55">${esc(r.summary)}</div>` : ''}
        </div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;flex-shrink:0">
          ${r.url ? `<a class="btn btn-primary btn-sm" href="${escUrl(r.url)}" target="_blank" rel="noopener noreferrer">${isBili ? '新标签看视频 ↗' : '打开资料 ↗'}</a>` : ''}
          ${!opts.hideFeedback && root.currentUser ? `<button class="btn btn-outline btn-sm" style="font-size:12px" onclick="TeachingUI.openFeedbackModal('${escJs(r.id)}','${escJs(r.title)}')">链接/型号反馈</button>` : ''}
        </div>
      </div>
    </div>`;
  }

  function renderFaqCard(f) {
    return `<div class="teach-faq-card">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:4px">
        <strong style="color:#065f46;font-size:13.5px">💡 常见问题：${esc(f.title)}</strong>
        ${f.itemModel ? `<span class="pill-mini pill-green">型号：${esc(f.itemModel)}</span>` : ''}
      </div>
      <div style="font-size:12.5px;color:#1e293b;line-height:1.6">
        <div><strong>现象：</strong>${esc(f.symptom)}</div>
        ${f.conditionText ? `<div><strong>适用条件：</strong>${esc(f.conditionText)}</div>` : ''}
        <div><strong>解决办法：</strong>${esc(f.solution)}</div>
        ${f.verification ? `<div><strong>验证方法：</strong>${esc(f.verification)}</div>` : ''}
      </div>
    </div>`;
  }

  // ── 3. Equipment Detail Bundle (Item Page 「使用资料」「适用实验」「常见问题」)
  async function loadItemTeachingBundle(itemId) {
    const host = $('detail-teaching-bundle');
    if (!host) return;
    host.innerHTML = '<div style="font-size:13px;color:var(--text-muted)">正在加载型号匹配手册与适用实验...</div>';
    try {
      const b = await api('GET', '/teaching/items/' + encodeURIComponent(itemId) + '/bundle');
      const resHtml = b.resources.length
        ? b.resources.map(r => renderResourceCard(r)).join('')
        : '<div style="font-size:13px;color:var(--text-muted);padding:8px 0">暂无绑定的专项手册，可在「学用器材」中搜索更多实验室资料。</div>';
      const tplHtml = b.templates.length
        ? `<div style="display:flex;gap:10px;flex-wrap:wrap">${b.templates.map(t => `
            <div class="teach-mini-exp" onclick="TeachingUI.openTemplateDetail('${escJs(t.id)}')">
              <strong>${esc(t.title)}</strong>
              <div style="font-size:12px;color:#64748b;margin-top:2px">${esc(t.course || '实验课程')} · 预计 ${t.durationMinutes} 分钟</div>
            </div>`).join('')}</div>`
        : '<div style="font-size:13px;color:var(--text-muted)">暂无关联实验模板。</div>';
      const faqHtml = b.faqs.length ? b.faqs.map(renderFaqCard).join('') : '';

      host.innerHTML = `
        <div class="card detail-section" id="detail-manuals-section">
          <div class="card-header" style="margin-bottom:12px">
            <div><div class="card-title">📖 使用资料与产品手册（按型号优先匹配）</div><div class="card-desc">优先展示当前设备型号手册、快速入门、B站演示与实验室要求</div></div>
            <button class="btn btn-outline btn-sm" onclick="switchPage('teaching-manuals')">查看全部器材手册</button>
          </div>
          ${resHtml}
          ${faqHtml ? `<div style="margin-top:12px">${faqHtml}</div>` : ''}
        </div>
        <div class="card detail-section">
          <div class="card-header" style="margin-bottom:12px">
            <div><div class="card-title">🧪 适用实验项目</div><div class="card-desc">点击直达实验步骤、器材清单与实训教程</div></div>
            <button class="btn btn-outline btn-sm" onclick="switchPage('teaching-experiments')">找更多实验</button>
          </div>
          ${tplHtml}
        </div>`;
    } catch (e) {
      host.innerHTML = `<div style="font-size:13px;color:var(--text-muted)">资料加载失败：${esc(e.message)}</div>`;
    }
  }

  // ── 4. Page: 「找实验」 & Experiment Detail Workspace ───────────────────
  async function loadExperimentsPage() {
    const q = ($('exp-search')?.value || '').trim();
    const course = ($('exp-course-filter')?.value || '').trim();
    const listEl = $('exp-list-view');
    const detailEl = $('exp-detail-view');
    if (detailEl) detailEl.classList.add('hidden');
    if (listEl) listEl.classList.remove('hidden');
    try {
      const qs = new URLSearchParams({ ...(q ? { q } : {}), ...(course ? { course } : {}) }).toString();
      state.templates = await api('GET', '/teaching/templates' + (qs ? '?' + qs : ''));
      const courses = [...new Set(state.templates.map(t => t.course).filter(Boolean))];
      const sel = $('exp-course-filter');
      if (sel && sel.options.length <= 1 && courses.length) {
        sel.innerHTML = '<option value="">全部课程</option>' + courses.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join('');
      }
      const grid = $('exp-templates-grid');
      if (!grid) return;
      if (!state.templates.length) {
        grid.innerHTML = '<div class="empty-state" style="grid-column:1/-1"><p>暂无匹配的实验模板</p></div>';
        return;
      }
      grid.innerHTML = state.templates.map(t => `
        <div class="card card-hover" style="cursor:pointer" onclick="TeachingUI.openTemplateDetail('${escJs(t.id)}')">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:8px">
            <span class="pill-mini pill-blue">${esc(t.course || '综合实训')}</span>
            <span style="font-size:12px;color:#64748b">v${t.version || 1} · 约 ${t.durationMinutes} 分钟</span>
          </div>
          <div style="font-size:16px;font-weight:700;color:#0f172a;margin-bottom:6px">${esc(t.title)}</div>
          <div style="font-size:13px;color:#475569;margin-bottom:10px;line-height:1.55">适用：${esc(t.audience || '电类/自动化本科生')}</div>
          <div style="display:flex;gap:12px;font-size:12.5px;color:#64748b;margin-bottom:12px">
            <span>🧰 器材清单 ${t.checklistCount || 0} 项</span>
            <span>🪜 实验步骤 ${t.stepCount || 0} 步</span>
          </div>
          <button class="btn btn-primary btn-sm" style="width:100%;justify-content:center">进入实验教程与器材清单 →</button>
        </div>`).join('');
    } catch (e) { toast('加载实验失败：' + e.message, 'error'); }
  }

  function renderChecklistSection(checklist, ctx) {
    if (!checklist || !checklist.length) return '<div style="font-size:13px;color:var(--text-muted)">本实验无额外器材清单。</div>';
    return `<div class="teach-checklist">${checklist.map(c => {
      const stCls = ORDER_ST_CLS[c.orderState] || 'pill-gray';
      const item = c.item;
      const orderBtn = c.latestRental
        ? `<button class="btn btn-outline btn-sm" style="font-size:12px" onclick="TeachingUI.openLinkedOrder('${escJs(c.latestRental.id)}')">查看原订单 (${esc(root.rentalStatusLabel(c.latestRental))})</button>`
        : '';
      const applyBtn = item && c.kind !== 'consumable'
        ? `<button class="btn btn-primary btn-sm" style="font-size:12px" onclick="TeachingUI.applyFromChecklist('${escJs(item.id)}','${escJs(c.id)}','${escJs(ctx.templateId)}','${escJs(ctx.sessionId || '')}','${escJs(ctx.groupName || '')}',${c.quantity || 1},'${escJs(ctx.title || '')}')">${c.bookingMode === 'timeslot' ? '预约时段' : '申请借用'}</button>`
        : '';
      const altBtns = (c.altItems || []).map(ai =>
        `<button class="btn btn-outline btn-sm" style="font-size:11.5px;border-color:#059669;color:#047857" onclick="TeachingUI.applyFromChecklist('${escJs(ai.id)}','${escJs(c.id)}','${escJs(ctx.templateId)}','${escJs(ctx.sessionId || '')}','${escJs(ctx.groupName || '')}',${c.quantity || 1},'${escJs(ctx.title || '')}（替代型号）')">改用替代：${esc(ai.name)} (余${ai.availableStock})</button>`
      ).join('');
      const guideBtn = item ? `<button class="btn btn-outline btn-sm" style="font-size:11.5px" onclick="showDetailPage('${escJs(item.id)}')">看手册/详情</button>` : '';
      return `<div class="teach-chk-row ${c.orderState === 'attention' ? 'chk-warn' : ''}">
        <div style="flex:1;min-width:220px">
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:4px">
            <span class="pill-mini ${c.kind === 'required' ? 'pill-red' : c.kind === 'station' ? 'pill-blue' : c.kind === 'consumable' ? 'pill-gray' : 'pill-amber'}">${esc(KIND_LABEL[c.kind] || c.kind)}</span>
            <strong>${esc(c.name)}</strong>
            ${c.model ? `<span style="font-size:12px;color:#64748b">型号：${esc(c.model)}</span>` : ''}
            <span style="font-size:12px;color:#475569">×${c.quantity || 1}</span>
            <span style="font-size:12px;color:#64748b">📍 ${esc(c.location || '15-234')}</span>
          </div>
          ${item ? `<div style="font-size:12px;color:#475569">在库设备：${esc(item.code)} · 可用 <strong>${item.availableStock}/${item.totalStock}</strong> · ${c.bookingMode === 'timeslot' ? '固定设备分时预约' : '便携器材按天借用'}${item.requireApproval ? ' · 需管理员审批' : ' · 免审'}</div>` : `<div style="font-size:12px;color:#64748b">${esc(c.notes || '实验室现场领用耗材')}</div>`}
          ${c.issues && c.issues.length ? `<div style="margin-top:5px;font-size:12px;color:#b91c1c;background:#fef2f2;padding:5px 8px;border-radius:6px">⚠ ${c.issues.map(esc).join('；')}</div>` : ''}
        </div>
        <div style="display:flex;flex-direction:column;align-items:flex-end;gap:6px">
          <span class="pill-mini ${stCls}">订单状态：${esc(c.orderStateLabel)}</span>
          <div style="display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end">
            ${orderBtn}${applyBtn}${guideBtn}${altBtns}
          </div>
        </div>
      </div>`;
    }).join('')}</div>`;
  }

  function renderStepsSection(steps, opts = {}) {
    if (!steps || !steps.length) return '<div style="font-size:13px;color:var(--text-muted)">暂无实验步骤。</div>';
    const doneSet = new Set(opts.completedStepIds || []);
    return steps.map(s => {
      const done = doneSet.has(s.id);
      const isFocused = state.activeStepId === s.id;
      const resHtml = (s.resources || []).map(r => renderResourceCard(r)).join('');
      const faqHtml = (s.faqs || []).map(renderFaqCard).join('');
      return `<div class="teach-step-card ${done ? 'step-done' : ''} ${isFocused ? 'step-focus' : ''}" id="teach-step-${esc(s.id)}">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:10px">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
            <span class="rank-dot" style="background:${done ? '#059669' : '#4f46e5'};color:#fff">${s.order}</span>
            <strong style="font-size:15.5px;color:#0f172a">${esc(s.title)}</strong>
            ${done ? '<span class="pill-mini pill-green">✓ 已完成</span>' : ''}
          </div>
          <div style="display:flex;gap:6px;flex-wrap:wrap">
            ${opts.sessionId ? `<button class="btn btn-outline btn-sm" onclick="TeachingUI.toggleStepDone('${escJs(opts.sessionId)}','${escJs(s.id)}')">${done ? '取消完成标记' : '✓ 标记完成此步'}</button>` : ''}
            ${opts.sessionId ? `<button class="btn btn-warning btn-sm" onclick="TeachingUI.openHelpModal('${escJs(opts.sessionId)}','${escJs(s.id)}','${escJs(s.title)}')">✋ 本步举手求助</button>` : ''}
          </div>
        </div>
        <div class="teach-step-grid">
          <div class="teach-step-box"><div class="teach-step-lbl">① 这一步做什么</div><div>${esc(s.instruction)}</div></div>
          <div class="teach-step-box" style="background:#f0fdf4;border-color:#bbf7d0"><div class="teach-step-lbl" style="color:#166534">② 正常预期结果</div><div>${esc(s.expectedResult || '操作稳定、指示灯/波形符合预期')}</div></div>
          <div class="teach-step-box" style="background:#fffbeb;border-color:#fde68a"><div class="teach-step-lbl" style="color:#92400e">③ 常见错误与排查</div><div>${esc(s.commonErrors || '检查供电电压、共地连接与引脚上拉配置')}</div></div>
        </div>
        ${s.imageUrl ? `<div style="margin:10px 0"><img src="${escUrl(s.imageUrl)}" alt="步骤示意图" style="max-width:100%;max-height:260px;border-radius:8px;border:1px solid #e2e8f0"></div>` : ''}
        ${resHtml ? `<div style="margin-top:10px"><div style="font-size:12.5px;font-weight:700;color:#334155;margin-bottom:6px">📎 本步关联教程与资料</div>${resHtml}</div>` : ''}
        ${faqHtml ? `<div style="margin-top:10px">${faqHtml}</div>` : ''}
      </div>`;
    }).join('');
  }

  async function openTemplateDetail(templateId) {
    if ($('page-teaching-experiments')?.classList.contains('hidden')) root.switchPage('teaching-experiments');
    const listEl = $('exp-list-view'), detailEl = $('exp-detail-view');
    if (listEl) listEl.classList.add('hidden');
    if (detailEl) { detailEl.classList.remove('hidden'); detailEl.innerHTML = '<div class="card">正在加载实验模板...</div>'; }
    try {
      const tpl = await api('GET', '/teaching/templates/' + encodeURIComponent(templateId));
      state.currentTemplate = tpl;
      detailEl.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:14px">
          <button class="btn btn-outline btn-sm" onclick="TeachingUI.loadExperimentsPage()">← 返回实验列表</button>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <button class="btn btn-outline btn-sm" onclick="TeachingUI.openHelpGuide('booking')">❓ 预约与借用帮助</button>
            <button class="btn btn-primary btn-sm" onclick="switchPage('teaching-my')">进入我的实训场次 →</button>
          </div>
        </div>
        <div class="card" style="margin-bottom:16px;border-top:4px solid #4f46e5">
          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:6px">
            <span class="pill-mini pill-blue">${esc(tpl.course || '实验课程')}</span>
            <span class="pill-mini pill-gray">适用：${esc(tpl.audience || '本科生')}</span>
            <span class="pill-mini pill-green">预计 ${tpl.durationMinutes} 分钟 · 版本 v${tpl.version || 1}</span>
          </div>
          <h2 style="margin:4px 0 10px;font-size:20px">${esc(tpl.title)}</h2>
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:12px;font-size:13px">
            <div style="background:#f8fafc;padding:10px 12px;border-radius:8px;border:1px solid #e2e8f0"><strong>课前准备：</strong>${esc(tpl.prepNotes || '请提前阅读器材手册并确认供电安全')}</div>
            <div style="background:#f0fdf4;padding:10px 12px;border-radius:8px;border:1px solid #bbf7d0"><strong>完成标准：</strong>${esc(tpl.completionCriteria || '完成全部步骤并通过助教/教师核验')}</div>
          </div>
        </div>
        <div class="card" style="margin-bottom:16px">
          <div class="card-header"><div><div class="card-title">🧰 实验器材清单（直连真实库存与预约订单）</div><div class="card-desc">便携器材走按天借用、固定设备走分时预约，申请后自动同步状态</div></div></div>
          ${renderChecklistSection(tpl.checklist, { templateId: tpl.id, title: tpl.title })}
        </div>
        <div class="card">
          <div class="card-header"><div><div class="card-title">🪜 实验步骤与关联教程</div><div class="card-desc">B站视频在新标签页打开，返回仍保留当前实验步骤；如遇链接失效可随时反馈</div></div></div>
          ${renderStepsSection(tpl.steps, { templateId: tpl.id })}
        </div>`;
    } catch (e) { toast('加载实验详情失败：' + e.message, 'error'); }
  }

  // Connect checklist item directly to existing Rental Modal (keeping single source of truth!)
  function applyFromChecklist(itemId, checklistItemId, templateId, sessionId, groupName, qty, expTitle) {
    if (!root.currentUser) { toast('请先登录后再申请器材', 'error'); return; }
    state.activeRentalContext = { templateId, sessionId, groupName, checklistItemId };
    state.returnAfterRental = sessionId ? { type: 'session', id: sessionId } : { type: 'template', id: templateId };
    root.showRentalModal(itemId);
    const reasonEl = $('rental-reason');
    if (reasonEl && !reasonEl.value) {
      reasonEl.value = `【实验教学】${expTitle}${groupName ? ' · ' + groupName : ''}`;
    }
    const qtyEl = $('rental-qty');
    if (qtyEl && qty > 1) {
      for (const opt of qtyEl.options) if (Number(opt.value) === qty) qtyEl.value = String(qty);
    }
  }

  function consumeRentalContext() {
    // Return active context without clearing prematurely so 409 conflict retries keep the experiment link
    return state.activeRentalContext;
  }

  function clearRentalContext() {
    state.activeRentalContext = null;
    state.returnAfterRental = null;
  }

  async function onAfterRentalSubmitted() {
    const ret = state.returnAfterRental;
    state.activeRentalContext = null;
    state.returnAfterRental = null;
    if (!ret) return;
    if (ret.type === 'session') await openSessionWorkspace(ret.id, state.activeStepId || '');
    else if (ret.type === 'template') await openTemplateDetail(ret.id);
  }

  function openLinkedOrder(rentalId) {
    root.switchPage('my-rentals');
    setTimeout(() => {
      const row = document.querySelector(`[data-rental-id="${rentalId}"]`);
      if (row) { row.scrollIntoView({ behavior: 'smooth', block: 'center' }); row.style.outline = '2px solid #4f46e5'; }
    }, 300);
  }

  // ── 5. Page: 「学用器材」 (Manuals & Resource Library) ─────────────────
  async function loadManualsPage() {
    const q = ($('manual-search')?.value || '').trim();
    const type = ($('manual-type-filter')?.value || '').trim();
    const listEl = $('manuals-list');
    if (!listEl) return;
    try {
      const qs = new URLSearchParams({ ...(q ? { q } : {}), ...(type ? { type } : {}) }).toString();
      state.resources = await api('GET', '/teaching/resources' + (qs ? '?' + qs : ''));
      if (!state.resources.length) {
        listEl.innerHTML = '<div class="empty-state"><p>未找到匹配的器材手册或教学资料</p></div>';
        return;
      }
      const itemsById = new Map((root.allItems || []).map(i => [i.id, i]));
      listEl.innerHTML = state.resources.map(r => {
        const linkedBtns = (r.linkedItemIds || []).map(id => itemsById.get(id)).filter(Boolean).map(it =>
          `<button class="btn btn-outline btn-sm" style="font-size:11.5px;padding:3px 9px" onclick="showDetailPage('${escJs(it.id)}')">📦 ${esc(it.name)} (${esc(it.code)})</button>`
        ).join('');
        return `<div style="margin-bottom:10px">
          ${renderResourceCard(r)}
          ${linkedBtns ? `<div style="display:flex;gap:6px;flex-wrap:wrap;margin:-4px 0 10px 4px;align-items:center"><span style="font-size:11.5px;color:#64748b">适用设备：</span>${linkedBtns}</div>` : ''}
        </div>`;
      }).join('');
    } catch (e) { toast('加载资料失败：' + e.message, 'error'); }
  }

  // ── 6. Page: 「我的实训」 (Join Session & Student Workspace) ────────────
  async function loadMyTrainingPage() {
    const listEl = $('my-training-list-view'), wsEl = $('my-training-workspace-view');
    if (wsEl) wsEl.classList.add('hidden');
    if (listEl) listEl.classList.remove('hidden');
    try {
      const [sessions, ov] = await Promise.all([
        api('GET', '/teaching/sessions'),
        api('GET', '/teaching/my-overview')
      ]);
      state.sessions = sessions;
      state.myOverview = ov;
      const host = $('my-sessions-grid');
      if (!host) return;
      if (!sessions.length) {
        host.innerHTML = '<div class="empty-state"><p>暂无可参加的实训场次，可在上方输入教师分享的加入码加入</p></div>';
        return;
      }
      const stLbl = { upcoming: '未开课', active: '实训进行中', ended: '已结课（可回看与处理未结事项）' };
      host.innerHTML = sessions.map(s => `
        <div class="card" style="margin-bottom:12px">
          <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap">
            <div>
              <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:4px">
                <span class="pill-mini ${s.status === 'active' ? 'pill-green' : s.status === 'ended' ? 'pill-gray' : 'pill-blue'}">${esc(stLbl[s.status] || s.status)}</span>
                <span class="pill-mini pill-blue">${esc(s.course || '课程实训')}</span>
                <span style="font-size:12px;color:#64748b">模板版本 v${s.templateVersion || 1} · 加入码：<code>${esc(s.joinCode)}</code></span>
              </div>
              <div style="font-size:16px;font-weight:700;color:#0f172a">${esc(s.title)}</div>
              <div style="font-size:12.5px;color:#475569;margin-top:4px">班级：${esc(s.className)} · 时间：${esc(s.sessionTime)} · 地点：${esc(s.labRoom)} · 负责人：${esc(s.instructorName)}</div>
              ${s.myEnrollment ? `<div style="font-size:12.5px;color:#059669;margin-top:4px;font-weight:600">✓ 已加入：${esc(s.myEnrollment.groupName)}（${esc(s.myEnrollment.tableNo)}） · 提交状态：${esc(SUB_ST_LABEL[s.myEnrollment.submissionStatus] || '未提交')}</div>` : ''}
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap">
              ${s.enrolled ? `<button class="btn btn-primary btn-sm" onclick="TeachingUI.openSessionWorkspace('${escJs(s.id)}')">进入实训工作台 →</button>`
                : `<button class="btn btn-primary btn-sm" onclick="TeachingUI.openJoinModal('${escJs(s.id)}','${escJs(s.joinCode)}')">确认小组并加入</button>`}
              ${s.canManage ? `<button class="btn btn-outline btn-sm" onclick="switchPage('dispatch');TeachingUI.openTaDesk('${escJs(s.id)}')">进入助教台 (${s.openHelpCount}待处理)</button>` : ''}
            </div>
          </div>
        </div>`).join('');
    } catch (e) { toast('加载实训场次失败：' + e.message, 'error'); }
  }

  function openJoinModal(sessionId, joinCode) {
    const sess = state.sessions.find(s => s.id === sessionId || s.joinCode === joinCode);
    $('join-session-id').value = sess ? sess.id : '';
    $('join-session-code').value = joinCode || (sess ? sess.joinCode : '');
    const grpSel = $('join-group-select');
    const groups = sess && sess.groups && sess.groups.length ? sess.groups : [
      { name: 'A组', tableNo: '15-234-01号桌' }, { name: 'B组', tableNo: '15-234-02号桌' }, { name: 'C组', tableNo: '15-234-03号桌' }
    ];
    grpSel.innerHTML = groups.map(g => `<option value="${esc(g.name)}" data-table="${esc(g.tableNo)}">${esc(g.name)}（${esc(g.tableNo)}）</option>`).join('');
    $('join-table-input').value = groups[0].tableNo || '';
    grpSel.onchange = () => {
      const opt = grpSel.options[grpSel.selectedIndex];
      if (opt?.dataset.table) $('join-table-input').value = opt.dataset.table;
    };
    $('join-session-modal').classList.remove('hidden');
  }

  async function handleJoinSession() {
    const joinCode = ($('join-session-code').value || '').trim();
    const sessionId = ($('join-session-id').value || '').trim();
    const groupName = ($('join-group-select').value || '').trim() || 'A组';
    const tableNo = ($('join-table-input').value || '').trim() || '15-234-01号桌';
    if (!joinCode && !sessionId) { toast('请输入场次加入码', 'error'); return; }
    try {
      const r = await api('POST', '/teaching/sessions/join', { joinCode, sessionId, groupName, tableNo });
      toast('已确认小组并加入实训');
      $('join-session-modal').classList.add('hidden');
      await openSessionWorkspace(r.session.id);
      loadDashboardTeachingWidget();
    } catch (e) { toast(e.message, 'error'); }
  }

  async function openSessionWorkspace(sessionId, focusStepId = '') {
    if ($('page-teaching-my')?.classList.contains('hidden')) root.switchPage('teaching-my');
    state.currentSessionId = sessionId;
    if (focusStepId) state.activeStepId = focusStepId;
    const listEl = $('my-training-list-view'), wsEl = $('my-training-workspace-view');
    if (listEl) listEl.classList.add('hidden');
    if (wsEl) { wsEl.classList.remove('hidden'); wsEl.innerHTML = '<div class="card">正在加载实训工作台...</div>'; }
    try {
      const ws = await api('GET', '/teaching/sessions/' + encodeURIComponent(sessionId) + '/workspace');
      state.currentWorkspace = ws;
      const s = ws.session, tpl = ws.template, en = ws.enrollment;
      const doneSteps = en ? (en.completedStepIds || []) : [];
      const noticesHtml = (ws.notices || []).length ? `
        <div class="card" style="margin-bottom:16px;background:#fffbeb;border-color:#fde68a">
          <div class="card-title" style="color:#92400e;margin-bottom:8px">📢 本场实训实时修正提醒（${ws.notices.length}）</div>
          ${ws.notices.map(n => `<div style="padding:8px 10px;background:#fff;border-radius:8px;border:1px solid #fde68a;margin-bottom:6px;font-size:13px">
            <div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap">
              <strong>${esc(n.title)}</strong>
              <span style="font-size:11.5px;color:#64748b">${esc(n.authorName)} · ${esc(bjTime(n.createdAt))}</span>
            </div>
            <div style="color:#475569;margin-top:3px">${esc(n.content)}</div>
            <div style="margin-top:4px;display:flex;gap:8px">
              ${n.stepId ? `<button class="btn btn-outline btn-sm" style="font-size:11.5px;padding:2px 8px" onclick="TeachingUI.scrollToStep('${escJs(n.stepId)}')">跳至对应步骤 →</button>` : ''}
            </div>
          </div>`).join('')}
        </div>` : '';

      const helpsHtml = (ws.helpRequests || []).length ? ws.helpRequests.map(h => renderStudentHelpCard(h)).join('')
        : '<div style="font-size:13px;color:var(--text-muted);padding:8px 0">本组暂无求助记录。在下方任意实验步骤点击「✋ 本步举手求助」即可联系助教。</div>';

      const subCard = s.requiresSubmission && en ? `
        <div class="card" style="margin-top:16px">
          <div class="card-header">
            <div><div class="card-title">📝 实验结果提交与课后留档</div><div class="card-desc">完成标准：${esc(tpl.completionCriteria || '完成全部步骤并提交关键测试数据/波形结论')}</div></div>
            <span class="pill-mini ${en.submissionStatus === 'confirmed' ? 'pill-green' : en.submissionStatus === 'needs_revision' ? 'pill-red' : en.submissionStatus === 'submitted' ? 'pill-blue' : 'pill-gray'}">${esc(SUB_ST_LABEL[en.submissionStatus] || '未提交')}</span>
          </div>
          ${en.submissionFeedback ? `<div style="margin-bottom:10px;padding:8px 12px;border-radius:8px;background:#eef2ff;color:#312e81;font-size:13px"><strong>教师/助教审阅意见：</strong>${esc(en.submissionFeedback)}</div>` : ''}
          <textarea class="input" id="ws-submission-text" rows="3" placeholder="填写本组实验实测数据、关键结论、问题复盘或作品照片链接...">${esc(en.submissionText || '')}</textarea>
          <div style="display:flex;justify-content:flex-end;margin-top:8px">
            <button class="btn btn-primary btn-sm" onclick="TeachingUI.submitSessionResult('${escJs(s.id)}')">提交实验结果</button>
          </div>
        </div>` : '';

      wsEl.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:12px">
          <button class="btn btn-outline btn-sm" onclick="TeachingUI.loadMyTrainingPage()">← 返回我的实训</button>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            ${s.canManage ? `<button class="btn btn-outline btn-sm" onclick="switchPage('dispatch');TeachingUI.openTaDesk('${escJs(s.id)}')">切换至助教台</button>` : ''}
            <button class="btn btn-outline btn-sm" onclick="TeachingUI.openSessionWorkspace('${escJs(s.id)}')">刷新实时状态</button>
          </div>
        </div>
        <div class="card" style="margin-bottom:16px;background:linear-gradient(135deg,#0f172a,#1e1b4b);color:#fff">
          <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap">
            <div>
              <div style="font-size:12px;color:#a5b4fc;font-weight:600">${esc(s.course)} · ${esc(s.className)} · ${esc(s.labRoom)} · 模板快照 v${s.templateVersion || 1}</div>
              <h2 style="margin:4px 0 6px;color:#fff;font-size:20px">${esc(s.title)}</h2>
              <div style="font-size:13px;color:#cbd5e1">${en ? `当前小组：<strong>${esc(en.groupName)}</strong> · 桌号：<strong>${esc(en.tableNo)}</strong> · 已完成 <strong>${doneSteps.length}/${(tpl.steps || []).length}</strong> 步` : '教师/助教巡视视角'}</div>
            </div>
            <div style="font-size:12px;background:rgba(255,255,255,.12);padding:8px 12px;border-radius:10px">
              加入码：<strong>${esc(s.joinCode)}</strong>
              <button class="btn btn-outline btn-sm" style="margin-left:8px;color:#fff;border-color:rgba(255,255,255,.35);padding:2px 8px;font-size:11.5px" onclick="TeachingUI.copyJoinLink('${escJs(s.joinCode)}')">复制邀请链接</button>
            </div>
          </div>
        </div>
        ${noticesHtml}
        <div class="card" style="margin-bottom:16px">
          <div class="card-header"><div><div class="card-title">🙋 本组求助与助教答复（支持确认解决或退回继续求助）</div></div></div>
          ${helpsHtml}
        </div>
        <div class="card" style="margin-bottom:16px">
          <div class="card-header"><div><div class="card-title">🧰 本组器材安排与真实订单状态</div><div class="card-desc">与「我的租借」同一套真实订单数据，审批/取消/报修实时同步</div></div><button class="btn btn-outline btn-sm" onclick="TeachingUI.openHelpGuide('booking')">❓ 预约帮助</button></div>
          ${renderChecklistSection(tpl.checklist, { templateId: s.templateId, sessionId: s.id, groupName: en?.groupName || '', title: s.title })}
        </div>
        <div class="card">
          <div class="card-header"><div><div class="card-title">🪜 分步实验指导（开课锁定版 v${s.templateVersion || 1}）</div><div class="card-desc">勾选进度自动保存至后台；任意步骤遇到困难可直接举手求助</div></div></div>
          ${renderStepsSection(tpl.steps, { sessionId: s.id, completedStepIds: doneSteps })}
        </div>
        ${subCard}`;

      if (focusStepId) setTimeout(() => scrollToStep(focusStepId), 150);
    } catch (e) { toast('加载实训工作台失败：' + e.message, 'error'); }
  }

  function renderStudentHelpCard(h) {
    const replies = (h.replies || []).map(rep => `
      <div style="margin-top:6px;padding:8px 10px;border-radius:8px;background:#eef2ff;border-left:3px solid #4f46e5;font-size:12.5px">
        <div style="display:flex;justify-content:space-between;gap:8px;color:#312e81;font-weight:600">
          <span>${esc(rep.authorName)}${rep.isBatch ? '（批量同类答复）' : ''}</span>
          <span style="font-weight:400;color:#64748b">${esc(bjTime(rep.createdAt))}</span>
        </div>
        <div style="color:#0f172a;margin-top:3px;line-height:1.55">${esc(rep.text)}</div>
        ${rep.imageUrl ? `<img src="${escUrl(rep.imageUrl)}" style="max-width:220px;border-radius:6px;margin-top:6px;border:1px solid #cbd5e1">` : ''}
      </div>`).join('');
    const incBox = h.incident ? `
      <div style="margin-top:6px;padding:6px 10px;border-radius:8px;background:#fef2f2;border:1px solid #fecaca;font-size:12px;color:#991b1b;display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
        <span>🔧 已转设备报修工单：<strong>${esc(h.incident.itemName)} (${esc(h.incident.itemCode)})</strong> · 当前状态：<strong>${h.incident.status === 'resolved' ? '已修复关闭' : h.incident.status === 'in_progress' ? '维修中' : '待响应'}</strong></span>
        <button class="btn btn-outline btn-sm" style="font-size:11.5px;padding:2px 8px" onclick="switchPage('dispatch')">进入报修工单 →</button>
      </div>` : '';

    return `<div class="incident-item ${h.status === 'answered' ? 'sev-medium' : h.status === 'resolved' ? 'st-resolved' : 'sev-critical'}" style="margin-bottom:10px">
      <div class="incident-head">
        <div><strong>${esc(h.stepTitle)}</strong> · <span class="pill-mini pill-gray">${esc(HELP_CAT_LABEL[h.category] || h.category)}</span> ${h.deviceCode ? `<span style="font-size:12px;color:#475569">设备：${esc(h.deviceCode)}</span>` : ''}</div>
        <span class="pill-mini ${HELP_ST_CLS[h.status] || 'pill-gray'}">${esc(HELP_ST_LABEL[h.status] || h.status)}</span>
      </div>
      <div style="font-size:13px;color:#1e293b">${esc(h.description)}</div>
      ${h.imageUrl ? `<img src="${escUrl(h.imageUrl)}" style="max-width:200px;border-radius:6px;margin-top:6px;border:1px solid #e2e8f0">` : ''}
      ${replies}
      ${incBox}
      <div class="incident-meta"><span>首次求助：${esc(bjTime(h.firstRequestedAt))}</span>${h.handlerName ? `<span>处理助教：${esc(h.handlerName)}</span>` : ''}</div>
      ${h.status === 'answered' ? `<div class="incident-actions">
        <button class="btn btn-success btn-sm" onclick="TeachingUI.confirmHelp('${escJs(h.id)}',true)">✓ 已解决</button>
        <button class="btn btn-danger btn-sm" onclick="TeachingUI.confirmHelp('${escJs(h.id)}',false)">↻ 仍需帮助（回到队列）</button>
      </div>` : ''}
    </div>`;
  }

  function scrollToStep(stepId) {
    state.activeStepId = stepId;
    const el = $('teach-step-' + stepId);
    if (el) { el.scrollIntoView({ behavior: 'smooth', block: 'center' }); el.classList.add('step-focus'); }
  }

  async function toggleStepDone(sessionId, stepId) {
    const en = state.currentWorkspace?.enrollment;
    if (!en) return;
    const set = new Set(en.completedStepIds || []);
    if (set.has(stepId)) set.delete(stepId); else set.add(stepId);
    try {
      await api('PUT', '/teaching/sessions/' + encodeURIComponent(sessionId) + '/progress', { completedStepIds: [...set], currentStepId: stepId });
      await openSessionWorkspace(sessionId, stepId);
      loadDashboardTeachingWidget();
    } catch (e) { toast(e.message, 'error'); }
  }

  async function submitSessionResult(sessionId) {
    const txt = ($('ws-submission-text')?.value || '').trim();
    if (!txt) { toast('请先填写实验结果或实测记录', 'error'); return; }
    try {
      await api('PUT', '/teaching/sessions/' + encodeURIComponent(sessionId) + '/progress', { submissionText: txt });
      toast('实验结果已提交');
      await openSessionWorkspace(sessionId);
    } catch (e) { toast(e.message, 'error'); }
  }

  function openHelpModal(sessionId, stepId, stepTitle) {
    const en = state.currentWorkspace?.enrollment;
    $('help-req-session').value = sessionId;
    $('help-req-step-id').value = stepId;
    $('help-req-step-title').value = stepTitle;
    $('help-req-ctx').textContent = `当前位置：${en ? en.groupName + '（' + en.tableNo + '）· ' : ''}${stepTitle}`;
    $('help-req-desc').value = '';
    $('help-req-device').value = '';
    $('help-req-image-url').value = '';
    $('help-req-key').value = 'hr-' + Date.now() + '-' + Math.random().toString(16).slice(2, 8);
    $('help-req-error').textContent = '';
    $('help-req-modal').classList.remove('hidden');
  }

  async function uploadTeachingPhoto(fileInput, targetUrlInputId, statusId) {
    const file = fileInput.files?.[0];
    if (!file) return;
    const st = $(statusId);
    if (st) st.textContent = '上传中...';
    try {
      const fd = new FormData(); fd.append('image', file);
      const res = await fetch('/api/teaching/upload-image', { method: 'POST', headers: { Authorization: 'Bearer ' + root.gt() }, body: fd });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '上传失败');
      $(targetUrlInputId).value = data.url;
      if (st) st.textContent = '✓ 图片已上传';
    } catch (e) {
      if (st) st.textContent = '上传失败：' + e.message;
    }
  }

  async function handleSubmitHelpRequest() {
    const btn = $('help-req-submit-btn'), err = $('help-req-error');
    const sessionId = $('help-req-session').value;
    const stepId = $('help-req-step-id').value;
    const stepTitle = $('help-req-step-title').value;
    const category = $('help-req-cat').value;
    const description = $('help-req-desc').value.trim();
    const deviceCode = $('help-req-device').value.trim();
    const imageUrl = $('help-req-image-url').value.trim();
    const clientRequestKey = $('help-req-key').value;
    err.textContent = '';
    if (!description) { err.textContent = '请简述遇到的问题现象'; return; }
    if (!root.disableBtn(btn, '发送中...')) return;
    try {
      const r = await api('POST', '/teaching/sessions/' + encodeURIComponent(sessionId) + '/help-requests', {
        stepId, stepTitle, category, description, deviceCode, imageUrl, clientRequestKey
      });
      toast(r.message || '举手求助已发送');
      $('help-req-modal').classList.add('hidden');
      await openSessionWorkspace(sessionId, stepId);
    } catch (e) { err.textContent = e.message; }
    finally { root.enableBtn(btn); }
  }

  async function confirmHelp(helpId, resolved) {
    try {
      const r = await api('PUT', '/teaching/help-requests/' + encodeURIComponent(helpId) + '/confirm', { resolved });
      toast(r.message);
      if (state.currentSessionId) await openSessionWorkspace(state.currentSessionId, state.activeStepId || '');
      loadDashboardTeachingWidget();
    } catch (e) { toast(e.message, 'error'); }
  }

  function copyJoinLink(code) {
    const url = location.origin + '/?join=' + encodeURIComponent(code);
    navigator.clipboard?.writeText(url).then(() => toast('邀请加入链接已复制：' + url)).catch(() => toast(url));
  }

  // ── 7. Dispatch Center -> 「本场实训」 (TA Desk) ───────────────────────
  function switchDispatchTab(tab) {
    const opsEl = $('dispatch-ops-panel'), trEl = $('dispatch-training-panel');
    const b1 = $('disp-tab-ops'), b2 = $('disp-tab-training');
    if (opsEl) opsEl.classList.toggle('hidden', tab !== 'ops');
    if (trEl) trEl.classList.toggle('hidden', tab !== 'training');
    if (b1) b1.classList.toggle('active', tab === 'ops');
    if (b2) b2.classList.toggle('active', tab === 'training');
    if (tab === 'training') loadTaDesk();
  }

  async function openTaDesk(sessionId) {
    state.taSessionId = sessionId;
    switchDispatchTab('training');
  }

  async function loadTaDesk() {
    const host = $('dispatch-training-panel');
    if (!host) return;
    try {
      const sessions = (await api('GET', '/teaching/sessions?mine=1')).filter(s => s.canManage);
      state.sessions = sessions;
      if (!sessions.length) {
        host.innerHTML = '<div class="card"><div class="empty-state"><p>当前账号未被分配管理的实训场次（助教仅可处理分配给自己的场次）</p></div></div>';
        return;
      }
      if (!state.taSessionId || !sessions.some(s => s.id === state.taSessionId)) state.taSessionId = sessions[0].id;
      const curSess = sessions.find(s => s.id === state.taSessionId);
      const [helps, analytics, resources] = await Promise.all([
        api('GET', '/teaching/sessions/' + encodeURIComponent(state.taSessionId) + '/help-requests'),
        api('GET', '/teaching/sessions/' + encodeURIComponent(state.taSessionId) + '/analytics'),
        api('GET', '/teaching/resources')
      ]);
      state.taHelps = helps;
      state.taAnalytics = analytics;
      state.resources = resources;

      const sessOpts = sessions.map(s => `<option value="${esc(s.id)}" ${s.id === state.taSessionId ? 'selected' : ''}>${esc(s.title)}（${s.openHelpCount}待处理 · ${s.status === 'ended' ? '已结课' : '进行中'}）</option>`).join('');
      const selectedCount = state.selectedBatchIds.size;

      const queueHtml = helps.length ? helps.map(h => {
        const checked = state.selectedBatchIds.has(h.id);
        const relatedTip = h.relatedCount > 0 && h.status !== 'resolved'
          ? `<div style="margin:6px 0;padding:5px 9px;border-radius:6px;background:#eef2ff;color:#3730a3;font-size:12px;display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
              <span>⚡ 可能相关：本场同步骤同类问题还有 <strong>${h.relatedCount}</strong> 个小组</span>
              <button class="btn btn-outline btn-sm" style="font-size:11.5px;padding:2px 8px" onclick="TeachingUI.selectRelatedGroup('${escJs(h.id)}')">一键勾选同类组批量答复</button>
            </div>` : '';
        const incLink = h.incident ? `<div style="margin-top:5px;font-size:12px;color:#991b1b">🔧 已关联报修工单：<strong>${esc(h.incident.itemName)} (${esc(h.incident.itemCode)})</strong> · ${h.incident.status === 'resolved' ? '已修复' : h.incident.status === 'in_progress' ? '维修中' : '待响应'}</div>` : '';
        return `<div class="incident-item ${h.status === 'pending' ? 'sev-critical' : h.status === 'resolved' ? 'st-resolved' : 'sev-medium'}">
          <div class="incident-head">
            <label style="display:flex;align-items:center;gap:8px;cursor:pointer">
              ${h.status !== 'resolved' ? `<input type="checkbox" ${checked ? 'checked' : ''} onchange="TeachingUI.toggleBatchSelect('${esc(h.id)}',this.checked)">` : ''}
              <strong>${esc(h.tableNo)} · ${esc(h.groupName)}</strong>
              <span style="font-size:12.5px;color:#475569">${esc(h.stepTitle)}</span>
              <span class="pill-mini pill-gray">${esc(HELP_CAT_LABEL[h.category] || h.category)}</span>
            </label>
            <div style="display:flex;gap:6px;align-items:center">
              <span style="font-size:12px;color:#dc2626;font-weight:600">已等 ${h.waitMinutes} 分钟</span>
              <span class="pill-mini ${HELP_ST_CLS[h.status] || 'pill-gray'}">${esc(HELP_ST_LABEL[h.status] || h.status)}</span>
            </div>
          </div>
          <div style="font-size:13px;color:#0f172a;margin:4px 0">${esc(h.description)}${h.deviceCode ? ` <span class="pill-mini pill-amber">设备号：${esc(h.deviceCode)}</span>` : ''}</div>
          ${h.imageUrl ? `<img src="${escUrl(h.imageUrl)}" style="max-width:200px;border-radius:6px;margin-top:4px;border:1px solid #e2e8f0">` : ''}
          ${relatedTip}
          ${(h.replies || []).length ? `<div style="margin-top:6px;padding:6px 10px;border-radius:6px;background:#f8fafc;border:1px solid #e2e8f0;font-size:12px">最新答复（${esc(h.replies[h.replies.length - 1].authorName)}）：${esc(h.replies[h.replies.length - 1].text)}</div>` : ''}
          ${incLink}
          <div class="incident-meta"><span>求助人：${esc(h.requesterName)}</span><span>处理人：${esc(h.handlerName || '未接单')}</span><span>首次求助：${esc(bjTime(h.firstRequestedAt))}</span></div>
          <div class="incident-actions">
            ${h.status === 'pending' ? `<button class="btn btn-outline btn-sm" onclick="TeachingUI.claimHelp('${escJs(h.id)}')">接单处理</button>` : ''}
            ${h.status !== 'resolved' ? `<button class="btn btn-primary btn-sm" onclick="TeachingUI.openReplyModal(['${escJs(h.id)}'])">答复并引用资料</button>` : ''}
            <button class="btn btn-outline btn-sm" style="border-color:#dc2626;color:#b91c1c" onclick="TeachingUI.escalateHelp('${escJs(h.id)}')">${h.incidentId ? '查看已转工单' : '🔧 转设备报修'}</button>
            ${(h.replies || []).length ? `<button class="btn btn-outline btn-sm" style="border-color:#059669;color:#047857" onclick="TeachingUI.openFaqDraftFromHelp('${escJs(h.id)}')">💡 沉淀为常见问题</button>` : ''}
          </div>
        </div>`;
      }).join('') : '<div class="empty-state"><p>当前场次暂无求助队列</p></div>';

      const statsHtml = `
        <div class="stats-grid" style="margin-bottom:16px">
          <div class="stat-card blue"><div class="stat-content"><div class="stat-num">${analytics.totalHelps}</div><div class="stat-label">累计求助总数</div></div></div>
          <div class="stat-card green"><div class="stat-content"><div class="stat-num">${analytics.resolvedHelps}</div><div class="stat-label">已确认解决</div></div></div>
          <div class="stat-card orange"><div class="stat-content"><div class="stat-num">${analytics.openHelps}</div><div class="stat-label">待处理 / 待确认</div></div></div>
          <div class="stat-card red"><div class="stat-content"><div class="stat-num">${analytics.escalatedHelps}</div><div class="stat-label">转设备故障报修</div></div></div>
        </div>
        <div class="card">
          <div class="card-title" style="margin-bottom:10px">各步骤求助热点统计（点击查看对应记录）</div>
          ${analytics.byStep.length ? analytics.byStep.map(st => `<div class="top-item-row" style="cursor:pointer" onclick="TeachingUI.filterTaStep('${escJs(st.stepId)}')">
            <strong>${esc(st.stepTitle)}</strong>
            <div style="display:flex;gap:8px"><span class="pill-mini pill-blue">求助 ${st.total}</span><span class="pill-mini pill-green">已解 ${st.resolved}</span><span class="pill-mini pill-red">转报修 ${st.escalated}</span></div>
          </div>`).join('') : '<div style="font-size:13px;color:var(--text-muted)">暂无步骤统计</div>'}
        </div>`;

      host.innerHTML = `
        <div class="card" style="margin-bottom:16px">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap">
            <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
              <strong style="font-size:15px">🎓 本场实训助教台</strong>
              <select class="input" style="width:auto;max-width:340px;padding:6px 10px;font-size:13px" onchange="TeachingUI.openTaDesk(this.value)">${sessOpts}</select>
            </div>
            <div style="display:flex;gap:8px;flex-wrap:wrap">
              <button class="btn btn-outline btn-sm" onclick="TeachingUI.copyJoinLink('${escJs(curSess.joinCode)}')">复制加入链接 (${esc(curSess.joinCode)})</button>
              <button class="btn btn-outline btn-sm" onclick="TeachingUI.openSessionNoticeModal('${escJs(curSess.id)}')">📢 发本场修正提醒</button>
              <button class="btn btn-primary btn-sm" ${selectedCount ? '' : 'disabled'} onclick="TeachingUI.openReplyModal([...TeachingUI._selectedBatch()])">批量答复已选 (${selectedCount})</button>
            </div>
          </div>
          <div style="display:flex;gap:8px;margin-top:12px">
            <button class="filter-pill ${state.taSubTab === 'queue' ? 'active' : ''}" onclick="TeachingUI.setTaSubTab('queue')">求助队列 (${helps.length})</button>
            <button class="filter-pill ${state.taSubTab === 'stats' ? 'active' : ''}" onclick="TeachingUI.setTaSubTab('stats')">课后统计与热点复盘</button>
          </div>
        </div>
        ${state.taSubTab === 'queue' ? queueHtml : statsHtml}`;
    } catch (e) { toast('加载助教台失败：' + e.message, 'error'); }
  }

  function setTaSubTab(t) { state.taSubTab = t; loadTaDesk(); }
  function filterTaStep(stepId) { state.taSubTab = 'queue'; loadTaDesk().then(() => toast('已切换至队列视图，可查看该步骤全部记录')); }
  function toggleBatchSelect(id, checked) {
    if (checked) state.selectedBatchIds.add(id); else state.selectedBatchIds.delete(id);
    loadTaDesk();
  }
  function selectRelatedGroup(helpId) {
    const h = state.taHelps.find(x => x.id === helpId);
    if (!h) return;
    state.selectedBatchIds.add(h.id);
    for (const rid of (h.relatedIds || [])) state.selectedBatchIds.add(rid);
    loadTaDesk();
    openReplyModal([...state.selectedBatchIds]);
  }
  async function claimHelp(id) {
    try { await api('PUT', '/teaching/help-requests/' + encodeURIComponent(id) + '/claim'); toast('已接单处理'); await loadTaDesk(); }
    catch (e) { toast(e.message, 'error'); await loadTaDesk(); }
  }

  async function openReplyModal(ids) {
    const list = Array.isArray(ids) ? ids : [...state.selectedBatchIds];
    if (!list.length) { toast('请先勾选至少一条求助', 'error'); return; }
    $('ta-reply-ids').value = JSON.stringify(list);
    const names = list.map(id => { const h = state.taHelps.find(x => x.id === id); return h ? `${h.groupName}(${h.tableNo})` : id; });
    $('ta-reply-targets').textContent = `发送对象（共 ${list.length} 组）：` + names.join('、');
    $('ta-reply-text').value = '';
    $('ta-reply-image-url').value = '';
    if (!state.resources.length) {
      try { state.resources = await api('GET', '/teaching/resources'); } catch {}
    }
    const sel = $('ta-reply-resource');
    sel.innerHTML = '<option value="">不引用额外资料</option>' + (state.resources || []).map(r => `<option value="${esc(r.id)}">[${esc(RES_TYPE_LABEL[r.type] || r.type)}] ${esc(r.title)}</option>`).join('');
    $('ta-reply-modal').classList.remove('hidden');
  }

  async function handleSubmitTaReply() {
    const ids = JSON.parse($('ta-reply-ids').value || '[]');
    const textVal = ($('ta-reply-text').value || '').trim();
    const imageUrl = ($('ta-reply-image-url').value || '').trim();
    const resId = $('ta-reply-resource').value;
    if (!textVal) { toast('请填写答复内容', 'error'); return; }
    try {
      const r = await api('POST', '/teaching/help-requests/batch-reply', {
        helpRequestIds: ids, text: textVal, imageUrl, resourceIds: resId ? [resId] : []
      });
      toast(r.message);
      state.selectedBatchIds.clear();
      $('ta-reply-modal').classList.add('hidden');
      await loadTaDesk();
    } catch (e) { toast(e.message, 'error'); }
  }

  async function escalateHelp(helpId) {
    try {
      const r = await api('POST', '/teaching/help-requests/' + encodeURIComponent(helpId) + '/escalate', {});
      toast(r.message);
      await loadTaDesk();
      if (typeof root.loadDispatch === 'function') root.loadDispatch(true);
    } catch (e) { toast(e.message, 'error'); }
  }

  function openSessionNoticeModal(sessionId) {
    $('sess-notice-sid').value = sessionId;
    $('sess-notice-title').value = '';
    $('sess-notice-content').value = '';
    const cur = state.sessions.find(s => s.id === sessionId);
    const steps = cur?.templateSnapshot?.steps || [];
    $('sess-notice-step').innerHTML = '<option value="">面向全场（不限步骤）</option>' + steps.map(s => `<option value="${esc(s.id)}">第 ${s.order} 步：${esc(s.title)}</option>`).join('');
    $('session-notice-modal').classList.remove('hidden');
  }

  async function handleSubmitSessionNotice() {
    const sid = $('sess-notice-sid').value;
    const title = $('sess-notice-title').value.trim();
    const content = $('sess-notice-content').value.trim();
    const stepId = $('sess-notice-step').value;
    if (!title || !content) { toast('请填写提醒标题和内容', 'error'); return; }
    try {
      await api('POST', '/teaching/sessions/' + encodeURIComponent(sid) + '/notices', { title, content, stepId });
      toast('修正提醒已推送给本场所有小组');
      $('session-notice-modal').classList.add('hidden');
    } catch (e) { toast(e.message, 'error'); }
  }

  function openFaqDraftFromHelp(helpId) {
    const h = state.taHelps.find(x => x.id === helpId);
    if (!h) return;
    $('faq-help-id').value = h.id;
    $('faq-template-id').value = h.templateId || '';
    $('faq-step-id').value = h.stepId || '';
    $('faq-item-model').value = h.deviceCode || '';
    $('faq-title').value = `${h.stepTitle}：${HELP_CAT_LABEL[h.category] || '常见问题'}`;
    $('faq-symptom').value = h.description || '';
    $('faq-condition').value = `${h.stepTitle}（${HELP_CAT_LABEL[h.category] || '通用'}）`;
    const lastRep = (h.replies || [])[h.replies.length - 1];
    $('faq-solution').value = lastRep ? lastRep.text : '';
    $('faq-verify').value = '按步骤复测输出/指示灯恢复正常';
    $('faq-draft-modal').classList.remove('hidden');
  }

  async function handleSubmitFaqDraft() {
    const body = {
      title: $('faq-title').value.trim(),
      symptom: $('faq-symptom').value.trim(),
      conditionText: $('faq-condition').value.trim(),
      solution: $('faq-solution').value.trim(),
      verification: $('faq-verify').value.trim(),
      templateId: $('faq-template-id').value.trim(),
      stepId: $('faq-step-id').value.trim(),
      itemModel: $('faq-item-model').value.trim(),
      sourceHelpId: $('faq-help-id').value.trim(),
      status: isAdmin() && $('faq-publish-now')?.checked ? 'published' : 'draft'
    };
    if (!body.title || !body.symptom || !body.solution) { toast('请填写标题、现象和解决办法', 'error'); return; }
    try {
      const r = await api('POST', '/teaching/faqs', body);
      toast(r.message);
      $('faq-draft-modal').classList.add('hidden');
    } catch (e) { toast(e.message, 'error'); }
  }

  // ── 8. Resource Feedback Modal ─────────────────────────────────────────
  function openFeedbackModal(resourceId, title) {
    $('res-fb-id').value = resourceId;
    $('res-fb-title').textContent = '资料异常反馈：' + title;
    $('res-fb-desc').value = '';
    $('res-feedback-modal').classList.remove('hidden');
  }

  async function handleSubmitFeedback() {
    const id = $('res-fb-id').value;
    const issueType = $('res-fb-type').value;
    const description = $('res-fb-desc').value.trim();
    if (!description) { toast('请描述具体问题（如链接404、型号不符）', 'error'); return; }
    try {
      const r = await api('POST', '/teaching/resources/' + encodeURIComponent(id) + '/feedback', { issueType, description });
      toast(r.message);
      $('res-feedback-modal').classList.add('hidden');
    } catch (e) { toast(e.message, 'error'); }
  }

  // ── 9. Admin Tab: 「实验与资料管理」 ────────────────────────────────────
  async function loadAdminTeachingTab(sub) {
    if (sub) state.adminSubTab = sub;
    const host = $('admin-teaching-body');
    if (!host) return;
    try {
      const [templates, resources, sessions, faqs, feedback] = await Promise.all([
        api('GET', '/teaching/templates'),
        api('GET', '/teaching/resources?includeArchived=1'),
        api('GET', '/teaching/sessions'),
        api('GET', '/teaching/faqs'),
        api('GET', '/teaching/feedback')
      ]);
      state.templates = templates;
      state.resources = resources;
      state.sessions = sessions;
      state.adminFaqs = faqs;
      state.adminFeedback = feedback;

      const tabsBar = `<div class="filter-pills" style="margin-bottom:14px">
        <button class="filter-pill ${state.adminSubTab === 'templates' ? 'active' : ''}" onclick="TeachingUI.loadAdminTeachingTab('templates')">实验模板 (${templates.length})</button>
        <button class="filter-pill ${state.adminSubTab === 'resources' ? 'active' : ''}" onclick="TeachingUI.loadAdminTeachingTab('resources')">教学资料与手册 (${resources.length})</button>
        <button class="filter-pill ${state.adminSubTab === 'sessions' ? 'active' : ''}" onclick="TeachingUI.loadAdminTeachingTab('sessions')">实训场次 (${sessions.length})</button>
        <button class="filter-pill ${state.adminSubTab === 'faqs' ? 'active' : ''}" onclick="TeachingUI.loadAdminTeachingTab('faqs')">常见问题审核 (${faqs.filter(f => f.status === 'draft').length}待发/${faqs.length})</button>
        <button class="filter-pill ${state.adminSubTab === 'feedback' ? 'active' : ''}" onclick="TeachingUI.loadAdminTeachingTab('feedback')">资料失效反馈 (${feedback.filter(f => f.status === 'open').length}未处理)</button>
      </div>`;

      let body = '';
      if (state.adminSubTab === 'templates') {
        body = `<div style="margin-bottom:12px"><button class="btn btn-primary btn-sm" onclick="TeachingUI.openCreateTemplateModal()">+ 新建实验模板</button></div>
          <div class="table-wrap"><table><thead><tr><th>实验名称</th><th>课程</th><th>版本</th><th>状态</th><th>器材/步骤</th><th>操作</th></tr></thead><tbody>
          ${templates.map(t => `<tr>
            <td><strong>${esc(t.title)}</strong></td><td>${esc(t.course)}</td><td>v${t.version}</td>
            <td><span class="pill-mini ${t.status === 'published' ? 'pill-green' : t.status === 'draft' ? 'pill-amber' : 'pill-gray'}">${t.status === 'published' ? '已发布' : t.status === 'draft' ? '草稿' : '已下架'}</span></td>
            <td>${t.checklistCount}项 / ${t.stepCount}步</td>
            <td><div style="display:flex;gap:4px;flex-wrap:wrap">
              <button class="btn btn-outline btn-sm" onclick="TeachingUI.openTemplateDetail('${escJs(t.id)}')">预览</button>
              <button class="btn btn-outline btn-sm" onclick="TeachingUI.toggleTemplateStatus('${escJs(t.id)}','${t.status === 'published' ? 'archived' : 'published'}')">${t.status === 'published' ? '下架' : '发布'}</button>
              ${t.status === 'published' ? `<button class="btn btn-primary btn-sm" onclick="TeachingUI.openCreateSessionModal('${escJs(t.id)}')">开实训场次</button>` : ''}
            </div></td>
          </tr>`).join('')}</tbody></table></div>`;
      } else if (state.adminSubTab === 'resources') {
        body = `<div style="margin-bottom:12px"><button class="btn btn-primary btn-sm" onclick="TeachingUI.openCreateResourceModal()">+ 新增教学资料/产品手册</button></div>
          <div class="table-wrap"><table><thead><tr><th>标题</th><th>类型</th><th>厂家/型号</th><th>版本</th><th>可见范围</th><th>操作</th></tr></thead><tbody>
          ${resources.map(r => `<tr>
            <td><strong>${esc(r.title)}</strong>${r.brokenCount > 0 ? ` <span class="pill-mini pill-red">报障${r.brokenCount}</span>` : ''}</td>
            <td>${esc(RES_TYPE_LABEL[r.type] || r.type)}</td>
            <td>${esc([r.manufacturer, r.model].filter(Boolean).join(' / ') || '-')}</td>
            <td>${esc(r.versionDate || '-')}</td>
            <td>${r.scope === 'public' ? '公开' : r.scope === 'course' ? '课程：' + esc(r.scopeValue) : '场次限定'}</td>
            <td><div style="display:flex;gap:4px">
              ${r.url ? `<a class="btn btn-outline btn-sm" href="${escUrl(r.url)}" target="_blank">打开</a>` : ''}
              <button class="btn btn-danger btn-sm" onclick="TeachingUI.deleteResource('${escJs(r.id)}')">删除</button>
            </div></td>
          </tr>`).join('')}</tbody></table></div>`;
      } else if (state.adminSubTab === 'sessions') {
        body = `<div class="table-wrap"><table><thead><tr><th>实训场次</th><th>班级/地点</th><th>加入码</th><th>状态</th><th>参与/求助</th><th>操作</th></tr></thead><tbody>
          ${sessions.map(s => `<tr>
            <td><strong>${esc(s.title)}</strong><div style="font-size:11.5px;color:#64748b">模板快照 v${s.templateVersion}</div></td>
            <td>${esc(s.className)} · ${esc(s.labRoom)}</td>
            <td><code>${esc(s.joinCode)}</code></td>
            <td><span class="pill-mini ${s.status === 'active' ? 'pill-green' : s.status === 'ended' ? 'pill-gray' : 'pill-blue'}">${esc(s.status)}</span></td>
            <td>${s.enrollmentCount}人 / ${s.openHelpCount}待处理</td>
            <td><div style="display:flex;gap:4px">
              <button class="btn btn-outline btn-sm" onclick="TeachingUI.copyJoinLink('${escJs(s.joinCode)}')">复制链接</button>
              <button class="btn btn-primary btn-sm" onclick="switchPage('dispatch');TeachingUI.openTaDesk('${escJs(s.id)}')">助教台</button>
            </div></td>
          </tr>`).join('')}</tbody></table></div>`;
      } else if (state.adminSubTab === 'faqs') {
        body = faqs.length ? faqs.map(f => `<div class="incident-item ${f.status === 'draft' ? 'sev-medium' : 'st-resolved'}">
          <div class="incident-head">
            <strong>${esc(f.title)}</strong>
            <span class="pill-mini ${f.status === 'published' ? 'pill-green' : 'pill-amber'}">${f.status === 'published' ? '已发布挂载' : '草稿待审'}</span>
          </div>
          <div style="font-size:12.5px;color:#334155"><strong>现象：</strong>${esc(f.symptom)}<br><strong>解决：</strong>${esc(f.solution)}</div>
          <div class="incident-actions">
            ${f.status !== 'published' ? `<button class="btn btn-success btn-sm" onclick="TeachingUI.publishFaq('${escJs(f.id)}')">✓ 正式发布至步骤与器材页</button>` : ''}
          </div>
        </div>`).join('') : '<div class="empty-state"><p>暂无常见问题卡</p></div>';
      } else {
        body = feedback.length ? feedback.map(fb => `<div class="incident-item ${fb.status === 'open' ? 'sev-critical' : 'st-resolved'}">
          <div class="incident-head">
            <strong>${esc(fb.resource?.title || '已删除资料')}</strong>
            <div style="display:flex;gap:6px"><span class="pill-mini pill-amber">${esc(FB_TYPE_LABEL[fb.issueType] || fb.issueType)}</span><span class="pill-mini ${fb.status === 'open' ? 'pill-red' : 'pill-green'}">${fb.status === 'open' ? '待处理' : '已解决'}</span></div>
          </div>
          <div style="font-size:13px">${esc(fb.description)}</div>
          <div style="font-size:12px;color:#475569;margin-top:4px">受影响实验：${(fb.affectedTemplates || []).map(t => esc(t.title)).join('、') || '无'} · 受影响设备：${(fb.affectedItems || []).map(i => esc(i.name)).join('、') || '无'}</div>
          ${fb.status === 'open' ? `<div class="incident-actions"><button class="btn btn-primary btn-sm" onclick="TeachingUI.resolveFeedback('${escJs(fb.id)}')">标记已修复</button></div>` : ''}
        </div>`).join('') : '<div class="empty-state"><p>暂无资料失效反馈</p></div>';
      }
      host.innerHTML = tabsBar + body;
    } catch (e) { host.innerHTML = `<div style="color:#dc2626;padding:12px">${esc(e.message)}</div>`; }
  }

  async function toggleTemplateStatus(id, status) {
    try { await api('PUT', '/teaching/templates/' + encodeURIComponent(id) + '/status', { status }); toast('模板状态已更新'); await loadAdminTeachingTab(); }
    catch (e) { toast(e.message, 'error'); }
  }
  async function deleteResource(id) {
    if (!confirm('确认删除该教学资料？')) return;
    try { await api('DELETE', '/teaching/resources/' + encodeURIComponent(id)); toast('已删除'); await loadAdminTeachingTab(); }
    catch (e) { toast(e.message, 'error'); }
  }
  async function publishFaq(id) {
    try { await api('PUT', '/teaching/faqs/' + encodeURIComponent(id), { status: 'published' }); toast('常见问题已正式发布，下场学生可在对应步骤直接查到'); await loadAdminTeachingTab(); }
    catch (e) { toast(e.message, 'error'); }
  }
  async function resolveFeedback(id) {
    try { await api('PUT', '/teaching/feedback/' + encodeURIComponent(id), { status: 'resolved', resolutionNotes: '管理员已核实并更新链接/型号' }); toast('反馈已标记修复'); await loadAdminTeachingTab(); }
    catch (e) { toast(e.message, 'error'); }
  }

  function openCreateResourceModal() {
    $('new-res-title').value = ''; $('new-res-url').value = ''; $('new-res-summary').value = '';
    $('new-res-manufacturer').value = ''; $('new-res-model').value = ''; $('new-res-segment').value = '';
    const sel = $('new-res-item');
    sel.innerHTML = '<option value="">不限定设备</option>' + (root.allItems || []).map(i => `<option value="${esc(i.id)}">${esc(i.name)} (${esc(i.code)})</option>`).join('');
    $('create-resource-modal').classList.remove('hidden');
  }
  async function handleCreateResource() {
    const itemId = $('new-res-item').value;
    try {
      await api('POST', '/teaching/resources', {
        title: $('new-res-title').value.trim(),
        type: $('new-res-type').value,
        url: $('new-res-url').value.trim(),
        summary: $('new-res-summary').value.trim(),
        manufacturer: $('new-res-manufacturer').value.trim(),
        model: $('new-res-model').value.trim(),
        suggestedSegment: $('new-res-segment').value.trim(),
        scope: $('new-res-scope').value,
        versionDate: new Date().toISOString().slice(0, 10),
        linkedItemIds: itemId ? [itemId] : []
      });
      toast('教学资料已发布');
      $('create-resource-modal').classList.add('hidden');
      await loadAdminTeachingTab('resources');
    } catch (e) { toast(e.message, 'error'); }
  }

  function openCreateTemplateModal() {
    $('new-tpl-title').value = ''; $('new-tpl-course').value = '嵌入式与智能控制实验';
    $('new-tpl-prep').value = ''; $('new-tpl-step1').value = '';
    $('create-template-modal').classList.remove('hidden');
  }
  async function handleCreateTemplate() {
    const title = $('new-tpl-title').value.trim();
    const step1 = $('new-tpl-step1').value.trim() || '检查电源与接口接线，确认电压极性无误后上电测试。';
    if (!title) { toast('请填写实验名称', 'error'); return; }
    try {
      await api('POST', '/teaching/templates', {
        title,
        course: $('new-tpl-course').value.trim(),
        audience: $('new-tpl-audience').value.trim() || '电子/自动化本科生',
        durationMinutes: Number($('new-tpl-duration').value) || 90,
        prepNotes: $('new-tpl-prep').value.trim() || '请提前阅读对应型号手册',
        completionCriteria: '按步骤完成全部测试并通过助教确认',
        status: $('new-tpl-status').value,
        steps: [{ id: 'step-1', order: 1, title: '硬件接线与初始化验证', instruction: step1, expectedResult: '上电指示灯正常，输出参数在安全区间', commonErrors: '核对共地与3.3V上拉配置', resourceIds: [] }]
      });
      toast('实验模板已创建');
      $('create-template-modal').classList.add('hidden');
      await loadAdminTeachingTab('templates');
    } catch (e) { toast(e.message, 'error'); }
  }

  function openCreateSessionModal(templateId) {
    $('new-sess-tpl').value = templateId;
    $('new-sess-class').value = '26软件与自动化实训1班';
    $('new-sess-time').value = '本周四 14:00–16:30';
    $('new-sess-room').value = '15-234 实验室';
    $('create-session-modal').classList.remove('hidden');
  }
  async function handleCreateSession() {
    try {
      const r = await api('POST', '/teaching/sessions', {
        templateId: $('new-sess-tpl').value,
        className: $('new-sess-class').value.trim(),
        sessionTime: $('new-sess-time').value.trim(),
        labRoom: $('new-sess-room').value.trim()
      });
      toast('实训场次已创建，加入码：' + r.session.joinCode);
      $('create-session-modal').classList.add('hidden');
      await loadAdminTeachingTab('sessions');
    } catch (e) { toast(e.message, 'error'); }
  }

  // Contextual Help Jump into existing Help Modal sections
  function openHelpGuide(section) {
    if (typeof root.openHelp === 'function') root.openHelp();
    const map = { booking: 'help-sec-booking', 'my-rentals': 'help-sec-myrentals', return: 'help-sec-return', incident: 'help-sec-incident' };
    setTimeout(() => {
      const target = $(map[section] || 'help-content-user');
      if (target) {
        target.scrollIntoView({ behavior: 'smooth', block: 'center' });
        target.style.background = '#eef2ff';
        target.style.borderRadius = '8px';
        target.style.padding = '6px 8px';
        setTimeout(() => { target.style.background = ''; }, 2500);
      }
    }, 120);
  }

  root.TeachingUI = {
    loadDashboardTeachingWidget,
    loadItemTeachingBundle,
    loadExperimentsPage,
    openTemplateDetail,
    applyFromChecklist,
    consumeRentalContext,
    clearRentalContext,
    onAfterRentalSubmitted,
    openLinkedOrder,
    loadManualsPage,
    loadMyTrainingPage,
    openJoinModal,
    handleJoinSession,
    openSessionWorkspace,
    scrollToStep,
    toggleStepDone,
    submitSessionResult,
    openHelpModal,
    uploadTeachingPhoto,
    handleSubmitHelpRequest,
    confirmHelp,
    copyJoinLink,
    switchDispatchTab,
    openTaDesk,
    loadTaDesk,
    setTaSubTab,
    filterTaStep,
    toggleBatchSelect,
    selectRelatedGroup,
    claimHelp,
    openReplyModal,
    handleSubmitTaReply,
    escalateHelp,
    openSessionNoticeModal,
    handleSubmitSessionNotice,
    openFaqDraftFromHelp,
    handleSubmitFaqDraft,
    openFeedbackModal,
    handleSubmitFeedback,
    loadAdminTeachingTab,
    toggleTemplateStatus,
    deleteResource,
    publishFaq,
    resolveFeedback,
    openCreateResourceModal,
    handleCreateResource,
    openCreateTemplateModal,
    handleCreateTemplate,
    openCreateSessionModal,
    handleCreateSession,
    openHelpGuide,
    _selectedBatch: () => state.selectedBatchIds
  };
})(typeof window !== 'undefined' ? window : globalThis);

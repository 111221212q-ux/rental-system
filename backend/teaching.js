const crypto = require('node:crypto');
const { isEquipment } = require('./scheduling');

const RESOURCE_TYPES = new Set(['bilibili', 'webpage', 'pdf', 'image', 'sample', 'manual', 'guide']);
const RESOURCE_SCOPES = new Set(['public', 'course', 'session']);
const TEMPLATE_STATUSES = new Set(['draft', 'published', 'archived']);
const SESSION_STATUSES = new Set(['upcoming', 'active', 'ended']);
const HELP_CATEGORIES = new Set(['wiring', 'software', 'equipment', 'measurement', 'material', 'other']);
const FEEDBACK_TYPES = new Set(['broken_link', 'model_mismatch', 'outdated', 'other']);
const FAQ_STATUSES = new Set(['draft', 'published', 'archived']);

function parseJson(raw, fallback) {
  if (raw && typeof raw === 'object') return raw;
  try { return JSON.parse(raw || ''); } catch { return fallback; }
}

function safeUrl(val, label, required = false) {
  const s = typeof val === 'string' ? val.trim() : '';
  if (!s) {
    if (required) { const e = new Error(label + '不能为空'); e.status = 400; throw e; }
    return '';
  }
  if (s.startsWith('/uploads/')) return s;
  try {
    const u = new URL(s);
    if (!['http:', 'https:'].includes(u.protocol) || /["'<>\s]/.test(s)) throw new Error();
    return s;
  } catch {
    const e = new Error(label + '必须为有效的 HTTP/HTTPS 链接');
    e.status = 400;
    throw e;
  }
}

function registerTeachingRoutes(app, deps) {
  const { store, auth, admin, fail, text, find, recordAudit, expireRentals, clock, rentalDTO, incidentDTO } = deps;
  const isAdminUser = u => !!u && ['admin', 'superadmin'].includes(u.role);

  function optionalAuth(req, _res, next) {
    if (!req.headers.authorization?.startsWith('Bearer ')) return next();
    auth(req, _res, err => { if (err) req.user = null; next(); });
  }

  function isSessionTA(session, user) {
    if (!session || !user) return false;
    if (isAdminUser(user)) return true;
    const tas = parseJson(session.taIdsJson, []);
    return Array.isArray(tas) && tas.includes(user.id);
  }

  function isAnyTA(user) {
    if (!user) return false;
    if (isAdminUser(user)) return true;
    return store.all('training_sessions').some(s => parseJson(s.taIdsJson, []).includes(user.id));
  }

  function userEnrolledSessionIds(user) {
    if (!user) return new Set();
    return new Set(store.all('session_enrollments').filter(e => e.userId === user.id).map(e => e.sessionId));
  }

  function userEnrolledCourses(user) {
    if (!user) return new Set();
    const sids = userEnrolledSessionIds(user);
    const courses = new Set();
    for (const s of store.all('training_sessions')) {
      if (sids.has(s.id) && s.course) courses.add(s.course);
    }
    return courses;
  }

  function userTaCourses(user) {
    if (!user) return new Set();
    const courses = new Set();
    for (const s of store.all('training_sessions')) {
      if (isSessionTA(s, user) && s.course) courses.add(s.course);
    }
    return courses;
  }

  function canViewResource(resRow, user) {
    if (resRow.status !== 'active' && !isAdminUser(user)) return false;
    if (resRow.scope === 'public') return true;
    if (!user) return false;
    if (isAdminUser(user)) return true;
    if (resRow.scope === 'session') {
      const sess = store.get('training_sessions', resRow.scopeValue);
      if (sess && isSessionTA(sess, user)) return true;
      return userEnrolledSessionIds(user).has(resRow.scopeValue);
    }
    if (resRow.scope === 'course') {
      if (!resRow.scopeValue) return true;
      return userEnrolledCourses(user).has(resRow.scopeValue) || userTaCourses(user).has(resRow.scopeValue);
    }
    return true;
  }

  function resourceDTO(row) {
    return {
      ...row,
      tags: parseJson(row.tagsJson, []),
      linkedItemIds: parseJson(row.linkedItemIdsJson, []),
      linkedTemplateIds: parseJson(row.linkedTemplateIdsJson, [])
    };
  }

  function templateDTO(row) {
    return {
      ...row,
      checklist: parseJson(row.checklistJson, []),
      steps: parseJson(row.stepsJson, [])
    };
  }

  function sessionDTO(row, user) {
    const taIds = parseJson(row.taIdsJson, []);
    const groups = parseJson(row.groupsJson, []);
    const snapshot = parseJson(row.templateSnapshotJson, null);
    const enrollment = user ? store.all('session_enrollments').find(e => e.sessionId === row.id && e.userId === user.id) || null : null;
    const allHelps = store.all('help_requests').filter(h => h.sessionId === row.id);
    return {
      ...row,
      taIds,
      groups,
      templateSnapshot: snapshot,
      canManage: isSessionTA(row, user),
      enrolled: !!enrollment,
      myEnrollment: enrollment ? enrollmentDTO(enrollment) : null,
      openHelpCount: allHelps.filter(h => h.status !== 'resolved').length,
      enrollmentCount: store.all('session_enrollments').filter(e => e.sessionId === row.id).length
    };
  }

  function enrollmentDTO(row) {
    const u = store.get('users', row.userId);
    return {
      ...row,
      completedStepIds: parseJson(row.completedStepIdsJson, []),
      userName: u?.username || '',
      userNickname: u?.nickname || u?.username || ''
    };
  }

  function helpDTO(row, viewer, allSessionHelps = null) {
    const inc = row.incidentId ? store.get('incidents', row.incidentId) : null;
    const replies = parseJson(row.repliesJson, []);
    const waitMs = Math.max(0, clock() - Date.parse(row.firstRequestedAt || row.createdAt));
    let relatedIds = [];
    if (allSessionHelps) {
      relatedIds = allSessionHelps
        .filter(h => h.id !== row.id && h.status !== 'resolved' && h.stepId === row.stepId && h.category === row.category)
        .map(h => h.id);
    }
    return {
      ...row,
      replies,
      waitMinutes: Math.floor(waitMs / 60000),
      relatedIds,
      relatedCount: relatedIds.length,
      incident: inc ? (incidentDTO ? incidentDTO(inc, viewer || { role: 'user', id: '' }) : inc) : null
    };
  }

  // Hydrate checklist rows with live items, critical incidents, alternatives, and real linked rentals
  function hydrateChecklist(checklist, { templateId, sessionId = '', groupName = '', user = null }) {
    expireRentals();
    const itemsById = new Map(store.all('items').map(i => [i.id, i]));
    const itemsByCode = new Map(store.all('items').map(i => [String(i.code || '').toUpperCase(), i]));
    const openIncidents = store.all('incidents').filter(inc => inc.status !== 'resolved');
    const allLinks = store.all('experiment_rental_links').filter(l => {
      if (sessionId && l.sessionId === sessionId) return true;
      if (!sessionId && l.templateId === templateId) return true;
      return l.templateId === templateId && (!sessionId || !l.sessionId);
    });
    const myGroupUserIds = new Set();
    if (user) myGroupUserIds.add(user.id);
    if (sessionId && groupName) {
      for (const en of store.all('session_enrollments').filter(e => e.sessionId === sessionId && e.groupName === groupName)) {
        myGroupUserIds.add(en.userId);
      }
    }

    return (Array.isArray(checklist) ? checklist : []).map((entry, idx) => {
      const cid = entry.id || ('chk-' + (idx + 1));
      const item = (entry.itemId && itemsById.get(entry.itemId)) || (entry.code && itemsByCode.get(String(entry.code).toUpperCase())) || null;
      const itemOpenInc = item ? openIncidents.filter(inc => inc.itemId === item.id) : [];
      const hasCritical = itemOpenInc.some(inc => inc.severity === 'critical');

      // Find linked real rentals for this user/group and checklist row (or matching itemId within this template/session)
      const matchedRentals = [];
      for (const lnk of allLinks) {
        if (lnk.checklistItemId && lnk.checklistItemId !== cid && (!item || lnk.itemId !== item.id)) continue;
        if (!lnk.checklistItemId && (!item || lnk.itemId !== item.id)) continue;
        const r = store.get('rentals', lnk.rentalId);
        if (!r) continue;
        if (user && !isAdminUser(user) && !myGroupUserIds.has(r.userId)) continue;
        matchedRentals.push(rentalDTO(r));
      }
      matchedRentals.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
      const latestRental = matchedRentals[0] || null;

      // Determine unified order state: 未申请 / 待审核 / 已确认 / 需处理
      let orderState = 'unapplied';
      let orderStateLabel = '未申请';
      const issues = [];
      const suggestions = [];

      if (hasCritical) {
        issues.push('设备存在紧急维修工单（暂停推荐）');
        suggestions.push({ type: 'incident', label: '查看异常工单详情' });
      }
      if (item) {
        if (item.totalStock <= 0 || (!isEquipment(item) && item.availableStock < (entry.quantity || 1))) {
          issues.push(`当前可用库存不足（余 ${item.availableStock}/${item.totalStock}）`);
          if (isEquipment(item)) suggestions.push({ type: 'slots', label: '查看其他空闲时段', itemId: item.id });
        }
        if (item.requireApproval) {
          suggestions.push({ type: 'guide', label: '查看使用与审批要求', itemId: item.id });
        }
      } else if (entry.kind !== 'consumable') {
        issues.push('尚未绑定在库设备');
      }

      const altItems = (Array.isArray(entry.altItemIds) ? entry.altItemIds : [])
        .map(aid => itemsById.get(aid))
        .filter(Boolean)
        .map(ai => ({ id: ai.id, name: ai.name, code: ai.code, availableStock: ai.availableStock, totalStock: ai.totalStock, category: ai.category }));
      if (altItems.length && issues.length) {
        suggestions.push({ type: 'alternative', label: '查看教师确认的替代型号', altItems });
      }

      if (latestRental) {
        const isOverdue = latestRental.bookingMode !== 'timeslot' && latestRental.status === 'active' && Date.parse(latestRental.endDate) < clock();
        if (latestRental.status === 'pending') {
          orderState = 'pending'; orderStateLabel = '待审核';
        } else if (['approved', 'active', 'returned'].includes(latestRental.status) && !isOverdue && !hasCritical) {
          orderState = 'confirmed';
          orderStateLabel = latestRental.status === 'returned' ? '已确认（已完成）' : latestRental.status === 'active' ? '已确认（使用中）' : '已确认';
        } else {
          orderState = 'attention'; orderStateLabel = '需处理';
          if (latestRental.status === 'rejected') issues.push('原申请已拒绝：' + (latestRental.adminNotes || '请重新调整后申请'));
          if (latestRental.status === 'cancelled') issues.push('原申请已取消，需重新申请');
          if (isOverdue) issues.push('借用已逾期，请及时归还');
          if (hasCritical) issues.push('预约关联设备出现紧急报修，请关注调度通知或更换替代设备');
        }
      } else if (issues.length && entry.kind === 'required') {
        orderState = 'attention'; orderStateLabel = '需处理';
      }

      return {
        ...entry,
        id: cid,
        bookingMode: item ? (isEquipment(item) ? 'timeslot' : 'daily') : (entry.kind === 'station' ? 'timeslot' : 'daily'),
        item: item ? {
          id: item.id, name: item.name, code: item.code, category: item.category,
          availableStock: item.availableStock, totalStock: item.totalStock,
          status: item.status, requireApproval: item.requireApproval, image: item.image
        } : null,
        openIncidentCount: itemOpenInc.length,
        hasCriticalIncident: hasCritical,
        altItems,
        orderState,
        orderStateLabel,
        latestRental,
        rentals: matchedRentals,
        issues,
        suggestions
      };
    });
  }

  function hydrateSteps(steps, templateId, user) {
    const resMap = new Map(store.all('learning_resources').filter(r => canViewResource(r, user)).map(r => [r.id, resourceDTO(r)]));
    const faqs = store.all('faq_cards').filter(f => f.status === 'published' && f.templateId === templateId);
    return (Array.isArray(steps) ? steps : []).map((st, idx) => {
      const sid = st.id || ('step-' + (idx + 1));
      const rids = Array.isArray(st.resourceIds) ? st.resourceIds : [];
      return {
        ...st,
        id: sid,
        order: st.order || (idx + 1),
        resources: rids.map(rid => resMap.get(rid)).filter(Boolean),
        faqs: faqs.filter(f => !f.stepId || f.stepId === sid)
      };
    });
  }

  // ── 1. Resources & Manuals ──────────────────────────────────────────────
  app.get('/api/teaching/resources', optionalAuth, (req, res) => {
    const q = String(req.query.q || '').trim().toLowerCase();
    const type = String(req.query.type || '').trim();
    const itemId = String(req.query.itemId || '').trim();
    const templateId = String(req.query.templateId || '').trim();
    const includeArchived = req.query.includeArchived === '1' && isAdminUser(req.user);
    const rows = store.all('learning_resources').filter(r => {
      if (!includeArchived && !canViewResource(r, req.user)) return false;
      if (type && r.type !== type) return false;
      const dto = resourceDTO(r);
      if (itemId && !dto.linkedItemIds.includes(itemId)) return false;
      if (templateId && !dto.linkedTemplateIds.includes(templateId)) return false;
      if (q) {
        const hay = `${r.title} ${r.summary} ${r.purpose} ${r.manufacturer} ${r.model} ${r.applicableRange} ${r.tagsJson}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    }).map(resourceDTO);
    res.json(rows);
  });

  app.post('/api/teaching/resources', auth, admin, (req, res) => {
    const title = text(req.body.title, '资料标题', 200, true);
    const type = RESOURCE_TYPES.has(req.body.type) ? req.body.type : fail(400, '资料类型无效');
    const url = safeUrl(req.body.url, '资料链接', false);
    const scope = RESOURCE_SCOPES.has(req.body.scope) ? req.body.scope : 'public';
    const row = store.insert('learning_resources', {
      title,
      type,
      url,
      summary: text(req.body.summary, '简介', 1000),
      purpose: text(req.body.purpose, '用途', 200),
      suggestedSegment: text(req.body.suggestedSegment, '建议观看片段', 120),
      manufacturer: text(req.body.manufacturer, '厂家', 120),
      model: text(req.body.model, '型号', 120),
      versionDate: text(req.body.versionDate, '版本/更新时间', 60),
      source: text(req.body.source, '来源', 120),
      scope,
      scopeValue: text(req.body.scopeValue, '可见范围目标', 120),
      applicableRange: text(req.body.applicableRange, '适用范围', 200),
      tagsJson: JSON.stringify(Array.isArray(req.body.tags) ? req.body.tags.map(t => String(t).trim()).filter(Boolean).slice(0, 12) : []),
      linkedItemIdsJson: JSON.stringify(Array.isArray(req.body.linkedItemIds) ? req.body.linkedItemIds.filter(Boolean) : []),
      linkedTemplateIdsJson: JSON.stringify(Array.isArray(req.body.linkedTemplateIds) ? req.body.linkedTemplateIds.filter(Boolean) : []),
      status: 'active',
      authorId: req.user.id
    });
    recordAudit({ actor: req.user, action: 'resource_publish', target: title, detail: `发布教学资料（${type} / 范围：${scope}）` });
    res.status(201).json({ message: '教学资料已发布', resource: resourceDTO(row) });
  });

  app.put('/api/teaching/resources/:id', auth, admin, (req, res) => {
    const cur = find('learning_resources', req.params.id, '教学资料不存在');
    const changes = {};
    if (req.body.title !== undefined) changes.title = text(req.body.title, '资料标题', 200, true);
    if (req.body.type !== undefined) changes.type = RESOURCE_TYPES.has(req.body.type) ? req.body.type : fail(400, '资料类型无效');
    if (req.body.url !== undefined) changes.url = safeUrl(req.body.url, '资料链接', false);
    for (const [k, max] of [['summary', 1000], ['purpose', 200], ['suggestedSegment', 120], ['manufacturer', 120], ['model', 120], ['versionDate', 60], ['source', 120], ['scopeValue', 120], ['applicableRange', 200]]) {
      if (req.body[k] !== undefined) changes[k] = text(req.body[k], k, max);
    }
    if (req.body.scope !== undefined) changes.scope = RESOURCE_SCOPES.has(req.body.scope) ? req.body.scope : fail(400, '可见范围无效');
    if (req.body.status !== undefined) changes.status = ['active', 'archived'].includes(req.body.status) ? req.body.status : fail(400, '状态无效');
    if (Array.isArray(req.body.tags)) changes.tagsJson = JSON.stringify(req.body.tags.map(t => String(t).trim()).filter(Boolean).slice(0, 12));
    if (Array.isArray(req.body.linkedItemIds)) changes.linkedItemIdsJson = JSON.stringify(req.body.linkedItemIds.filter(Boolean));
    if (Array.isArray(req.body.linkedTemplateIds)) changes.linkedTemplateIdsJson = JSON.stringify(req.body.linkedTemplateIds.filter(Boolean));
    const updated = store.update('learning_resources', cur.id, changes);
    recordAudit({ actor: req.user, action: 'resource_update', target: updated.title, detail: '更新教学资料（已同步至全部关联实验与设备）' });
    res.json({ message: '教学资料已更新', resource: resourceDTO(updated) });
  });

  app.delete('/api/teaching/resources/:id', auth, admin, (req, res) => {
    const cur = find('learning_resources', req.params.id, '教学资料不存在');
    store.remove('learning_resources', cur.id);
    recordAudit({ actor: req.user, action: 'resource_delete', level: 'warn', target: cur.title, detail: '删除教学资料' });
    res.json({ message: '教学资料已删除' });
  });

  app.post('/api/teaching/resources/:id/feedback', auth, (req, res) => {
    const r = find('learning_resources', req.params.id, '教学资料不存在');
    if (!canViewResource(r, req.user)) fail(403, '无权访问或反馈该教学资料');
    const issueType = FEEDBACK_TYPES.has(req.body.issueType) ? req.body.issueType : 'broken_link';
    const description = text(req.body.description, '反馈说明', 500, true);
    const fb = store.transaction(() => {
      if (issueType === 'broken_link') store.update('learning_resources', r.id, { brokenCount: (r.brokenCount || 0) + 1 });
      return store.insert('resource_feedback', {
        resourceId: r.id, reporterId: req.user.id, reporterName: req.user.nickname || req.user.username,
        issueType, description, status: 'open'
      });
    });
    recordAudit({ actor: req.user, action: 'resource_feedback', level: 'warn', target: r.title, detail: `[${issueType}] ${description}` });
    res.status(201).json({ message: '已提交资料异常反馈，管理员将尽快处理', feedback: fb });
  });

  app.get('/api/teaching/feedback', auth, admin, (_req, res) => {
    const resMap = new Map(store.all('learning_resources').map(r => [r.id, resourceDTO(r)]));
    const itemsMap = new Map(store.all('items').map(i => [i.id, i]));
    const tplList = store.all('experiment_templates').map(templateDTO);
    const rows = store.all('resource_feedback').map(fb => {
      const resource = resMap.get(fb.resourceId) || null;
      const affectedItems = resource ? resource.linkedItemIds.map(id => itemsMap.get(id)).filter(Boolean).map(i => ({ id: i.id, name: i.name, code: i.code })) : [];
      const affectedTemplates = resource ? tplList.filter(t =>
        resource.linkedTemplateIds.includes(t.id) || t.steps.some(s => (s.resourceIds || []).includes(resource.id))
      ).map(t => ({ id: t.id, title: t.title, course: t.course })) : [];
      return { ...fb, resource, affectedItems, affectedTemplates };
    });
    res.json(rows);
  });

  app.put('/api/teaching/feedback/:id', auth, admin, (req, res) => {
    const fb = find('resource_feedback', req.params.id, '反馈记录不存在');
    const status = ['open', 'resolved'].includes(req.body.status) ? req.body.status : 'resolved';
    const resolutionNotes = text(req.body.resolutionNotes, '处理说明', 500);
    const updated = store.transaction(() => {
      if (status === 'resolved' && fb.issueType === 'broken_link') {
        const r = store.get('learning_resources', fb.resourceId);
        if (r && r.brokenCount > 0) store.update('learning_resources', r.id, { brokenCount: Math.max(0, r.brokenCount - 1) });
      }
      return store.update('resource_feedback', fb.id, { status, resolutionNotes, handlerId: req.user.id });
    });
    recordAudit({ actor: req.user, action: 'resource_feedback_resolve', target: fb.resourceId, detail: `反馈处理：${status} ${resolutionNotes}` });
    res.json({ message: '反馈状态已更新', feedback: updated });
  });

  // Equipment Detail Bundle: model-matched manuals first, guides, applicable experiments, and FAQs
  app.get('/api/teaching/items/:itemId/bundle', optionalAuth, (req, res) => {
    const item = find('items', req.params.itemId, '物品不存在');
    const nameLower = (item.name || '').toLowerCase();
    const codeLower = (item.code || '').toLowerCase();
    const allRes = store.all('learning_resources').filter(r => canViewResource(r, req.user)).map(resourceDTO);

    const matchedResources = allRes.filter(r => {
      if (r.linkedItemIds.includes(item.id)) return true;
      const model = (r.model || '').toLowerCase();
      return model && (nameLower.includes(model) || codeLower.includes(model));
    }).sort((a, b) => {
      const score = r => {
        const m = (r.model || '').toLowerCase();
        const exactModel = m && (nameLower.includes(m) || codeLower.includes(m)) ? 10 : 0;
        const isManual = r.type === 'manual' ? 6 : r.type === 'guide' ? 4 : r.type === 'bilibili' ? 2 : 1;
        return exactModel + isManual;
      };
      return score(b) - score(a);
    });

    const templates = store.all('experiment_templates')
      .filter(t => t.status === 'published')
      .map(templateDTO)
      .filter(t => t.checklist.some(c => c.itemId === item.id || (Array.isArray(c.altItemIds) && c.altItemIds.includes(item.id))))
      .map(t => ({ id: t.id, title: t.title, course: t.course, durationMinutes: t.durationMinutes, audience: t.audience }));

    const faqs = store.all('faq_cards')
      .filter(f => f.status === 'published' && (f.itemId === item.id || (f.itemModel && nameLower.includes(f.itemModel.toLowerCase()))));

    res.json({ item: { id: item.id, name: item.name, code: item.code, category: item.category }, resources: matchedResources, templates, faqs });
  });

  // ── 2. Experiment Templates ─────────────────────────────────────────────
  app.get('/api/teaching/templates', optionalAuth, (req, res) => {
    const q = String(req.query.q || '').trim().toLowerCase();
    const course = String(req.query.course || '').trim();
    const status = String(req.query.status || '').trim();
    const isAdmin = isAdminUser(req.user);
    const list = store.all('experiment_templates').filter(t => {
      if (!isAdmin && t.status !== 'published') return false;
      if (status && t.status !== status) return false;
      if (course && t.course !== course) return false;
      if (q && !`${t.title} ${t.course} ${t.audience} ${t.prepNotes} ${t.checklistJson} ${t.stepsJson}`.toLowerCase().includes(q)) return false;
      return true;
    }).map(t => {
      const dto = templateDTO(t);
      return {
        ...dto,
        stepCount: dto.steps.length,
        checklistCount: dto.checklist.length
      };
    });
    res.json(list);
  });

  app.get('/api/teaching/templates/:id', optionalAuth, (req, res) => {
    const row = find('experiment_templates', req.params.id, '实验模板不存在');
    if (row.status !== 'published' && !isAdminUser(req.user)) fail(403, '该实验模板尚未发布');
    const dto = templateDTO(row);
    const sessionId = String(req.query.sessionId || '');
    const groupName = String(req.query.groupName || '');
    res.json({
      ...dto,
      checklist: hydrateChecklist(dto.checklist, { templateId: dto.id, sessionId, groupName, user: req.user }),
      steps: hydrateSteps(dto.steps, dto.id, req.user)
    });
  });

  function sanitizeChecklist(raw) {
    if (!Array.isArray(raw)) return [];
    return raw.slice(0, 40).map((c, i) => ({
      id: text(c.id, '清单ID', 60) || ('chk-' + (i + 1)),
      kind: ['required', 'optional', 'consumable', 'station'].includes(c.kind) ? c.kind : 'required',
      itemId: text(c.itemId, '关联设备', 100),
      code: text(c.code, '编码', 50),
      model: text(c.model, '型号', 120),
      name: text(c.name, '器材名称', 150, true),
      quantity: Math.max(1, Number.parseInt(c.quantity, 10) || 1),
      location: text(c.location, '地点', 100) || '15-234 实验室',
      altItemIds: Array.isArray(c.altItemIds) ? c.altItemIds.filter(Boolean) : [],
      notes: text(c.notes, '备注', 300)
    }));
  }

  function sanitizeSteps(raw) {
    if (!Array.isArray(raw)) return [];
    return raw.slice(0, 30).map((s, i) => ({
      id: text(s.id, '步骤ID', 60) || ('step-' + (i + 1)),
      order: i + 1,
      title: text(s.title, '步骤标题', 150, true),
      instruction: text(s.instruction, '操作说明', 2000, true),
      expectedResult: text(s.expectedResult, '预期结果', 1000),
      commonErrors: text(s.commonErrors, '常见错误', 1000),
      imageUrl: safeUrl(s.imageUrl, '步骤示意图', false),
      resourceIds: Array.isArray(s.resourceIds) ? s.resourceIds.filter(Boolean) : []
    }));
  }

  app.post('/api/teaching/templates', auth, admin, (req, res) => {
    const title = text(req.body.title, '实验名称', 200, true);
    const status = TEMPLATE_STATUSES.has(req.body.status) ? req.body.status : 'draft';
    const row = store.insert('experiment_templates', {
      title,
      course: text(req.body.course, '课程', 120),
      audience: text(req.body.audience, '适用人群', 120),
      durationMinutes: Math.min(Math.max(Number.parseInt(req.body.durationMinutes, 10) || 90, 10), 600),
      status,
      version: 1,
      prepNotes: text(req.body.prepNotes, '课前准备', 2000),
      completionCriteria: text(req.body.completionCriteria, '完成标准', 1000),
      checklistJson: JSON.stringify(sanitizeChecklist(req.body.checklist)),
      stepsJson: JSON.stringify(sanitizeSteps(req.body.steps)),
      authorId: req.user.id,
      authorName: req.user.nickname || req.user.username
    });
    recordAudit({ actor: req.user, action: 'template_create', target: title, detail: `创建实验模板（状态：${status}，v1）` });
    res.status(201).json({ message: '实验模板已创建', template: templateDTO(row) });
  });

  app.put('/api/teaching/templates/:id', auth, admin, (req, res) => {
    const cur = find('experiment_templates', req.params.id, '实验模板不存在');
    const changes = {};
    if (req.body.title !== undefined) changes.title = text(req.body.title, '实验名称', 200, true);
    if (req.body.course !== undefined) changes.course = text(req.body.course, '课程', 120);
    if (req.body.audience !== undefined) changes.audience = text(req.body.audience, '适用人群', 120);
    if (req.body.durationMinutes !== undefined) changes.durationMinutes = Math.min(Math.max(Number.parseInt(req.body.durationMinutes, 10) || 90, 10), 600);
    if (req.body.prepNotes !== undefined) changes.prepNotes = text(req.body.prepNotes, '课前准备', 2000);
    if (req.body.completionCriteria !== undefined) changes.completionCriteria = text(req.body.completionCriteria, '完成标准', 1000);
    if (req.body.checklist !== undefined) changes.checklistJson = JSON.stringify(sanitizeChecklist(req.body.checklist));
    if (req.body.steps !== undefined) changes.stepsJson = JSON.stringify(sanitizeSteps(req.body.steps));
    if (req.body.status !== undefined) {
      if (!TEMPLATE_STATUSES.has(req.body.status)) fail(400, '模板状态无效');
      changes.status = req.body.status;
    }
    // Bump version whenever editing a published template so active sessions retain their original snapshot
    if (cur.status === 'published' || changes.status === 'published') {
      changes.version = (cur.version || 1) + 1;
    }
    const updated = store.update('experiment_templates', cur.id, changes);
    recordAudit({ actor: req.user, action: 'template_update', target: updated.title, detail: `更新实验模板至 v${updated.version}（进行中场次继续沿用开课快照）` });
    res.json({ message: '实验模板已更新', template: templateDTO(updated) });
  });

  app.put('/api/teaching/templates/:id/status', auth, admin, (req, res) => {
    const cur = find('experiment_templates', req.params.id, '实验模板不存在');
    const status = TEMPLATE_STATUSES.has(req.body.status) ? req.body.status : fail(400, '模板状态无效');
    const updated = store.update('experiment_templates', cur.id, { status });
    recordAudit({ actor: req.user, action: 'template_status', target: updated.title, detail: `模板状态变更为 ${status}` });
    res.json({ message: '模板状态已更新', template: templateDTO(updated) });
  });

  // ── 3. Training Sessions, Enrollments & Live Notices ────────────────────
  app.get('/api/teaching/sessions', auth, (req, res) => {
    const enrolledIds = userEnrolledSessionIds(req.user);
    const isAdmin = isAdminUser(req.user);
    const mineOnly = req.query.mine === '1';
    const rows = store.all('training_sessions').filter(s => {
      const canManage = isSessionTA(s, req.user);
      if (mineOnly) return enrolledIds.has(s.id) || canManage;
      if (isAdmin || canManage || enrolledIds.has(s.id)) return true;
      return s.status !== 'ended';
    }).map(s => sessionDTO(s, req.user));
    res.json(rows);
  });

  app.post('/api/teaching/sessions', auth, (req, res) => {
    if (!isAnyTA(req.user)) fail(403, '需要教师或助教权限');
    const tpl = find('experiment_templates', text(req.body.templateId, '实验模板', 100, true), '实验模板不存在');
    if (tpl.status !== 'published') fail(400, '只能从已发布的实验模板创建实训场次');
    const tplDto = templateDTO(tpl);
    const title = text(req.body.title, '场次名称', 200) || `${tpl.title}（${text(req.body.className, '班级', 80) || '实训班'}）`;
    const groups = Array.isArray(req.body.groups) && req.body.groups.length
      ? req.body.groups.slice(0, 30).map((g, i) => ({
          name: text(g.name, '小组名', 60) || `第 ${i + 1} 组`,
          tableNo: text(g.tableNo, '桌号', 40) || `A0${i + 1}`,
          seatHint: text(g.seatHint, '工位说明', 100)
        }))
      : [
          { name: 'A组', tableNo: '15-234-01号桌', seatHint: '靠窗示波器工位' },
          { name: 'B组', tableNo: '15-234-02号桌', seatHint: '中间电源调试工位' },
          { name: 'C组', tableNo: '15-234-03号桌', seatHint: '3D打印与焊台工位' }
        ];
    const taIds = Array.isArray(req.body.taIds) ? [...new Set(req.body.taIds.filter(Boolean))] : [req.user.id];
    const joinCode = 'LAB' + crypto.randomBytes(3).toString('hex').toUpperCase();
    const row = store.insert('training_sessions', {
      templateId: tpl.id,
      templateVersion: tpl.version || 1,
      templateSnapshotJson: JSON.stringify(tplDto),
      title,
      course: text(req.body.course, '课程', 120) || tpl.course,
      className: text(req.body.className, '班级', 120) || '26软件与自动化实训班',
      sessionTime: text(req.body.sessionTime, '上课时间', 120) || '本周四 14:00–16:30',
      labRoom: text(req.body.labRoom, '实验室', 80) || '15-234 实验室',
      instructorId: req.user.id,
      instructorName: text(req.body.instructorName, '负责人', 80) || req.user.nickname || req.user.username,
      taIdsJson: JSON.stringify(taIds),
      groupsJson: JSON.stringify(groups),
      joinCode,
      status: SESSION_STATUSES.has(req.body.status) ? req.body.status : 'active',
      requiresSubmission: req.body.requiresSubmission === undefined ? true : Boolean(req.body.requiresSubmission)
    });
    recordAudit({ actor: req.user, action: 'session_create', target: title, detail: `从模板 v${tpl.version} 创建实训场次（加入码：${joinCode}）` });
    res.status(201).json({ message: '实训场次已创建', session: sessionDTO(row, req.user) });
  });

  app.put('/api/teaching/sessions/:id', auth, (req, res) => {
    const sess = find('training_sessions', req.params.id, '实训场次不存在');
    if (!isSessionTA(sess, req.user)) fail(403, '无权管理此实训场次');
    const changes = {};
    if (req.body.status !== undefined) {
      if (!SESSION_STATUSES.has(req.body.status)) fail(400, '场次状态无效');
      changes.status = req.body.status;
    }
    if (req.body.title !== undefined) changes.title = text(req.body.title, '场次名称', 200, true);
    if (req.body.sessionTime !== undefined) changes.sessionTime = text(req.body.sessionTime, '上课时间', 120);
    if (req.body.labRoom !== undefined) changes.labRoom = text(req.body.labRoom, '实验室', 80);
    if (Array.isArray(req.body.taIds) && isAdminUser(req.user)) changes.taIdsJson = JSON.stringify([...new Set(req.body.taIds.filter(Boolean))]);
    if (Array.isArray(req.body.groups)) changes.groupsJson = JSON.stringify(req.body.groups);
    if (req.body.requiresSubmission !== undefined) changes.requiresSubmission = Boolean(req.body.requiresSubmission);
    const updated = store.update('training_sessions', sess.id, changes);
    recordAudit({ actor: req.user, action: 'session_update', target: updated.title, detail: `更新实训场次状态：${updated.status}` });
    res.json({ message: '场次已更新', session: sessionDTO(updated, req.user) });
  });

  app.post('/api/teaching/sessions/join', auth, (req, res) => {
    const joinCode = text(req.body.joinCode, '加入码', 40).toUpperCase();
    const sessionId = text(req.body.sessionId, '场次ID', 100);
    const sess = joinCode ? store.find('training_sessions', 'joinCode', joinCode) : (sessionId ? store.get('training_sessions', sessionId) : null);
    if (!sess) fail(404, '未找到对应实训场次，请核对加入链接或加入码');
    const groups = parseJson(sess.groupsJson, []);
    const groupName = text(req.body.groupName, '小组名称', 60) || (groups[0]?.name || 'A组');
    const matchedGroup = groups.find(g => g.name === groupName);
    const tableNo = text(req.body.tableNo, '桌号', 40) || matchedGroup?.tableNo || '15-234-01号桌';
    const snapshot = parseJson(sess.templateSnapshotJson, {});
    const firstStepId = snapshot.steps?.[0]?.id || 'step-1';

    const existing = store.all('session_enrollments').find(e => e.sessionId === sess.id && e.userId === req.user.id);
    if (!existing && sess.status === 'ended' && !isSessionTA(sess, req.user)) {
      fail(400, '该实训场次已结束，无法新加入');
    }
    const enrollment = existing
      ? store.update('session_enrollments', existing.id, { groupName: existing.groupName || groupName, tableNo })
      : store.insert('session_enrollments', {
          sessionId: sess.id, userId: req.user.id, groupName, tableNo,
          completedStepIdsJson: '[]', currentStepId: firstStepId, submissionStatus: 'none'
        });
    recordAudit({ actor: req.user, action: 'session_join', target: sess.title, detail: `加入场次：${groupName}（${tableNo}）` });
    res.json({ message: '已加入实训场次', session: sessionDTO(sess, req.user), enrollment: enrollmentDTO(enrollment) });
  });

  app.get('/api/teaching/sessions/:id/workspace', auth, (req, res) => {
    const sess = find('training_sessions', req.params.id, '实训场次不存在');
    const enrollment = store.all('session_enrollments').find(e => e.sessionId === sess.id && e.userId === req.user.id) || null;
    const canManage = isSessionTA(sess, req.user);
    if (!enrollment && !canManage) fail(403, '请先确认小组与桌号加入本场实训');

    const snapshot = parseJson(sess.templateSnapshotJson, {});
    const groupName = enrollment?.groupName || '';
    const hydratedChecklist = hydrateChecklist(snapshot.checklist || [], {
      templateId: sess.templateId || snapshot.id || '',
      sessionId: sess.id,
      groupName,
      user: req.user
    });
    const hydratedSteps = hydrateSteps(snapshot.steps || [], sess.templateId || snapshot.id || '', req.user);
    const notices = store.all('session_notices').filter(n => n.sessionId === sess.id);
    const sessionHelps = store.all('help_requests').filter(h => h.sessionId === sess.id);
    const visibleHelps = canManage
      ? sessionHelps
      : sessionHelps.filter(h => h.requesterId === req.user.id || (groupName && h.groupName === groupName));
    const enrollments = canManage
      ? store.all('session_enrollments').filter(e => e.sessionId === sess.id).map(enrollmentDTO)
      : [];

    res.json({
      session: sessionDTO(sess, req.user),
      template: { ...snapshot, checklist: hydratedChecklist, steps: hydratedSteps },
      enrollment: enrollment ? enrollmentDTO(enrollment) : null,
      notices,
      helpRequests: visibleHelps.map(h => helpDTO(h, req.user, canManage ? sessionHelps : null)),
      enrollments
    });
  });

  app.put('/api/teaching/sessions/:id/progress', auth, (req, res) => {
    const sess = find('training_sessions', req.params.id, '实训场次不存在');
    const en = store.all('session_enrollments').find(e => e.sessionId === sess.id && e.userId === req.user.id);
    if (!en) fail(403, '请先加入本场实训');
    const changes = {};
    if (req.body.groupName !== undefined) {
      const nextGroup = text(req.body.groupName, '小组名称', 60, true);
      if (nextGroup !== en.groupName && !isSessionTA(sess, req.user)) {
        fail(403, '已确认分组后不可自行切换至其他小组，请联系本场助教调整');
      }
      changes.groupName = nextGroup;
    }
    if (req.body.tableNo !== undefined) changes.tableNo = text(req.body.tableNo, '桌号', 40, true);
    if (Array.isArray(req.body.completedStepIds)) changes.completedStepIdsJson = JSON.stringify([...new Set(req.body.completedStepIds.map(String))]);
    if (req.body.currentStepId !== undefined) changes.currentStepId = text(req.body.currentStepId, '当前步骤', 60);
    if (req.body.submissionText !== undefined) {
      const sub = text(req.body.submissionText, '实验结果提交', 2000, true);
      changes.submissionText = sub;
      changes.submissionStatus = 'submitted';
      recordAudit({ actor: req.user, action: 'session_submit_result', target: sess.title, detail: `${en.groupName} 提交实验结果` });
    }
    const updated = store.update('session_enrollments', en.id, changes);
    res.json({ message: changes.submissionStatus === 'submitted' ? '实验结果已提交' : '实验进度已保存', enrollment: enrollmentDTO(updated) });
  });

  app.put('/api/teaching/sessions/:id/enrollments/:enrollmentId/review', auth, (req, res) => {
    const sess = find('training_sessions', req.params.id, '实训场次不存在');
    if (!isSessionTA(sess, req.user)) fail(403, '仅本场助教或教师可审阅实验结果');
    const en = find('session_enrollments', req.params.enrollmentId, '参训记录不存在');
    if (en.sessionId !== sess.id) fail(400, '参训记录与场次不匹配');
    const status = ['confirmed', 'needs_revision'].includes(req.body.submissionStatus) ? req.body.submissionStatus : fail(400, '审阅状态无效');
    const feedback = text(req.body.submissionFeedback, '审阅反馈', 500);
    const updated = store.update('session_enrollments', en.id, { submissionStatus: status, submissionFeedback: feedback });
    recordAudit({ actor: req.user, action: 'session_review_result', target: `${sess.title} / ${en.groupName}`, detail: `结果审阅：${status} ${feedback}` });
    res.json({ message: '实验结果审阅已保存', enrollment: enrollmentDTO(updated) });
  });

  app.post('/api/teaching/sessions/:id/notices', auth, (req, res) => {
    const sess = find('training_sessions', req.params.id, '实训场次不存在');
    if (!isSessionTA(sess, req.user)) fail(403, '仅本场助教或教师可发布实训提醒');
    const title = text(req.body.title, '提醒标题', 200, true);
    const content = text(req.body.content, '提醒内容', 1000, true);
    const row = store.insert('session_notices', {
      sessionId: sess.id, title, content,
      stepId: text(req.body.stepId, '关联步骤', 60),
      resourceId: text(req.body.resourceId, '关联资料', 100),
      authorId: req.user.id,
      authorName: req.user.nickname || req.user.username
    });
    recordAudit({ actor: req.user, action: 'session_notice', target: sess.title, detail: `发布场次修正提醒：${title}` });
    res.status(201).json({ message: '场次提醒已推送', notice: row });
  });

  // Personalized overview for Home Dashboard & My Training
  app.get('/api/teaching/my-overview', auth, (req, res) => {
    const myEnrollments = store.all('session_enrollments').filter(e => e.userId === req.user.id);
    const activeTasks = [];
    for (const en of myEnrollments) {
      const sess = store.get('training_sessions', en.sessionId);
      if (!sess) continue;
      const snapshot = parseJson(sess.templateSnapshotJson, {});
      const steps = Array.isArray(snapshot.steps) ? snapshot.steps : [];
      const done = new Set(parseJson(en.completedStepIdsJson, []));
      const nextStep = steps.find(s => !done.has(s.id)) || steps[steps.length - 1] || null;
      const myHelps = store.all('help_requests').filter(h => h.sessionId === sess.id && (h.requesterId === req.user.id || (en.groupName && h.groupName === en.groupName)));
      const awaitingConfirm = myHelps.filter(h => h.status === 'answered');
      activeTasks.push({
        session: sessionDTO(sess, req.user),
        enrollment: enrollmentDTO(en),
        totalSteps: steps.length,
        completedSteps: done.size,
        nextStep: nextStep ? { id: nextStep.id, order: nextStep.order, title: nextStep.title } : null,
        awaitingConfirmCount: awaitingConfirm.length,
        pendingHelpCount: myHelps.filter(h => h.status === 'pending' || h.status === 'claimed').length
      });
    }
    const taSessions = store.all('training_sessions')
      .filter(s => isSessionTA(s, req.user))
      .map(s => sessionDTO(s, req.user));
    res.json({
      activeTasks,
      taSessions,
      totalAwaitingConfirm: activeTasks.reduce((s, t) => s + t.awaitingConfirmCount, 0)
    });
  });

  // ── 4. Help Requests, Atomic Claim, Batch Reply, Confirm & Escalate ─────
  app.post('/api/teaching/sessions/:id/help-requests', auth, (req, res) => {
    const sess = find('training_sessions', req.params.id, '实训场次不存在');
    const en = store.all('session_enrollments').find(e => e.sessionId === sess.id && e.userId === req.user.id);
    if (!en && !isSessionTA(sess, req.user)) fail(403, '请先加入本场实训后再发起求助');
    const snapshot = parseJson(sess.templateSnapshotJson, {});
    const stepId = text(req.body.stepId, '实验步骤', 60) || (en?.currentStepId || snapshot.steps?.[0]?.id || 'step-1');
    const matchedStep = (snapshot.steps || []).find(s => s.id === stepId);
    const stepTitle = text(req.body.stepTitle, '步骤标题', 150) || matchedStep?.title || stepId;
    const category = HELP_CATEGORIES.has(req.body.category) ? req.body.category : fail(400, '请选择有效的问题类别');
    const description = text(req.body.description, '问题描述', 1000, true);
    const imageUrl = safeUrl(req.body.imageUrl, '问题照片', false);
    const deviceCode = text(req.body.deviceCode, '设备编号', 60).toUpperCase();
    const clientRequestKey = text(req.body.clientRequestKey, '幂等键', 120);
    const canManage = isSessionTA(sess, req.user);
    const groupName = (!canManage && en?.groupName) ? en.groupName : (text(req.body.groupName, '小组名称', 60) || en?.groupName || '个人');
    const tableNo = (!canManage && en?.tableNo) ? en.tableNo : (text(req.body.tableNo, '桌号', 40) || en?.tableNo || '');

    const result = store.transaction(() => {
      const existing = store.all('help_requests').find(h => {
        if (clientRequestKey && h.clientRequestKey && h.clientRequestKey === clientRequestKey && h.requesterId === req.user.id) return true;
        return h.sessionId === sess.id && h.requesterId === req.user.id && h.stepId === stepId && h.category === category && h.description === description && Math.abs(clock() - Date.parse(h.createdAt)) < 15000;
      });
      if (existing) return { row: existing, duplicate: true };
      const nowIso = new Date(clock()).toISOString();
      const row = store.insert('help_requests', {
        sessionId: sess.id,
        templateId: sess.templateId || snapshot.id || '',
        stepId, stepTitle, groupName, tableNo,
        requesterId: req.user.id,
        requesterName: req.user.nickname || req.user.username,
        category, description, imageUrl, deviceCode,
        status: 'pending',
        handlerId: null, handlerName: '',
        repliesJson: '[]',
        incidentId: null,
        clientRequestKey,
        firstRequestedAt: nowIso,
        resolvedAt: null
      });
      return { row, duplicate: false };
    });

    if (!result.duplicate) {
      recordAudit({ actor: req.user, action: 'help_request_create', target: `${sess.title} / ${groupName}`, detail: `[${stepTitle}/${category}] ${description}` });
    }
    res.status(result.duplicate ? 200 : 201).json({
      message: result.duplicate ? '已为您保留原求助记录（防重复提交）' : '举手求助已发出，助教将尽快响应',
      duplicate: result.duplicate,
      helpRequest: helpDTO(result.row, req.user)
    });
  });

  app.get('/api/teaching/sessions/:id/help-requests', auth, (req, res) => {
    const sess = find('training_sessions', req.params.id, '实训场次不存在');
    if (!isSessionTA(sess, req.user)) fail(403, '仅本场助教或管理员可查看助教台队列');
    const allHelps = store.all('help_requests').filter(h => h.sessionId === sess.id);
    const statusFilter = String(req.query.status || '');
    const list = allHelps
      .filter(h => !statusFilter || (statusFilter === 'open' ? h.status !== 'resolved' : h.status === statusFilter))
      .sort((a, b) => {
        const order = { pending: 0, claimed: 1, answered: 2, resolved: 3 };
        return (order[a.status] ?? 9) - (order[b.status] ?? 9) || String(a.firstRequestedAt).localeCompare(String(b.firstRequestedAt));
      });
    res.json(list.map(h => helpDTO(h, req.user, allHelps)));
  });

  // Atomic TA Claim: two TAs clicking simultaneously produce strictly ONE handler
  app.put('/api/teaching/help-requests/:id/claim', auth, (req, res) => {
    const updated = store.transaction(() => {
      const h = find('help_requests', req.params.id, '求助记录不存在');
      const sess = find('training_sessions', h.sessionId, '实训场次不存在');
      if (!isSessionTA(sess, req.user)) fail(403, '您未被分配到该实训场次，无法接单');
      if (h.status === 'resolved') fail(409, '该求助已结束');
      if (h.handlerId && h.handlerId !== req.user.id && h.status === 'claimed') {
        fail(409, `该求助已由 ${h.handlerName || '其他助教'} 接单处理`);
      }
      return store.update('help_requests', h.id, {
        status: 'claimed',
        handlerId: req.user.id,
        handlerName: req.user.nickname || req.user.username
      });
    });
    recordAudit({ actor: req.user, action: 'help_claim', target: `${updated.groupName} / ${updated.stepTitle}`, detail: '助教接单处理求助' });
    res.json({ message: '已接单处理', helpRequest: helpDTO(updated, req.user) });
  });

  function appendReplyToHelp(h, user, { replyText, imageUrl, resourceIds, isBatch }) {
    const replies = parseJson(h.repliesJson, []);
    replies.push({
      id: crypto.randomUUID(),
      authorId: user.id,
      authorName: user.nickname || user.username,
      authorRole: user.role,
      text: replyText,
      imageUrl: imageUrl || '',
      resourceIds: Array.isArray(resourceIds) ? resourceIds.filter(Boolean) : [],
      isBatch: !!isBatch,
      createdAt: new Date(clock()).toISOString()
    });
    return store.update('help_requests', h.id, {
      status: 'answered',
      handlerId: h.handlerId || user.id,
      handlerName: h.handlerName || user.nickname || user.username,
      repliesJson: JSON.stringify(replies)
    });
  }

  app.post('/api/teaching/help-requests/:id/reply', auth, (req, res) => {
    const replyText = text(req.body.text, '答复内容', 1500, true);
    const imageUrl = safeUrl(req.body.imageUrl, '答复图片', false);
    const resourceIds = Array.isArray(req.body.resourceIds) ? req.body.resourceIds.filter(Boolean) : [];
    const updated = store.transaction(() => {
      const h = find('help_requests', req.params.id, '求助记录不存在');
      const sess = find('training_sessions', h.sessionId, '实训场次不存在');
      if (!isSessionTA(sess, req.user)) fail(403, '您未被分配到该实训场次');
      return appendReplyToHelp(h, req.user, { replyText, imageUrl, resourceIds, isBatch: false });
    });
    recordAudit({ actor: req.user, action: 'help_reply', target: `${updated.groupName} / ${updated.stepTitle}`, detail: replyText.slice(0, 120) });
    res.json({ message: '答复已发送，等待学生确认', helpRequest: helpDTO(updated, req.user) });
  });

  app.post('/api/teaching/help-requests/batch-reply', auth, (req, res) => {
    const ids = Array.isArray(req.body.helpRequestIds) ? [...new Set(req.body.helpRequestIds.filter(Boolean))] : [];
    if (!ids.length) fail(400, '请至少勾选一条求助记录');
    const replyText = text(req.body.text, '答复内容', 1500, true);
    const imageUrl = safeUrl(req.body.imageUrl, '答复图片', false);
    const resourceIds = Array.isArray(req.body.resourceIds) ? req.body.resourceIds.filter(Boolean) : [];

    const results = store.transaction(() => {
      const out = [];
      for (const id of ids) {
        const h = find('help_requests', id, '包含不存在的求助记录');
        const sess = find('training_sessions', h.sessionId, '实训场次不存在');
        if (!isSessionTA(sess, req.user)) fail(403, '存在无权处理的场次求助');
        out.push(appendReplyToHelp(h, req.user, { replyText, imageUrl, resourceIds, isBatch: ids.length > 1 }));
      }
      return out;
    });
    recordAudit({ actor: req.user, action: 'help_batch_reply', target: `批量答复 ${results.length} 个小组`, detail: `${results.map(r => r.groupName).join('、')}：${replyText.slice(0, 100)}` });
    res.json({ message: `已向 ${results.length} 个小组发送答复`, helpRequests: results.map(r => helpDTO(r, req.user)) });
  });

  // Student confirms resolved OR still needs help (returns to pending keeping firstRequestedAt & original replies!)
  app.put('/api/teaching/help-requests/:id/confirm', auth, (req, res) => {
    const resolved = Boolean(req.body.resolved);
    const note = text(req.body.note, '补充说明', 500);
    const updated = store.transaction(() => {
      const h = find('help_requests', req.params.id, '求助记录不存在');
      const en = store.all('session_enrollments').find(e => e.sessionId === h.sessionId && e.userId === req.user.id);
      const sameGroup = en && h.groupName && en.groupName === h.groupName;
      if (h.requesterId !== req.user.id && !sameGroup && !isAdminUser(req.user)) {
        fail(403, '仅本组同学可确认该条求助结果');
      }
      const replies = parseJson(h.repliesJson, []);
      if (note) {
        replies.push({
          id: crypto.randomUUID(),
          authorId: req.user.id,
          authorName: req.user.nickname || req.user.username,
          authorRole: req.user.role,
          text: (resolved ? '【学生确认已解决】' : '【学生反馈仍需帮助】') + note,
          imageUrl: '', resourceIds: [], isBatch: false,
          createdAt: new Date(clock()).toISOString()
        });
      }
      return store.update('help_requests', h.id, {
        status: resolved ? 'resolved' : 'pending',
        resolvedAt: resolved ? new Date(clock()).toISOString() : null,
        repliesJson: JSON.stringify(replies)
      });
    });
    recordAudit({ actor: req.user, action: resolved ? 'help_confirm_resolved' : 'help_reopen', target: `${updated.groupName} / ${updated.stepTitle}`, detail: resolved ? '学生确认问题已解决' : '学生反馈仍需帮助，回到待处理队列（保留首次求助时间与原答复）' });
    res.json({ message: resolved ? '已确认解决，感谢反馈' : '已重新回到待处理队列，保留原答复与首次等待时间', helpRequest: helpDTO(updated, req.user) });
  });

  // Idempotent escalation from Help Request -> Equipment Incident Ticket
  app.post('/api/teaching/help-requests/:id/escalate', auth, (req, res) => {
    const out = store.transaction(() => {
      const h = find('help_requests', req.params.id, '求助记录不存在');
      const sess = find('training_sessions', h.sessionId, '实训场次不存在');
      if (!isSessionTA(sess, req.user)) fail(403, '仅本场助教或管理员可转设备报修');
      if (h.incidentId) {
        const existingInc = store.get('incidents', h.incidentId);
        if (existingInc) return { help: h, incident: existingInc, idempotent: true };
      }
      let item = req.body.itemId ? store.get('items', req.body.itemId) : null;
      if (!item && (req.body.deviceCode || h.deviceCode)) {
        const code = String(req.body.deviceCode || h.deviceCode).trim().toUpperCase();
        item = store.all('items').find(i => String(i.code || '').toUpperCase() === code) || null;
      }
      if (!item) {
        const snapshot = parseJson(sess.templateSnapshotJson, {});
        const firstLinked = (snapshot.checklist || []).find(c => c.itemId && store.get('items', c.itemId));
        if (firstLinked) item = store.get('items', firstLinked.itemId);
      }
      if (!item) fail(400, '请选择或填写有效的故障设备编号');

      const type = ['hardware', 'missing_part', 'consumable', 'calibration', 'other'].includes(req.body.type) ? req.body.type : 'hardware';
      const severity = ['low', 'medium', 'critical'].includes(req.body.severity) ? req.body.severity : 'medium';
      const desc = text(req.body.description, '故障描述', 500) || `[实训转报修 · ${sess.title} · ${h.groupName}/${h.tableNo} · ${h.stepTitle}] ${h.description}`;
      const inc = store.insert('incidents', {
        itemId: item.id, itemCode: item.code, itemName: item.name,
        reporterId: req.user.id, type, severity, description: desc.slice(0, 500), status: 'open'
      });
      const updatedHelp = store.update('help_requests', h.id, {
        incidentId: inc.id,
        deviceCode: item.code,
        handlerId: h.handlerId || req.user.id,
        handlerName: h.handlerName || req.user.nickname || req.user.username
      });
      return { help: updatedHelp, incident: inc, idempotent: false };
    });

    if (!out.idempotent) {
      recordAudit({ actor: req.user, action: 'help_escalate_incident', level: 'warn', target: `${out.incident.itemName} (${out.incident.itemCode})`, detail: `由实训求助 ${out.help.groupName} 转为设备报修工单` });
    }
    res.status(out.idempotent ? 200 : 201).json({
      message: out.idempotent ? '已关联已有设备报修工单（未重复建单）' : '已转为设备报修工单并与原求助关联',
      idempotent: out.idempotent,
      incident: incidentDTO ? incidentDTO(out.incident, req.user) : out.incident,
      helpRequest: helpDTO(out.help, req.user)
    });
  });

  // Post-class session analytics (clickable drilldown)
  app.get('/api/teaching/sessions/:id/analytics', auth, (req, res) => {
    const sess = find('training_sessions', req.params.id, '实训场次不存在');
    if (!isSessionTA(sess, req.user)) fail(403, '仅本场助教或教师可查看实训统计');
    const helps = store.all('help_requests').filter(h => h.sessionId === sess.id);
    const byStepMap = new Map();
    for (const h of helps) {
      const cur = byStepMap.get(h.stepId) || { stepId: h.stepId, stepTitle: h.stepTitle || h.stepId, total: 0, resolved: 0, escalated: 0, helpIds: [] };
      cur.total++;
      if (h.status === 'resolved') cur.resolved++;
      if (h.incidentId) cur.escalated++;
      cur.helpIds.push(h.id);
      byStepMap.set(h.stepId, cur);
    }
    const enrollments = store.all('session_enrollments').filter(e => e.sessionId === sess.id);
    res.json({
      sessionId: sess.id,
      totalStudents: enrollments.length,
      submittedCount: enrollments.filter(e => e.submissionStatus !== 'none').length,
      confirmedCount: enrollments.filter(e => e.submissionStatus === 'confirmed').length,
      totalHelps: helps.length,
      resolvedHelps: helps.filter(h => h.status === 'resolved').length,
      openHelps: helps.filter(h => h.status !== 'resolved').length,
      escalatedHelps: helps.filter(h => !!h.incidentId).length,
      byStep: [...byStepMap.values()].sort((a, b) => b.total - a.total),
      records: helps.map(h => helpDTO(h, req.user, helps))
    });
  });

  // ── 5. FAQ Distillation & Reuse ─────────────────────────────────────────
  app.get('/api/teaching/faqs', optionalAuth, (req, res) => {
    const templateId = String(req.query.templateId || '');
    const stepId = String(req.query.stepId || '');
    const itemId = String(req.query.itemId || '');
    const status = String(req.query.status || '');
    const q = String(req.query.q || '').trim().toLowerCase();
    const canSeeDrafts = isAnyTA(req.user);
    const rows = store.all('faq_cards').filter(f => {
      if (!canSeeDrafts && f.status !== 'published') return false;
      if (status && f.status !== status) return false;
      if (templateId && f.templateId !== templateId) return false;
      if (stepId && f.stepId && f.stepId !== stepId) return false;
      if (itemId && f.itemId !== itemId) return false;
      if (q && !`${f.title} ${f.symptom} ${f.conditionText} ${f.solution} ${f.verification} ${f.itemModel}`.toLowerCase().includes(q)) return false;
      return true;
    });
    res.json(rows);
  });

  app.post('/api/teaching/faqs', auth, (req, res) => {
    if (!isAnyTA(req.user)) fail(403, '仅助教或教师可创建常见问题卡');
    const title = text(req.body.title, '问题标题', 200, true);
    const symptom = text(req.body.symptom, '现象描述', 1000, true);
    const solution = text(req.body.solution, '解决办法', 1500, true);
    const requestedStatus = FAQ_STATUSES.has(req.body.status) ? req.body.status : 'draft';
    const status = requestedStatus === 'published' && !isAdminUser(req.user) ? 'draft' : requestedStatus;
    const row = store.insert('faq_cards', {
      title,
      symptom,
      conditionText: text(req.body.conditionText, '适用条件', 500),
      solution,
      verification: text(req.body.verification, '验证方法', 500),
      templateId: text(req.body.templateId, '关联实验', 100),
      stepId: text(req.body.stepId, '关联步骤', 60),
      itemId: text(req.body.itemId, '关联设备', 100),
      itemModel: text(req.body.itemModel, '设备型号', 120),
      sourceHelpId: text(req.body.sourceHelpId, '来源求助', 100),
      status,
      authorId: req.user.id,
      authorName: req.user.nickname || req.user.username,
      publishedBy: status === 'published' ? (req.user.nickname || req.user.username) : ''
    });
    recordAudit({ actor: req.user, action: status === 'published' ? 'faq_publish' : 'faq_draft', target: title, detail: `创建常见问题卡（状态：${status}）` });
    res.status(201).json({ message: status === 'published' ? '常见问题已发布并挂载' : '常见问题草稿已保存，待教师发布', faq: row });
  });

  app.put('/api/teaching/faqs/:id', auth, (req, res) => {
    const cur = find('faq_cards', req.params.id, '常见问题卡不存在');
    const isAdmin = isAdminUser(req.user);
    if (!isAdmin && cur.authorId !== req.user.id) fail(403, '无权编辑该常见问题卡');
    const changes = {};
    for (const [k, max] of [['title', 200], ['symptom', 1000], ['conditionText', 500], ['solution', 1500], ['verification', 500], ['templateId', 100], ['stepId', 60], ['itemId', 100], ['itemModel', 120]]) {
      if (req.body[k] !== undefined) changes[k] = text(req.body[k], k, max);
    }
    if (req.body.status !== undefined) {
      if (!FAQ_STATUSES.has(req.body.status)) fail(400, '状态无效');
      if (req.body.status === 'published' && !isAdmin) fail(403, '仅教师/管理员可正式发布常见问题');
      changes.status = req.body.status;
      if (req.body.status === 'published') changes.publishedBy = req.user.nickname || req.user.username;
    }
    const updated = store.update('faq_cards', cur.id, changes);
    if (changes.status === 'published') {
      recordAudit({ actor: req.user, action: 'faq_publish', target: updated.title, detail: '教师发布常见问题卡至对应步骤与器材详情' });
    }
    res.json({ message: changes.status === 'published' ? '常见问题已正式发布，下场学生可直接在步骤中查到' : '常见问题卡已更新', faq: updated });
  });
}

module.exports = { registerTeachingRoutes };

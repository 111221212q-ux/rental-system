const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync, backup } = require('node:sqlite');
const { imageDirectory, referencedImages, requireImage, imageName } = require('./images');

function removeImageBackup(directory) {
  // Only remove flat, generated image backup directories; never follow a directory symlink.
  if (!fs.lstatSync(directory).isDirectory()) throw new Error('图片备份目录无效');
  const files = fs.readdirSync(directory, { withFileTypes: true });
  if (files.some(f => !f.isFile() || !imageName.test(f.name))) throw new Error('图片备份目录内容无效');
  for (const file of files) fs.unlinkSync(path.join(directory, file.name));
  fs.rmdirSync(directory);
}

const schema = `
CREATE TABLE IF NOT EXISTS users (
 id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE, email TEXT NOT NULL COLLATE NOCASE UNIQUE,
 password TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'user' CHECK(role IN ('user','admin','superadmin')),
 active INTEGER NOT NULL DEFAULT 1, firstRental INTEGER NOT NULL DEFAULT 1,
 emailVerified INTEGER NOT NULL DEFAULT 0, passwordVersion INTEGER NOT NULL DEFAULT 0,
 nickname TEXT NOT NULL DEFAULT '', wechat TEXT NOT NULL DEFAULT '', phone TEXT NOT NULL DEFAULT '',
 department TEXT NOT NULL DEFAULT '', isTest INTEGER NOT NULL DEFAULT 0,
 createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS items (
 id TEXT PRIMARY KEY, name TEXT NOT NULL, code TEXT NOT NULL COLLATE NOCASE UNIQUE,
 category TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
 totalStock INTEGER NOT NULL CHECK(totalStock >= 0),
 availableStock INTEGER NOT NULL CHECK(availableStock >= 0 AND availableStock <= totalStock),
 maxRentalDays INTEGER NOT NULL CHECK(maxRentalDays > 0), maxRentalQty INTEGER NOT NULL CHECK(maxRentalQty > 0),
 requireApproval INTEGER NOT NULL DEFAULT 1, value REAL NOT NULL DEFAULT 0 CHECK(value >= 0),
 image TEXT NOT NULL DEFAULT '', datasheetUrl TEXT NOT NULL DEFAULT '',
 status TEXT NOT NULL CHECK(status IN ('available','low_stock','unavailable')),
 isTest INTEGER NOT NULL DEFAULT 0, createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS rentals (
 id TEXT PRIMARY KEY, userId TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 itemId TEXT REFERENCES items(id) ON DELETE SET NULL, itemCode TEXT NOT NULL, itemName TEXT NOT NULL,
 quantity INTEGER NOT NULL CHECK(quantity > 0), startDate TEXT NOT NULL, endDate TEXT NOT NULL,
 status TEXT NOT NULL CHECK(status IN ('pending','approved','rejected','active','returned','cancelled')),
 reason TEXT NOT NULL DEFAULT '', adminNotes TEXT NOT NULL DEFAULT '',
 approvedBy TEXT REFERENCES users(id) ON DELETE SET NULL, approvedAt TEXT, pickedAt TEXT, actualReturnDate TEXT,
 isTest INTEGER NOT NULL DEFAULT 0, createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS rentals_user_status ON rentals(userId,status);
CREATE INDEX IF NOT EXISTS rentals_item_status ON rentals(itemId,status);
CREATE INDEX IF NOT EXISTS rentals_end_status ON rentals(endDate,status);
CREATE TABLE IF NOT EXISTS comments (
 id TEXT PRIMARY KEY, itemId TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
 userId TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 content TEXT NOT NULL CHECK(length(content) BETWEEN 1 AND 500), isPinned INTEGER NOT NULL DEFAULT 0,
 createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS comments_item_order ON comments(itemId,isPinned,createdAt);
CREATE TABLE IF NOT EXISTS verification_codes (
 id TEXT PRIMARY KEY, email TEXT NOT NULL COLLATE NOCASE, purpose TEXT NOT NULL,
 userId TEXT REFERENCES users(id) ON DELETE CASCADE, codeHash TEXT NOT NULL,
 expiresAt INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS incidents (
 id TEXT PRIMARY KEY,
 itemId TEXT REFERENCES items(id) ON DELETE SET NULL,
 itemCode TEXT NOT NULL,
 itemName TEXT NOT NULL,
 reporterId TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 type TEXT NOT NULL CHECK(type IN ('hardware','missing_part','consumable','calibration','other')),
 severity TEXT NOT NULL CHECK(severity IN ('low','medium','critical')),
 description TEXT NOT NULL CHECK(length(description) BETWEEN 1 AND 500),
 status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','in_progress','resolved')),
 handlerId TEXT REFERENCES users(id) ON DELETE SET NULL,
 resolutionNotes TEXT NOT NULL DEFAULT '',
 resolvedAt TEXT,
 createdAt TEXT NOT NULL,
 updatedAt TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS incidents_status_created ON incidents(status,createdAt);
CREATE TABLE IF NOT EXISTS announcements (
 id TEXT PRIMARY KEY,
 title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 120),
 content TEXT NOT NULL CHECK(length(content) BETWEEN 1 AND 1000),
 level TEXT NOT NULL DEFAULT 'info' CHECK(level IN ('info','warning','urgent')),
 pinned INTEGER NOT NULL DEFAULT 1,
 authorId TEXT REFERENCES users(id) ON DELETE SET NULL,
 authorName TEXT NOT NULL DEFAULT '实验室管理员',
 createdAt TEXT NOT NULL,
 updatedAt TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS announcements_pinned_created ON announcements(pinned,createdAt);
CREATE TABLE IF NOT EXISTS audit_logs (
 id TEXT PRIMARY KEY,
 actorId TEXT NOT NULL DEFAULT '',
 actorName TEXT NOT NULL,
 actorRole TEXT NOT NULL DEFAULT 'anonymous',
 action TEXT NOT NULL,
 level TEXT NOT NULL DEFAULT 'info' CHECK(level IN ('info','warn','security')),
 target TEXT NOT NULL DEFAULT '',
 detail TEXT NOT NULL DEFAULT '',
 createdAt TEXT NOT NULL,
 updatedAt TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS audit_logs_created ON audit_logs(createdAt);
CREATE TABLE IF NOT EXISTS learning_resources (
 id TEXT PRIMARY KEY,
 title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 200),
 type TEXT NOT NULL CHECK(type IN ('bilibili','webpage','pdf','image','sample','manual','guide')),
 url TEXT NOT NULL DEFAULT '',
 summary TEXT NOT NULL DEFAULT '',
 purpose TEXT NOT NULL DEFAULT '',
 suggestedSegment TEXT NOT NULL DEFAULT '',
 manufacturer TEXT NOT NULL DEFAULT '',
 model TEXT NOT NULL DEFAULT '',
 versionDate TEXT NOT NULL DEFAULT '',
 source TEXT NOT NULL DEFAULT '',
 scope TEXT NOT NULL DEFAULT 'public' CHECK(scope IN ('public','course','session')),
 scopeValue TEXT NOT NULL DEFAULT '',
 applicableRange TEXT NOT NULL DEFAULT '',
 tagsJson TEXT NOT NULL DEFAULT '[]',
 linkedItemIdsJson TEXT NOT NULL DEFAULT '[]',
 linkedTemplateIdsJson TEXT NOT NULL DEFAULT '[]',
 brokenCount INTEGER NOT NULL DEFAULT 0,
 status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','archived')),
 authorId TEXT REFERENCES users(id) ON DELETE SET NULL,
 createdAt TEXT NOT NULL,
 updatedAt TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS learning_resources_status_type ON learning_resources(status,type);
CREATE TABLE IF NOT EXISTS experiment_templates (
 id TEXT PRIMARY KEY,
 title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 200),
 course TEXT NOT NULL DEFAULT '',
 audience TEXT NOT NULL DEFAULT '',
 durationMinutes INTEGER NOT NULL DEFAULT 90,
 status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','published','archived')),
 version INTEGER NOT NULL DEFAULT 1,
 prepNotes TEXT NOT NULL DEFAULT '',
 completionCriteria TEXT NOT NULL DEFAULT '',
 checklistJson TEXT NOT NULL DEFAULT '[]',
 stepsJson TEXT NOT NULL DEFAULT '[]',
 authorId TEXT REFERENCES users(id) ON DELETE SET NULL,
 authorName TEXT NOT NULL DEFAULT '指导教师',
 createdAt TEXT NOT NULL,
 updatedAt TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS training_sessions (
 id TEXT PRIMARY KEY,
 templateId TEXT REFERENCES experiment_templates(id) ON DELETE SET NULL,
 templateVersion INTEGER NOT NULL DEFAULT 1,
 templateSnapshotJson TEXT NOT NULL DEFAULT '{}',
 title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 200),
 course TEXT NOT NULL DEFAULT '',
 className TEXT NOT NULL DEFAULT '',
 sessionTime TEXT NOT NULL DEFAULT '',
 labRoom TEXT NOT NULL DEFAULT '15-234',
 instructorId TEXT REFERENCES users(id) ON DELETE SET NULL,
 instructorName TEXT NOT NULL DEFAULT '',
 taIdsJson TEXT NOT NULL DEFAULT '[]',
 groupsJson TEXT NOT NULL DEFAULT '[]',
 joinCode TEXT NOT NULL UNIQUE,
 status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('upcoming','active','ended')),
 requiresSubmission INTEGER NOT NULL DEFAULT 1,
 createdAt TEXT NOT NULL,
 updatedAt TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS session_enrollments (
 id TEXT PRIMARY KEY,
 sessionId TEXT NOT NULL REFERENCES training_sessions(id) ON DELETE CASCADE,
 userId TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 groupName TEXT NOT NULL DEFAULT '',
 tableNo TEXT NOT NULL DEFAULT '',
 completedStepIdsJson TEXT NOT NULL DEFAULT '[]',
 currentStepId TEXT NOT NULL DEFAULT '',
 submissionText TEXT NOT NULL DEFAULT '',
 submissionStatus TEXT NOT NULL DEFAULT 'none' CHECK(submissionStatus IN ('none','submitted','needs_revision','confirmed')),
 submissionFeedback TEXT NOT NULL DEFAULT '',
 createdAt TEXT NOT NULL,
 updatedAt TEXT NOT NULL,
 UNIQUE(sessionId, userId)
);
CREATE INDEX IF NOT EXISTS session_enrollments_user ON session_enrollments(userId,sessionId);
CREATE TABLE IF NOT EXISTS help_requests (
 id TEXT PRIMARY KEY,
 sessionId TEXT NOT NULL REFERENCES training_sessions(id) ON DELETE CASCADE,
 templateId TEXT NOT NULL DEFAULT '',
 stepId TEXT NOT NULL DEFAULT '',
 stepTitle TEXT NOT NULL DEFAULT '',
 groupName TEXT NOT NULL DEFAULT '',
 tableNo TEXT NOT NULL DEFAULT '',
 requesterId TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 requesterName TEXT NOT NULL DEFAULT '',
 category TEXT NOT NULL DEFAULT 'other' CHECK(category IN ('wiring','software','equipment','measurement','material','other')),
 description TEXT NOT NULL DEFAULT '',
 imageUrl TEXT NOT NULL DEFAULT '',
 deviceCode TEXT NOT NULL DEFAULT '',
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','claimed','answered','resolved')),
 handlerId TEXT REFERENCES users(id) ON DELETE SET NULL,
 handlerName TEXT NOT NULL DEFAULT '',
 repliesJson TEXT NOT NULL DEFAULT '[]',
 incidentId TEXT REFERENCES incidents(id) ON DELETE SET NULL,
 clientRequestKey TEXT NOT NULL DEFAULT '',
 firstRequestedAt TEXT NOT NULL,
 resolvedAt TEXT,
 createdAt TEXT NOT NULL,
 updatedAt TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS help_requests_session_status ON help_requests(sessionId,status,createdAt);
CREATE TABLE IF NOT EXISTS session_notices (
 id TEXT PRIMARY KEY,
 sessionId TEXT NOT NULL REFERENCES training_sessions(id) ON DELETE CASCADE,
 title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 200),
 content TEXT NOT NULL CHECK(length(content) BETWEEN 1 AND 1000),
 stepId TEXT NOT NULL DEFAULT '',
 resourceId TEXT NOT NULL DEFAULT '',
 authorId TEXT REFERENCES users(id) ON DELETE SET NULL,
 authorName TEXT NOT NULL DEFAULT '',
 createdAt TEXT NOT NULL,
 updatedAt TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS faq_cards (
 id TEXT PRIMARY KEY,
 title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 200),
 symptom TEXT NOT NULL DEFAULT '',
 conditionText TEXT NOT NULL DEFAULT '',
 solution TEXT NOT NULL DEFAULT '',
 verification TEXT NOT NULL DEFAULT '',
 templateId TEXT NOT NULL DEFAULT '',
 stepId TEXT NOT NULL DEFAULT '',
 itemId TEXT NOT NULL DEFAULT '',
 itemModel TEXT NOT NULL DEFAULT '',
 sourceHelpId TEXT NOT NULL DEFAULT '',
 status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','published','archived')),
 authorId TEXT REFERENCES users(id) ON DELETE SET NULL,
 authorName TEXT NOT NULL DEFAULT '',
 publishedBy TEXT NOT NULL DEFAULT '',
 createdAt TEXT NOT NULL,
 updatedAt TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS faq_cards_status_target ON faq_cards(status,templateId,itemId);
CREATE TABLE IF NOT EXISTS resource_feedback (
 id TEXT PRIMARY KEY,
 resourceId TEXT NOT NULL REFERENCES learning_resources(id) ON DELETE CASCADE,
 reporterId TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 reporterName TEXT NOT NULL DEFAULT '',
 issueType TEXT NOT NULL DEFAULT 'broken_link' CHECK(issueType IN ('broken_link','model_mismatch','outdated','other')),
 description TEXT NOT NULL DEFAULT '',
 status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','resolved')),
 resolutionNotes TEXT NOT NULL DEFAULT '',
 handlerId TEXT REFERENCES users(id) ON DELETE SET NULL,
 createdAt TEXT NOT NULL,
 updatedAt TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS experiment_rental_links (
 id TEXT PRIMARY KEY,
 rentalId TEXT NOT NULL REFERENCES rentals(id) ON DELETE CASCADE,
 templateId TEXT NOT NULL DEFAULT '',
 sessionId TEXT NOT NULL DEFAULT '',
 groupName TEXT NOT NULL DEFAULT '',
 checklistItemId TEXT NOT NULL DEFAULT '',
 itemId TEXT NOT NULL DEFAULT '',
 createdAt TEXT NOT NULL,
 updatedAt TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS exp_rental_links_lookup ON experiment_rental_links(templateId,sessionId,rentalId);
`;

const booleans = new Set(['active','firstRental','emailVerified','isTest','requireApproval','isPinned','pinned','requiresSubmission']);
const tables = new Set([
  'users','items','rentals','comments','verification_codes','incidents','announcements','audit_logs',
  'learning_resources','experiment_templates','training_sessions','session_enrollments',
  'help_requests','session_notices','faq_cards','resource_feedback','experiment_rental_links'
]);
const normalize = row => row && Object.fromEntries(Object.entries(row).map(([k,v]) => [k, booleans.has(k) ? !!v : v]));

class Store {
  constructor(filename = process.env.SQLITE_PATH || path.join(__dirname, 'data', 'rental.sqlite')) {
    this.filename = filename === ':memory:' ? filename : path.resolve(filename);
    if (this.filename !== ':memory:') fs.mkdirSync(path.dirname(this.filename), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(this.filename);
    try {
      // Rollback journal works without WAL's shared-memory requirements. Deploy one application instance.
      this.db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL;');
      const version = this.db.prepare('PRAGMA user_version').get().user_version;
      if (version > 2) throw new Error('数据库版本高于当前应用，请恢复兼容版本');
      if (version === 1 && this.filename !== ':memory:') {
        const previous = this.filename + '.pre-v2-' + crypto.randomUUID() + '.sqlite';
        this.db.prepare('VACUUM INTO ?').run(previous);
        fs.chmodSync(previous, 0o600);
      }
      this.transaction(() => {
        this.db.exec(schema);
        if (version < 2) {
          this.db.exec("ALTER TABLE rentals ADD COLUMN bookingMode TEXT NOT NULL DEFAULT 'daily' CHECK(bookingMode IN ('daily','timeslot')); ALTER TABLE rentals ADD COLUMN startTime TEXT NOT NULL DEFAULT ''; ALTER TABLE rentals ADD COLUMN endTime TEXT NOT NULL DEFAULT ''; CREATE INDEX IF NOT EXISTS rentals_schedule ON rentals(itemId,bookingMode,startDate,status);");
          this.db.exec("UPDATE items SET category='电子模块' WHERE category='电子产品'; PRAGMA user_version=2;");
        }
      });
      this.columns = Object.fromEntries([...tables].map(t => [t, new Set(this.db.prepare(`PRAGMA table_info(${t})`).all().map(c => c.name))]));
      if (this.filename !== ':memory:') fs.chmodSync(this.filename, 0o600);
    } catch (error) { this.db.close(); throw error; }
  }

  check(table, fields = []) {
    if (!tables.has(table) || fields.some(f => !this.columns[table].has(f))) throw new Error('无效的数据字段');
  }
  all(table) { this.check(table); return this.db.prepare(`SELECT * FROM ${table} ORDER BY createdAt DESC, id`).all().map(normalize); }
  get(table, id) { return this.find(table, 'id', id); }
  find(table, field, value) {
    this.check(table, [field]);
    return normalize(this.db.prepare(`SELECT * FROM ${table} WHERE ${field}=?`).get(value));
  }
  insert(table, data) {
    const now = new Date().toISOString();
    const row = { id: crypto.randomUUID(), createdAt: now, updatedAt: now, ...data };
    const keys = Object.keys(row); this.check(table, keys);
    this.db.prepare(`INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`)
      .run(...keys.map(k => typeof row[k] === 'boolean' ? Number(row[k]) : row[k]));
    return this.get(table, row.id);
  }
  update(table, id, changes) {
    const row = { ...changes, updatedAt: new Date().toISOString() };
    const keys = Object.keys(row); this.check(table, keys);
    if (keys.includes('id')) throw new Error('不能修改数据ID');
    this.db.prepare(`UPDATE ${table} SET ${keys.map(k => k + '=?').join(',')} WHERE id=?`)
      .run(...keys.map(k => typeof row[k] === 'boolean' ? Number(row[k]) : row[k]), id);
    return this.get(table, id);
  }
  remove(table, id) { this.check(table); return this.db.prepare(`DELETE FROM ${table} WHERE id=?`).run(id); }
  transaction(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      if (result && typeof result.then === 'function') throw new Error('事务内不能等待异步操作');
      this.db.exec('COMMIT'); return result;
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  counts() {
    return Object.fromEntries(['users','items','rentals','comments'].map(t => [t, this.db.prepare(`SELECT count(*) AS n FROM ${t}`).get().n]));
  }
  async backup(directory = path.join(path.dirname(this.filename), 'backups'), retention = 7) {
    if (this.backupPromise) return this.backupPromise;
    this.backupPromise = (async () => {
      if (!Number.isInteger(retention) || retention < 1) throw new Error('备份保留数量无效');
      fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
      const name = `backup-${new Date().toISOString().replace(/[:.]/g,'-')}-${crypto.randomUUID()}.sqlite`;
      const destination = path.join(directory, name);
      const partial = destination + '.partial';
      const assets = destination + '.images';
      const partialAssets = assets + '.partial';
      try {
        await backup(this.db, partial);
        fs.chmodSync(partial, 0o600);
        const check = new DatabaseSync(partial, { readOnly: true });
        try {
          if (check.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') throw new Error('备份完整性验证失败');
          if (check.prepare('PRAGMA foreign_key_check').all().length) throw new Error('备份关联数据验证失败');
          fs.mkdirSync(partialAssets, { mode: 0o700 });
          for (const image of referencedImages(check)) {
            fs.copyFileSync(requireImage(imageDirectory(this), image), path.join(partialAssets, image), fs.constants.COPYFILE_EXCL);
          }
        } finally { check.close(); }
        fs.renameSync(partialAssets, assets);
        fs.renameSync(partial, destination);
      } catch (error) {
        if (fs.existsSync(partial)) fs.unlinkSync(partial);
        for (const dir of [partialAssets, assets]) if (fs.existsSync(dir)) removeImageBackup(dir);
        throw error;
      }
      const names = fs.readdirSync(directory).filter(n => /^backup-\d{4}-\d{2}-\d{2}T[\dTZ-]+-[a-f\d-]{36}\.sqlite$/.test(n)).sort().reverse();
      for (const old of names.slice(retention)) {
        fs.unlinkSync(path.join(directory, old));
        const oldAssets = path.join(directory, old + '.images');
        if (fs.existsSync(oldAssets)) removeImageBackup(oldAssets);
      }
      return destination;
    })();
    try { return await this.backupPromise; } finally { this.backupPromise = null; }
  }
  close() { this.db.close(); }
}

module.exports = { Store };

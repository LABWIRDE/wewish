/**
 * WeWish — server (Google Apps Script, bound to the data spreadsheet).
 *
 * Setup: see ANLEITUNG. In short:
 *   1. Create a Google Sheet, Extensions → Apps Script, paste this file.
 *   2. Run setup() once → creates the sheets and the group-creation key (see log).
 *   3. Deploy → Web app, "Execute as: me", "Who has access: Anyone".
 *
 * All requests: POST, body = JSON text {action: "...", ...}. Answer: {ok, data} or {ok:false, error}.
 * Stage 1 = concept v2 (29.11.26): F1–F12, F16–F17, F19–F21, F27–F31.
 */

var TZ = 'Europe/Berlin';
var GIFTED_AFTER_DAYS = 14;      // F30
var FILL_REMINDER_DAYS = 14;     // F21
var FILL_MIN_ITEMS = 3;          // F21
var DAILY_WRITE_LIMIT = 1000;    // new records per day for the whole service
var MAX = { name: 60, title: 120, comment: 500, url: 500, links: 5 };

// Data spreadsheet: the one this script is bound to. For a standalone script project paste its ID here.
var SHEET_ID = '';
function book() { return SpreadsheetApp.getActive() || SpreadsheetApp.openById(SHEET_ID); }

var SCHEMA = {
  groups:       ['id', 'name', 'view_key', 'admin_key', 'santa_enabled', 'created_at'],
  group_events: ['id', 'group_id', 'type', 'day', 'month', 'title'],
  lists:        ['id', 'owner_name', 'event_type', 'event_day', 'event_month', 'surprise_mode', 'edit_key', 'lang', 'created_at'],
  group_lists:  ['group_id', 'list_id', 'created_at'],
  items:        ['id', 'list_id', 'title', 'links', 'price_eur', 'image_url', 'comment', 'quantity', 'priority', 'is_hint', 'active', 'sort', 'created_at'],
  claims:       ['id', 'item_id', 'kind', 'event_date', 'amount_eur', 'giver_name', 'note', 'cancel_code', 'email', 'remind_days', 'created_at'],
  santa:        ['id', 'group_id', 'giver_list_id', 'receiver_list_id', 'budget_eur']
};

var FIXED_EVENTS = { christmas: { day: 25, month: 12 }, newyear: { day: 31, month: 12 } };

/* ------------------------------------------------------------------ setup */

function setup() {
  var ss = book();
  Object.keys(SCHEMA).forEach(function (name) {
    var sh = ss.getSheetByName(name) || ss.insertSheet(name);
    sh.getRange(1, 1, sh.getMaxRows(), SCHEMA[name].length).setNumberFormat('@');
    sh.getRange(1, 1, 1, SCHEMA[name].length).setValues([SCHEMA[name]]);
    sh.setFrozenRows(1);
  });
  var first = ss.getSheetByName('Sheet1') || ss.getSheetByName('Tabelle1') || ss.getSheetByName('Лист1');
  if (first && ss.getSheets().length > 1) ss.deleteSheet(first);
  var props = PropertiesService.getScriptProperties();
  if (!props.getProperty('CREATE_KEY')) props.setProperty('CREATE_KEY', newKey());
  Logger.log('Group creation key: ' + props.getProperty('CREATE_KEY'));
  Logger.log('Link: <SITE>/#/new/' + props.getProperty('CREATE_KEY'));
}

/** Run manually to invalidate the old group-creation link and get a new one. */
function rotateCreateKey() {
  var props = PropertiesService.getScriptProperties();
  props.setProperty('CREATE_KEY', newKey());
  Logger.log('New group creation key: ' + props.getProperty('CREATE_KEY'));
}

/* ------------------------------------------------------------------ http */

function doGet() {
  return json({ ok: true, data: { service: 'WeWish', status: 'up' } });
}

function doPost(e) {
  var req;
  try {
    req = JSON.parse((e && e.postData && e.postData.contents) || '{}');
  } catch (err) {
    return json({ ok: false, error: 'bad_request' });
  }
  var fn = ACTIONS[req.action];
  if (!fn) return json({ ok: false, error: 'unknown_action' });
  var lock = null;
  if (WRITE_ACTIONS[req.action]) {
    lock = LockService.getScriptLock();
    if (!lock.tryLock(20000)) return json({ ok: false, error: 'busy' });
  }
  try {
    var db = new Db();
    return json({ ok: true, data: fn(req, db) });
  } catch (err) {
    if (err && err.userError) return json({ ok: false, error: err.userError });
    console.error(err && err.stack || err);
    return json({ ok: false, error: 'server_error' });
  } finally {
    if (lock) lock.releaseLock();
  }
}

function json(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function fail(code) { var e = new Error(code); e.userError = code; throw e; }

/* ------------------------------------------------------------------ data layer */

function Db() { this.cache = {}; this.ss = book(); }

Db.prototype.sheet = function (name) {
  var sh = this.ss.getSheetByName(name);
  if (!sh) fail('not_set_up');
  return sh;
};

Db.prototype.all = function (name) {
  if (this.cache[name]) return this.cache[name];
  var cols = SCHEMA[name];
  var sh = this.sheet(name);
  var last = sh.getLastRow();
  var rows = [];
  if (last > 1) {
    var values = sh.getRange(2, 1, last - 1, cols.length).getValues();
    for (var r = 0; r < values.length; r++) {
      var o = { _row: r + 2 };
      for (var c = 0; c < cols.length; c++) o[cols[c]] = String(values[r][c] == null ? '' : values[r][c]).trim();
      rows.push(o);
    }
  }
  this.cache[name] = rows;
  return rows;
};

Db.prototype.find = function (name, field, value) {
  if (value === undefined || value === null || value === '') return null;
  var rows = this.all(name);
  for (var i = 0; i < rows.length; i++) if (rows[i][field] === String(value)) return rows[i];
  return null;
};

Db.prototype.filter = function (name, fn) { return this.all(name).filter(fn); };

Db.prototype.insert = function (name, obj) {
  countWrite();
  var cols = SCHEMA[name];
  var row = cols.map(function (c) { return cellValue(obj[c]); });
  var sh = this.sheet(name);
  var at = sh.getLastRow() + 1;
  sh.getRange(at, 1, 1, cols.length).setNumberFormat('@').setValues([row]);
  delete this.cache[name];
  return obj;
};

Db.prototype.update = function (name, obj) {
  var cols = SCHEMA[name];
  var row = cols.map(function (c) { return cellValue(obj[c]); });
  this.sheet(name).getRange(obj._row, 1, 1, cols.length).setValues([row]);
  delete this.cache[name];
};

/** Deletes rows (objects from all()). Deletes from the bottom so row numbers stay valid. */
Db.prototype.remove = function (name, objs) {
  var sh = this.sheet(name);
  objs.map(function (o) { return o._row; }).sort(function (a, b) { return b - a; })
    .forEach(function (r) { sh.deleteRow(r); });
  delete this.cache[name];
};

/** Everything is stored as text. Text that a spreadsheet could read as a formula gets a leading space. */
function cellValue(v) {
  if (v === undefined || v === null) return '';
  var s = String(v);
  if (/^[=+\-@]/.test(s)) s = ' ' + s;
  return s;
}

function countWrite() {
  var props = PropertiesService.getScriptProperties();
  var key = 'writes_' + today();
  var n = Number(props.getProperty(key) || 0) + 1;
  if (n > DAILY_WRITE_LIMIT) fail('daily_limit');
  props.setProperty(key, String(n));
}

/* ------------------------------------------------------------------ helpers */

function newKey() { return Utilities.getUuid().replace(/-/g, ''); }           // 32 chars, 128 bit
function newId() { return Utilities.getUuid().replace(/-/g, '').slice(0, 12); }
function newCancelCode() {
  var abc = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  var hex = Utilities.getUuid().replace(/-/g, '');
  var s = '';
  for (var i = 0; i < 8; i++) s += abc.charAt(parseInt(hex.substr(i * 2, 2), 16) % abc.length);
  return s.slice(0, 4) + '-' + s.slice(4);
}
function now() { return Utilities.formatDate(new Date(), TZ, "yyyy-MM-dd'T'HH:mm:ss"); }
function today() { return Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd'); }

function str(v, max, required) {
  var s = (v === undefined || v === null) ? '' : String(v).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim();
  if (s.length > max) s = s.slice(0, max);
  if (required && !s) fail('missing_field');
  return s;
}
function httpsUrl(v) {
  var s = str(v, MAX.url);
  if (!s) return '';
  if (!/^https:\/\/[^\s"'<>]+$/i.test(s)) fail('bad_link');
  return s;
}
function intIn(v, lo, hi, def) {
  if (v === undefined || v === null || v === '') return def;
  var n = Number(v);
  if (!isFinite(n) || Math.floor(n) !== n || n < lo || n > hi) fail('bad_number');
  return n;
}
function price(v) {
  if (v === undefined || v === null || v === '') return '';
  var n = Number(String(v).replace(',', '.'));
  if (!isFinite(n) || n < 0 || n > 1000000) fail('bad_number');
  return String(Math.round(n * 100) / 100);
}
function bool(v) { return v === true || v === 'true' || v === 'yes' || v === 1 || v === '1'; }
function yes(s) { return s === 'yes'; }

/* ---- dates (plain yyyy-mm-dd strings, calendar arithmetic in UTC) */

function parseYmd(s) { var p = s.split('-'); return Date.UTC(+p[0], +p[1] - 1, +p[2]); }
function ymd(ms) { var d = new Date(ms); return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate()); }
function pad(n) { return (n < 10 ? '0' : '') + n; }
function addDays(s, n) { return ymd(parseYmd(s) + n * 86400000); }
function daysBetween(a, b) { return Math.round((parseYmd(b) - parseYmd(a)) / 86400000); }
function isLeap(y) { return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0; }
function validDayMonth(d, m) {
  var max = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1];
  return d >= 1 && d <= max;
}
/** Next occurrence (today counts) of day/month. 29.02 → 28.02 in non-leap years. */
function nextOccurrence(day, month, from) {
  var y = +from.slice(0, 4);
  for (var k = 0; k < 2; k++) {
    var yy = y + k;
    var d = (month === 2 && day === 29 && !isLeap(yy)) ? 28 : day;
    var s = yy + '-' + pad(month) + '-' + pad(d);
    if (s >= from) return s;
  }
  return null;
}

/* ------------------------------------------------------------------ domain */

function groupByView(db, viewKey) { var g = db.find('groups', 'view_key', viewKey); if (!g) fail('group_not_found'); return g; }
function groupByAdmin(db, adminKey) { var g = db.find('groups', 'admin_key', adminKey); if (!g) fail('not_allowed'); return g; }
function listByEdit(db, editKey) { var l = db.find('lists', 'edit_key', editKey); if (!l) fail('list_not_found'); return l; }

function groupEvents(db, groupId, t) {
  return db.filter('group_events', function (e) { return e.group_id === groupId; }).map(function (e) {
    var date = nextOccurrence(+e.day, +e.month, t);
    return { id: e.id, type: e.type, title: e.title, day: +e.day, month: +e.month, date: date, days: daysBetween(t, date) };
  }).sort(function (a, b) { return a.days - b.days; });
}

function listGroups(db, listId) {
  var ids = db.filter('group_lists', function (gl) { return gl.list_id === listId; }).map(function (gl) { return gl.group_id; });
  return db.filter('groups', function (g) { return ids.indexOf(g.id) >= 0; });
}

/** Holidays relevant to a list's owner: own birthday + common holidays of all their groups. */
function ownerEvents(db, list, t) {
  var out = [];
  if (list.event_day && list.event_month) {
    var d = nextOccurrence(+list.event_day, +list.event_month, t);
    out.push({ type: list.event_type || 'birthday', date: d, days: daysBetween(t, d) });
  }
  var seen = {};
  listGroups(db, list.id).forEach(function (g) {
    groupEvents(db, g.id, t).forEach(function (e) {
      if (seen[e.type + e.date]) return;
      seen[e.type + e.date] = true;
      out.push({ type: e.type, title: e.title, date: e.date, days: e.days });
    });
  });
  return out.sort(function (a, b) { return a.days - b.days; });
}

function isGifted(claim, t) { return claim.kind === 'reserve' && claim.event_date && addDays(claim.event_date, GIFTED_AFTER_DAYS) < t; }

/**
 * Status of one item from the claims.
 *  open   – reservations still running
 *  gifted – reservations whose holiday was more than 14 days ago (F30)
 */
function itemStatus(item, claims, t) {
  var qty = Math.max(1, +item.quantity || 1);
  var mine = claims.filter(function (c) { return c.item_id === item.id && c.kind === 'reserve'; });
  var gifted = mine.filter(function (c) { return isGifted(c, t); });
  var open = mine.filter(function (c) { return !isGifted(c, t); });
  return { quantity: qty, open: open, gifted: gifted, available: Math.max(0, qty - open.length - gifted.length), fullyGifted: gifted.length >= qty };
}

function itemOut(item) {
  var links = [];
  try { links = JSON.parse(item.links || '[]'); } catch (e) { links = []; }
  return {
    id: item.id, title: item.title, links: links, price: item.price_eur === '' ? null : Number(item.price_eur),
    imageUrl: item.image_url, comment: item.comment, quantity: Math.max(1, +item.quantity || 1),
    priority: +item.priority || 2, active: yes(item.active), sort: +item.sort || 0, createdAt: item.created_at
  };
}

function sortItems(a, b) { return (a.priority - b.priority) || (a.sort - b.sort) || (a.createdAt < b.createdAt ? -1 : 1); }

function needsFill(list, items, t) {
  if (!list.event_day) return false;
  var d = nextOccurrence(+list.event_day, +list.event_month, t);
  var active = items.filter(function (i) { return yes(i.active); }).length;
  return daysBetween(t, d) <= FILL_REMINDER_DAYS && active < FILL_MIN_ITEMS;
}

function listCore(db, list, t) {
  var evs = ownerEvents(db, list, t);
  var bday = list.event_day ? nextOccurrence(+list.event_day, +list.event_month, t) : null;
  return {
    listId: list.id, name: list.owner_name,
    birthday: list.event_day ? { day: +list.event_day, month: +list.event_month, date: bday, days: daysBetween(t, bday) } : null,
    events: evs, nextEvent: evs[0] || null,
    surprise: yes(list.surprise_mode), lang: list.lang
  };
}

/* ------------------------------------------------------------------ actions */

var WRITE_ACTIONS = {
  createGroup: 1, createList: 1, attachList: 1, saveList: 1, saveItem: 1, deleteItem: 1, setItemActive: 1,
  returnItem: 1, reserve: 1, cancel: 1, adminRemoveClaim: 1, reissueLink: 1, setGroupEvents: 1, renameGroup: 1, detachList: 1
};

var ACTIONS = {

  /** F1 */
  createGroup: function (req, db) {
    var key = PropertiesService.getScriptProperties().getProperty('CREATE_KEY');
    if (!key || req.createKey !== key) fail('not_allowed');
    var g = {
      id: newId(), name: str(req.name, MAX.name, true), view_key: newKey(), admin_key: newKey(),
      santa_enabled: 'no', created_at: now()
    };
    db.insert('groups', g);
    var ev = req.events || ['christmas', 'newyear'];
    ['christmas', 'newyear'].forEach(function (type) {
      if (ev.indexOf(type) >= 0) {
        db.insert('group_events', { id: newId(), group_id: g.id, type: type, day: FIXED_EVENTS[type].day, month: FIXED_EVENTS[type].month, title: '' });
      }
    });
    return { groupId: g.id, name: g.name, viewKey: g.view_key, adminKey: g.admin_key };
  },

  /** Organizer link → which group (used once, then the site keeps the key and removes it from the address bar). */
  resolveAdmin: function (req, db) {
    var g = groupByAdmin(db, req.adminKey);
    return { name: g.name, viewKey: g.view_key };
  },

  /** F2, F3, F11, F17, F21; organizer extras F29/F31 when adminKey matches. */
  getGroup: function (req, db) {
    var t = today();
    var g = groupByView(db, req.viewKey);
    var isAdmin = !!req.adminKey && req.adminKey === g.admin_key;
    var myEdit = (req.editKeys || []).map(String);
    var events = groupEvents(db, g.id, t);
    var listIds = db.filter('group_lists', function (gl) { return gl.group_id === g.id; }).map(function (gl) { return gl.list_id; });
    var lists = db.filter('lists', function (l) { return listIds.indexOf(l.id) >= 0; });
    var allItems = db.all('items');
    var claims = db.all('claims');

    var members = lists.map(function (l) {
      var isMine = myEdit.indexOf(l.edit_key) >= 0;
      var hide = isMine && yes(l.surprise_mode);
      var items = allItems.filter(function (i) { return i.list_id === l.id; });
      var core = listCore(db, l, t);
      // for the group page only the group's own holidays + birthday count
      var evs = [];
      if (core.birthday) evs.push({ type: l.event_type || 'birthday', date: core.birthday.date, days: core.birthday.days });
      events.forEach(function (e) { evs.push({ type: e.type, date: e.date, days: e.days }); });
      evs.sort(function (a, b) { return a.days - b.days; });

      var out = [];
      items.forEach(function (i) {
        var st = itemStatus(i, claims, t);
        if (st.fullyGifted) return;                              // F30: gifted items disappear
        var active = yes(i.active);
        if (!active && (hide || isMine || st.open.length === 0)) return;
        var o = itemOut(i);
        o.quantity = st.quantity - st.gifted.length;
        if (hide) {
          o.hidden = true;                                        // F17
        } else {
          o.reserved = st.open.length;
          o.available = st.available;
          o.removedByOwner = !active;                            // F9
          o.reserveOptions = evs.filter(function (e) { return e.days >= 0; }).slice(0, 4);
          if (isAdmin) o.claims = st.open.map(function (c) { return { id: c.id, eventDate: c.event_date }; });
        }
        out.push(o);
      });
      out.sort(sortItems);
      return {
        listId: l.id, name: l.owner_name, isMine: isMine, surpriseHidden: hide,
        birthday: core.birthday, nextEvent: evs[0] || null,
        needsFill: needsFill(l, items, t), items: out
      };
    });
    members.sort(function (a, b) {
      var da = a.birthday ? a.birthday.days : 9999, dbb = b.birthday ? b.birthday.days : 9999;
      return (da - dbb) || (a.name < b.name ? -1 : 1);
    });
    return {
      today: t,
      group: { id: g.id, name: g.name, isAdmin: isAdmin, events: events },
      members: members
    };
  },

  /** Scenario 2 + F5, F27 */
  createList: function (req, db) {
    var g = groupByView(db, req.viewKey);
    var day = intIn(req.eventDay, 1, 31, null), month = intIn(req.eventMonth, 1, 12, null);
    if ((day === null) !== (month === null)) fail('bad_date');
    if (day !== null && !validDayMonth(day, month)) fail('bad_date');
    var l = {
      id: newId(), owner_name: str(req.name, MAX.name, true), event_type: 'birthday',
      event_day: day === null ? '' : day, event_month: month === null ? '' : month,
      surprise_mode: req.surprise === undefined || bool(req.surprise) ? 'yes' : 'no',
      edit_key: newKey(), lang: str(req.lang, 2) || 'ru', created_at: now()
    };
    db.insert('lists', l);
    db.insert('group_lists', { group_id: g.id, list_id: l.id, created_at: now() });
    return { listId: l.id, editKey: l.edit_key, name: l.owner_name };
  },

  /** F4: same list in another group. */
  attachList: function (req, db) {
    var g = groupByView(db, req.viewKey);
    var l = listByEdit(db, req.editKey);
    var exists = db.filter('group_lists', function (gl) { return gl.group_id === g.id && gl.list_id === l.id; }).length > 0;
    if (!exists) db.insert('group_lists', { group_id: g.id, list_id: l.id, created_at: now() });
    return { listId: l.id, name: l.owner_name, alreadyMember: exists };
  },

  /** Owner leaves a group (the list itself stays). */
  detachList: function (req, db) {
    var g = groupByView(db, req.viewKey);
    var l = listByEdit(db, req.editKey);
    db.remove('group_lists', db.filter('group_lists', function (gl) { return gl.group_id === g.id && gl.list_id === l.id; }));
    return { left: true };
  },

  /** Owner view of the own list (F9, F17, F21, F30). */
  getList: function (req, db) {
    var t = today();
    var l = listByEdit(db, req.editKey);
    var hide = yes(l.surprise_mode);
    var claims = db.all('claims');
    var items = db.filter('items', function (i) { return i.list_id === l.id; });
    var active = [], inactive = [], gifted = [];
    items.forEach(function (i) {
      var st = itemStatus(i, claims, t);
      var o = itemOut(i);
      o.giftedCount = st.gifted.length;
      if (!hide) o.reserved = st.open.length;
      if (st.fullyGifted) gifted.push(o);
      else if (yes(i.active)) active.push(o);
      else inactive.push(o);
    });
    [active, inactive, gifted].forEach(function (a) { a.sort(sortItems); });
    var core = listCore(db, l, t);
    core.groups = listGroups(db, l.id).map(function (g) { return { name: g.name, viewKey: g.view_key }; });
    core.items = active; core.inactive = inactive; core.gifted = gifted;
    core.needsFill = needsFill(l, items, t);
    core.today = t;
    return core;
  },

  /** F5 */
  saveList: function (req, db) {
    var l = listByEdit(db, req.editKey);
    if (req.name !== undefined) l.owner_name = str(req.name, MAX.name, true);
    if (req.eventDay !== undefined || req.eventMonth !== undefined) {
      var day = intIn(req.eventDay, 1, 31, null), month = intIn(req.eventMonth, 1, 12, null);
      if ((day === null) !== (month === null)) fail('bad_date');
      if (day !== null && !validDayMonth(day, month)) fail('bad_date');
      l.event_day = day === null ? '' : day; l.event_month = month === null ? '' : month;
    }
    if (req.surprise !== undefined) l.surprise_mode = bool(req.surprise) ? 'yes' : 'no';
    if (req.lang !== undefined) l.lang = str(req.lang, 2);
    db.update('lists', l);
    return { saved: true };
  },

  /** F6–F8: create or update an item. */
  saveItem: function (req, db) {
    var l = listByEdit(db, req.editKey);
    var it = req.item || {};
    var links = (it.links || []).map(httpsUrl).filter(function (s) { return s; }).slice(0, MAX.links);
    var fields = {
      title: str(it.title, MAX.title, true),
      links: JSON.stringify(links),
      price_eur: price(it.price),
      image_url: httpsUrl(it.imageUrl),
      comment: str(it.comment, MAX.comment),
      quantity: intIn(it.quantity, 1, 99, 1),
      priority: intIn(it.priority, 1, 3, 2)
    };
    if (it.id) {
      var item = db.find('items', 'id', it.id);
      if (!item || item.list_id !== l.id) fail('item_not_found');
      Object.keys(fields).forEach(function (k) { item[k] = fields[k]; });
      db.update('items', item);
      return { itemId: item.id };
    }
    var n = db.filter('items', function (i) { return i.list_id === l.id; }).length;
    if (n >= 200) fail('too_many_items');
    var o = { id: newId(), list_id: l.id, is_hint: 'no', active: 'yes', sort: n + 1, created_at: now() };
    Object.keys(fields).forEach(function (k) { o[k] = fields[k]; });
    db.insert('items', o);
    return { itemId: o.id };
  },

  /** F9: reserved items are only switched off, so givers see "owner removed it". */
  deleteItem: function (req, db) {
    var l = listByEdit(db, req.editKey);
    var item = db.find('items', 'id', req.itemId);
    if (!item || item.list_id !== l.id) fail('item_not_found');
    var claims = db.filter('claims', function (c) { return c.item_id === item.id; });
    if (claims.length) {
      item.active = 'no';
      db.update('items', item);
      return { deleted: false, deactivated: true };
    }
    db.remove('items', [item]);
    return { deleted: true };
  },

  /** F9: "no longer wanted" / back to the list. */
  setItemActive: function (req, db) {
    var l = listByEdit(db, req.editKey);
    var item = db.find('items', 'id', req.itemId);
    if (!item || item.list_id !== l.id) fail('item_not_found');
    item.active = bool(req.active) ? 'yes' : 'no';
    db.update('items', item);
    return { active: yes(item.active) };
  },

  /** F30: owner did not get it → back to the list (gifted reservations are deleted). */
  returnItem: function (req, db) {
    var t = today();
    var l = listByEdit(db, req.editKey);
    var item = db.find('items', 'id', req.itemId);
    if (!item || item.list_id !== l.id) fail('item_not_found');
    db.remove('claims', db.filter('claims', function (c) { return c.item_id === item.id && isGifted(c, t); }));
    if (!yes(item.active)) { item.active = 'yes'; db.update('items', item); }
    return { returned: true };
  },

  /** F10, F30 */
  reserve: function (req, db) {
    var t = today();
    var g = groupByView(db, req.viewKey);
    var item = db.find('items', 'id', req.itemId);
    if (!item) fail('item_not_found');
    var inGroup = db.filter('group_lists', function (gl) { return gl.group_id === g.id && gl.list_id === item.list_id; }).length > 0;
    if (!inGroup) fail('item_not_found');
    if (!yes(item.active)) fail('item_not_available');
    var list = db.find('lists', 'id', item.list_id);
    var options = [];
    if (list.event_day) options.push(nextOccurrence(+list.event_day, +list.event_month, t));
    groupEvents(db, g.id, t).forEach(function (e) { options.push(e.date); });
    options.sort();
    var eventDate = req.eventDate ? String(req.eventDate) : options[0];
    if (!eventDate || options.indexOf(eventDate) < 0) fail('bad_event');
    var st = itemStatus(item, db.all('claims'), t);                   // re-check inside the lock
    if (st.available < 1) fail('already_reserved');
    var code;
    do { code = newCancelCode(); } while (db.find('claims', 'cancel_code', code));
    var c = {
      id: newId(), item_id: item.id, kind: 'reserve', event_date: eventDate, amount_eur: '', giver_name: '',
      note: '', cancel_code: code, email: '', remind_days: '', created_at: now()
    };
    db.insert('claims', c);
    return { claimId: c.id, cancelCode: code, eventDate: eventDate, itemTitle: item.title, ownerName: list.owner_name };
  },

  /** F12: cancel with the cancel code (works from any device). */
  cancel: function (req, db) {
    var code = String(req.cancelCode || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (code.length !== 8) fail('bad_code');
    code = code.slice(0, 4) + '-' + code.slice(4);
    var c = db.find('claims', 'cancel_code', code);
    if (!c) fail('bad_code');
    var item = db.find('items', 'id', c.item_id);
    db.remove('claims', [c]);
    return { cancelled: true, claimId: c.id, itemTitle: item ? item.title : '' };
  },

  /** F31: organizer removes any reservation (never sees who made it). */
  adminRemoveClaim: function (req, db) {
    var g = groupByAdmin(db, req.adminKey);
    var c = db.find('claims', 'id', req.claimId);
    if (!c) fail('claim_not_found');
    var item = db.find('items', 'id', c.item_id);
    var inGroup = item && db.filter('group_lists', function (gl) { return gl.group_id === g.id && gl.list_id === item.list_id; }).length > 0;
    if (!inGroup) fail('not_allowed');
    db.remove('claims', [c]);
    return { removed: true };
  },

  /** F29: new personal link; the old one stops working. */
  reissueLink: function (req, db) {
    var g = groupByAdmin(db, req.adminKey);
    var inGroup = db.filter('group_lists', function (gl) { return gl.group_id === g.id && gl.list_id === String(req.listId); }).length > 0;
    if (!inGroup) fail('not_allowed');
    var l = db.find('lists', 'id', req.listId);
    l.edit_key = newKey();
    db.update('lists', l);
    return { editKey: l.edit_key, name: l.owner_name };
  },

  /** F3: organizer switches the common holidays on/off. */
  setGroupEvents: function (req, db) {
    var g = groupByAdmin(db, req.adminKey);
    var want = (req.events || []).filter(function (x) { return FIXED_EVENTS[x]; });
    var have = db.filter('group_events', function (e) { return e.group_id === g.id; });
    db.remove('group_events', have.filter(function (e) { return want.indexOf(e.type) < 0; }));
    want.forEach(function (type) {
      if (!have.some(function (e) { return e.type === type; })) {
        db.insert('group_events', { id: newId(), group_id: g.id, type: type, day: FIXED_EVENTS[type].day, month: FIXED_EVENTS[type].month, title: '' });
      }
    });
    return { events: want };
  },

  renameGroup: function (req, db) {
    var g = groupByAdmin(db, req.adminKey);
    g.name = str(req.name, MAX.name, true);
    db.update('groups', g);
    return { name: g.name };
  }
};

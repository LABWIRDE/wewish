/* WeWish — single-page site. Plain JavaScript, no build step.
 * Routes (address after #):
 *   /                      home: my groups and lists
 *   /new/<createKey>       create a group (key is stored, then removed from the address bar)
 *   /g/<viewKey>           group page
 *   /g/<viewKey>/<listId>  one member's list inside the group
 *   /edit/<editKey>        personal link → stored, address becomes /my/<listId>  (F28)
 *   /my/<listId>           edit my list
 *   /admin/<adminKey>      organizer link → stored, address becomes /g/<viewKey>
 *   /privacy               data protection
 */
(function () {
  'use strict';

  var CFG = window.WEWISH_CONFIG || {};
  var LANGS = ['ru', 'de', 'en'];
  var app = document.getElementById('app');

  /* ---------------------------------------------------------------- storage (only keys + language) */

  var mem = {};
  function load() {
    var d;
    try { d = JSON.parse(localStorage.getItem('wewish') || '{}'); } catch (e) { d = mem; }
    d.lists = d.lists || {};     // listId -> {editKey, name}
    d.groups = d.groups || {};   // viewKey -> {name, adminKey?}
    d.claims = d.claims || {};   // claimId -> {code, itemId, viewKey, title, owner, eventDate}
    return d;
  }
  function save(d) { mem = d; try { localStorage.setItem('wewish', JSON.stringify(d)); } catch (e) { /* private mode */ } }
  function update(fn) { var d = load(); fn(d); save(d); return d; }

  /* ---------------------------------------------------------------- language */

  function detectLang() {
    var s = load().lang;
    if (LANGS.indexOf(s) >= 0) return s;
    var nav = (navigator.language || 'ru').slice(0, 2).toLowerCase();
    return LANGS.indexOf(nav) >= 0 ? nav : 'ru';
  }
  var lang = detectLang();
  function t(key, vars) {
    var dict = (window.WEWISH_I18N || {})[lang] || {};
    var s = dict[key];
    if (s === undefined) s = ((window.WEWISH_I18N || {}).ru || {})[key];
    if (s === undefined) s = key;
    if (typeof s === 'function') return s(vars || {});
    return String(s).replace(/\{(\w+)\}/g, function (_, k) { return vars && vars[k] !== undefined ? vars[k] : ''; });
  }
  function setLang(l) {
    lang = l;
    update(function (d) { d.lang = l; });
    document.documentElement.lang = l;
    render();
  }

  /* ---------------------------------------------------------------- DOM helper (all text via textContent) */

  function h(tag, props) {
    var el = document.createElement(tag);
    props = props || {};
    Object.keys(props).forEach(function (k) {
      var v = props[k];
      if (v === undefined || v === null || v === false) return;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2), v);
      else if (k === 'value') el.value = v;
      else if (k === 'checked' || k === 'selected' || k === 'disabled') el[k] = !!v;
      else el.setAttribute(k, v === true ? '' : v);
    });
    for (var i = 2; i < arguments.length; i++) append(el, arguments[i]);
    return el;
  }
  function append(el, c) {
    if (c === null || c === undefined || c === false) return;
    if (Array.isArray(c)) { c.forEach(function (x) { append(el, x); }); return; }
    el.appendChild(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c);
  }
  function fill(el, kids) { el.replaceChildren(); append(el, kids); }
  function isHttps(u) { return /^https:\/\/[^\s"'<>]+$/i.test(u || ''); }

  /* ---------------------------------------------------------------- API */

  var cache = {};
  var CACHE_MS = 20000;
  var busy = 0;
  function spinner(on) {
    busy += on ? 1 : -1;
    document.body.classList.toggle('loading', busy > 0);
  }
  function api(action, body, opts) {
    opts = opts || {};
    var payload = JSON.stringify(Object.assign({ action: action }, body || {}));
    if (opts.cache && cache[payload] && Date.now() - cache[payload].at < CACHE_MS) return Promise.resolve(cache[payload].data);
    if (!opts.cache) cache = {};
    spinner(true);
    // text/plain = "simple" request: no CORS preflight, which Apps Script cannot answer
    return fetch(CFG.apiUrl, { method: 'POST', body: payload, headers: { 'Content-Type': 'text/plain;charset=utf-8' }, redirect: 'follow' })
      .then(function (r) { return r.json(); })
      .catch(function () { return { ok: false, error: 'network' }; })
      .then(function (res) {
        spinner(false);
        if (!res.ok) { var e = new Error(res.error); e.code = res.error; throw e; }
        if (opts.cache) cache[payload] = { at: Date.now(), data: res.data };
        return res.data;
      });
  }

  /* ---------------------------------------------------------------- links, dates */

  function base() { return location.origin + location.pathname; }
  function groupLink(viewKey) { return base() + '#/g/' + viewKey; }
  function editLink(editKey) { return base() + '#/edit/' + editKey; }
  function adminLink(adminKey) { return base() + '#/admin/' + adminKey; }
  function go(hash) { location.hash = hash; }
  function replaceHash(hash) { history.replaceState(null, '', base() + hash); }

  function fmtDate(ymd) { var p = ymd.split('-'); return p[2] + '.' + p[1] + '.'; }
  function fmtDateY(ymd) { var p = ymd.split('-'); return p[2] + '.' + p[1] + '.' + p[0].slice(2); }
  function eventIcon(type) { return { birthday: '🎂', christmas: '🎄', newyear: '🥂' }[type] || '🎁'; }
  function eventName(e) { return e.title || t('event_' + e.type); }
  function daysText(n) { return n === 0 ? t('today') : t('in_days', { n: n }); }
  function themeFor(ev) { document.body.dataset.theme = ev && ev.days <= 45 ? ev.type : 'default'; }
  function euro(n) { return (Math.round(n * 100) / 100).toLocaleString(lang === 'en' ? 'en-GB' : 'de-DE', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 }) + ' €'; }

  /* ---------------------------------------------------------------- UI pieces */

  function toast(msg, kind) {
    var el = h('div', { class: 'toast ' + (kind || ''), role: 'status', text: msg });
    document.body.appendChild(el);
    setTimeout(function () { el.classList.add('show'); }, 10);
    setTimeout(function () { el.classList.remove('show'); setTimeout(function () { el.remove(); }, 300); }, 3500);
  }
  function errorText(e) { return t('err_' + (e && e.code || 'server_error')); }
  function showError(e) { toast(errorText(e), 'bad'); }

  function modal(title, content, opts) {
    opts = opts || {};
    var close = function () { wrap.remove(); document.removeEventListener('keydown', onKey); if (opts.onClose) opts.onClose(); };
    var onKey = function (ev) { if (ev.key === 'Escape') close(); };
    var wrap = h('div', { class: 'modal-wrap', onclick: function (ev) { if (ev.target === wrap) close(); } },
      h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
        h('div', { class: 'modal-head' }, h('h2', { text: title }), h('button', { class: 'icon-btn', 'aria-label': t('close'), onclick: close, text: '✕' })),
        h('div', { class: 'modal-body' }, content)));
    document.addEventListener('keydown', onKey);
    document.body.appendChild(wrap);
    var f = wrap.querySelector('input, select, textarea');
    if (f) setTimeout(function () { f.focus(); }, 50);
    return close;
  }

  function copy(text) {
    var done = function () { toast(t('copied')); };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, function () { fallbackCopy(text); done(); });
    } else { fallbackCopy(text); done(); }
  }
  function fallbackCopy(text) {
    var ta = h('textarea', { value: text, style: 'position:fixed;top:-100px' });
    document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); } catch (e) { /* ignore */ }
    ta.remove();
  }

  /** Share sheet: system share where available, plus WhatsApp / Telegram / copy. */
  function shareButtons(text, url, primaryLabel) {
    var full = text ? text + '\n' + url : url;
    return h('div', { class: 'share-row' },
      navigator.share ? h('button', { class: 'btn primary', onclick: function () { navigator.share({ text: text, url: url }).catch(function () {}); }, text: primaryLabel || t('share') }) : null,
      h('a', { class: 'btn', href: 'https://wa.me/?text=' + encodeURIComponent(full), target: '_blank', rel: 'noopener noreferrer', text: 'WhatsApp' }),
      h('a', { class: 'btn', href: 'https://t.me/share/url?url=' + encodeURIComponent(url) + '&text=' + encodeURIComponent(text || ''), target: '_blank', rel: 'noopener noreferrer', text: 'Telegram' }),
      h('button', { class: 'btn', onclick: function () { copy(url); }, text: t('copy') }));
  }

  function shareGroup(name, viewKey) {
    modal(t('share_group_title'), [
      h('p', { text: t('share_group_text') }),
      h('p', { class: 'link-box', text: groupLink(viewKey) }),
      shareButtons(t('share_group_msg', { name: name }), groupLink(viewKey))
    ]);
  }

  /** F27: "Save your link" screen. */
  function saveLinkScreen(opts) {
    return h('section', { class: 'card save-link' },
      h('div', { class: 'big-icon', text: '🔑' }),
      h('h2', { text: opts.title }),
      h('p', { text: opts.text }),
      h('p', { class: 'link-box', text: opts.url }),
      shareButtons(opts.shareText, opts.url, t('send_to_self')),
      opts.next ? h('button', { class: 'btn primary wide', onclick: opts.next, text: opts.nextLabel }) : null);
  }

  function header(title, opts) {
    opts = opts || {};
    return h('header', { class: 'top' },
      h('a', { class: 'logo', href: '#/', 'aria-label': 'WeWish' }, h('span', { text: '🎁' }), ' WeWish'),
      h('div', { class: 'top-right' },
        h('div', { class: 'lang', role: 'group', 'aria-label': t('language') },
          LANGS.map(function (l) {
            return h('button', { class: l === lang ? 'on' : '', 'aria-pressed': l === lang ? 'true' : 'false', onclick: function () { setLang(l); }, text: l.toUpperCase() });
          }))),
      title ? h('h1', { text: title }) : null,
      opts.sub ? h('p', { class: 'sub' }, opts.sub) : null);
  }

  function footer() {
    var op = CFG.operator || '';
    return h('footer', {}, h('a', { href: '#/privacy', text: t('privacy') }),
      isHttps(CFG.impressumUrl) ? [' · ', h('a', { href: CFG.impressumUrl, target: '_blank', rel: 'noopener', text: 'Impressum' })] : null,
      ' · WeWish' + (op ? ' · ' + op : ''));
  }

  function dayMonthFields(day, month) {
    var dSel = h('select', { name: 'day', required: true, 'aria-label': t('day') },
      h('option', { value: '', text: t('day') }),
      Array.from({ length: 31 }, function (_, i) { return h('option', { value: i + 1, selected: +day === i + 1, text: i + 1 }); }));
    var mSel = h('select', { name: 'month', required: true, 'aria-label': t('month') },
      h('option', { value: '', text: t('month') }),
      t('months').split(',').map(function (m, i) { return h('option', { value: i + 1, selected: +month === i + 1, text: m }); }));
    return h('div', { class: 'row2' }, dSel, mSel);
  }

  function field(label, input, hint) {
    return h('label', { class: 'field' }, h('span', { class: 'label', text: label }), input, hint ? h('span', { class: 'hint', text: hint }) : null);
  }

  function priorityBadge(p) {
    return h('span', { class: 'prio prio' + p, text: t('prio' + p) });
  }

  /* ---------------------------------------------------------------- views */

  function viewHome() {
    themeFor(null);
    var d = load();
    var groups = Object.keys(d.groups);
    var lists = Object.keys(d.lists);
    var pasteInput = h('input', { type: 'url', placeholder: t('paste_placeholder'), 'aria-label': t('paste_label') });
    var main = h('main', {},
      header(null),
      h('section', { class: 'hero' }, h('h1', { text: t('home_title') }), h('p', { text: t('home_text') })),
      lists.length ? h('section', { class: 'card' }, h('h2', { text: t('my_lists') }),
        lists.map(function (id) { return h('a', { class: 'row-link', href: '#/my/' + id }, h('span', { text: '📝 ' + d.lists[id].name }), h('span', { text: '›' })); })) : null,
      groups.length ? h('section', { class: 'card' }, h('h2', { text: t('my_groups') }),
        groups.map(function (k) { return h('a', { class: 'row-link', href: '#/g/' + k }, h('span', { text: '👨‍👩‍👧 ' + d.groups[k].name + (d.groups[k].adminKey ? ' · ' + t('organizer') : '') }), h('span', { text: '›' })); })) : null,
      h('section', { class: 'card' },
        h('h2', { text: t('paste_title') }),
        h('p', { class: 'muted', text: t('paste_text') }),
        h('form', { class: 'inline', onsubmit: function (ev) {
          ev.preventDefault();
          var v = pasteInput.value.trim();
          var i = v.indexOf('#/');
          if (i < 0) { toast(t('err_bad_paste'), 'bad'); return; }
          location.hash = v.slice(i + 1);
        } }, pasteInput, h('button', { class: 'btn primary', text: t('open') }))),
      d.createKey ? h('section', { class: 'card' }, h('a', { class: 'btn primary wide', href: '#/new', text: t('create_group') })) : null,
      footer());
    return main;
  }

  function viewNewGroup(createKey) {
    themeFor(null);
    if (createKey) {
      update(function (d) { d.createKey = createKey; });
      replaceHash('#/new');
    }
    var d = load();
    if (!d.createKey) return h('main', {}, header(t('create_group')), h('section', { class: 'card' }, h('p', { text: t('need_create_link') })), footer());
    var name = h('input', { name: 'name', required: true, maxlength: 60, placeholder: t('group_name_ph') });
    var xmas = h('input', { type: 'checkbox', checked: true });
    var ny = h('input', { type: 'checkbox', checked: true });
    var main = h('main', {}, header(t('create_group')));
    var form = h('form', { class: 'card', onsubmit: function (ev) {
      ev.preventDefault();
      var events = []; if (xmas.checked) events.push('christmas'); if (ny.checked) events.push('newyear');
      api('createGroup', { createKey: load().createKey, name: name.value, events: events }).then(function (g) {
        update(function (s) { s.groups[g.viewKey] = { name: g.name, adminKey: g.adminKey }; });
        main.replaceChildren(header(t('group_created', { name: g.name })),
          saveLinkScreen({
            title: t('save_admin_title'), text: t('save_admin_text'), url: adminLink(g.adminKey),
            shareText: t('save_admin_msg', { name: g.name }),
            next: function () { go('/g/' + g.viewKey); }, nextLabel: t('to_group')
          }), footer());
      }).catch(showError);
    } },
      field(t('group_name'), name),
      h('fieldset', {}, h('legend', { text: t('group_events') }),
        h('label', { class: 'check' }, xmas, ' ' + eventIcon('christmas') + ' ' + t('event_christmas') + ' (25.12.)'),
        h('label', { class: 'check' }, ny, ' ' + eventIcon('newyear') + ' ' + t('event_newyear') + ' (31.12.)')),
      h('button', { class: 'btn primary wide', text: t('create') }));
    main.appendChild(form);
    main.appendChild(footer());
    return main;
  }

  function viewAdmin(adminKey) {
    var main = h('main', {}, header(null), h('p', { class: 'center muted', text: t('loading') }));
    api('resolveAdmin', { adminKey: adminKey }).then(function (r) {
      update(function (d) { d.groups[r.viewKey] = { name: r.name, adminKey: adminKey }; });
      replaceHash('#/g/' + r.viewKey);
      render();
    }).catch(function (e) { main.replaceChildren(header(null), errorCard(e)); });
    return main;
  }

  function viewEditLink(editKey) {
    var main = h('main', {}, header(null), h('p', { class: 'center muted', text: t('loading') }));
    api('getList', { editKey: editKey }).then(function (l) {
      update(function (d) {
        // a reissued link replaces the old key of the same list
        d.lists[l.listId] = { editKey: editKey, name: l.name };
        (l.groups || []).forEach(function (g) { if (!d.groups[g.viewKey]) d.groups[g.viewKey] = { name: g.name }; });
      });
      replaceHash('#/my/' + l.listId);
      render();
    }).catch(function (e) { main.replaceChildren(header(null), errorCard(e)); });
    return main;
  }

  function errorCard(e) {
    return h('section', { class: 'card' }, h('p', { text: errorText(e) }), h('a', { class: 'btn', href: '#/', text: t('home') }));
  }

  /* ---- group page */

  function myEditKeys() { var d = load(); return Object.keys(d.lists).map(function (id) { return d.lists[id].editKey; }); }

  function viewGroup(viewKey, memberId) {
    var main = h('main', {}, header(null), h('p', { class: 'center muted', text: t('loading') }));
    var d0 = load();
    var adminKey = d0.groups[viewKey] && d0.groups[viewKey].adminKey;
    api('getGroup', { viewKey: viewKey, editKeys: myEditKeys(), adminKey: adminKey }, { cache: true }).then(function (data) {
      update(function (d) {
        d.groups[viewKey] = Object.assign(d.groups[viewKey] || {}, { name: data.group.name });
        // forget my reservations that no longer exist (cancelled elsewhere or removed by organizer)
        var reservedIds = {};
        data.members.forEach(function (m) { m.items.forEach(function (i) { if (i.reserved) reservedIds[i.id] = true; }); });
        Object.keys(d.claims).forEach(function (cid) {
          var c = d.claims[cid];
          if (c.viewKey === viewKey && !reservedIds[c.itemId] && !isOwnHidden(data, c.itemId)) delete d.claims[cid];
        });
      });
      var member = memberId && data.members.filter(function (m) { return m.listId === memberId; })[0];
      fill(main, member ? memberPage(data, viewKey, member) : groupPage(data, viewKey));
    }).catch(function (e) {
      if (e.code === 'group_not_found') update(function (d) { delete d.groups[viewKey]; });
      main.replaceChildren(header(null), errorCard(e));
    });
    return main;
  }
  function isOwnHidden(data, itemId) {
    return data.members.some(function (m) { return m.surpriseHidden && m.items.some(function (i) { return i.id === itemId; }); });
  }

  function groupPage(data, viewKey) {
    var g = data.group;
    var d = load();
    var nearest = [].concat(g.events, data.members.map(function (m) { return m.nextEvent; }).filter(Boolean))
      .sort(function (a, b) { return a.days - b.days; })[0];
    themeFor(nearest);
    var mine = data.members.filter(function (m) { return m.isMine; });
    var memberIds = data.members.map(function (m) { return m.listId; });
    var notHere = Object.keys(d.lists).filter(function (id) { return memberIds.indexOf(id) < 0; });

    var out = [
      header(g.name, { sub: h('button', { class: 'btn small', onclick: function () { shareGroup(g.name, viewKey); }, text: '📤 ' + t('invite') }) }),
      g.events.length ? h('section', { class: 'events' }, g.events.map(function (e) {
        return h('div', { class: 'event ev-' + e.type }, h('span', { class: 'ev-icon', text: eventIcon(e.type) }),
          h('span', { class: 'ev-name', text: eventName(e) }), h('span', { class: 'ev-days', text: daysText(e.days) }));
      })) : null
    ];

    if (!mine.length) out.push(joinCard(viewKey, notHere, d));

    out.push(h('section', { class: 'members' },
      data.members.length ? null : h('p', { class: 'muted center', text: t('no_members') }),
      data.members.map(function (m) { return memberCard(m, viewKey, g); })));

    out.push(cancelByCodeCard());
    if (g.isAdmin) out.push(adminCard(data, viewKey));
    out.push(footer());
    return out;
  }

  function joinCard(viewKey, notHere, d) {
    var card = h('section', { class: 'card join' }, h('h2', { text: t('join_title') }));
    notHere.forEach(function (id) {
      card.appendChild(h('button', { class: 'btn wide', onclick: function () {
        api('attachList', { viewKey: viewKey, editKey: d.lists[id].editKey }).then(function () { toast(t('list_added')); render(); }).catch(showError);
      }, text: t('add_my_list', { name: d.lists[id].name }) }));
    });
    var name = h('input', { name: 'name', required: true, maxlength: 60, placeholder: t('your_name_ph'), autocomplete: 'given-name' });
    var dm = dayMonthFields();
    var surprise = h('input', { type: 'checkbox', checked: true });
    var form = h('form', { class: 'stack', onsubmit: function (ev) {
      ev.preventDefault();
      api('createList', { viewKey: viewKey, name: name.value, eventDay: dm.querySelector('[name=day]').value, eventMonth: dm.querySelector('[name=month]').value, surprise: surprise.checked, lang: lang })
        .then(function (l) {
          update(function (s) { s.lists[l.listId] = { editKey: l.editKey, name: l.name }; });
          var main = document.querySelector('main');
          main.replaceChildren(header(t('list_created')), saveLinkScreen({
            title: t('save_list_title'), text: t('save_list_text'), url: editLink(l.editKey),
            shareText: t('save_list_msg'), next: function () { go('/my/' + l.listId); }, nextLabel: t('fill_list')
          }), footer());
          window.scrollTo(0, 0);
        }).catch(showError);
    } },
      field(t('your_name'), name),
      field(t('your_birthday'), dm, t('no_year')),
      h('label', { class: 'check' }, surprise, ' ' + t('surprise_label')),
      h('p', { class: 'hint', text: t('surprise_hint') }),
      h('button', { class: 'btn primary wide', text: t('create_my_list') }));
    var haveLink = h('details', {}, h('summary', { text: t('have_link') }), pasteLinkForm(function (editKey) {
      api('attachList', { viewKey: viewKey, editKey: editKey }).then(function (r) {
        update(function (s) { s.lists[r.listId] = { editKey: editKey, name: r.name }; });
        toast(t('list_added')); render();
      }).catch(showError);
    }));
    if (notHere.length) card.appendChild(h('p', { class: 'muted center', text: t('or_new_list') }));
    card.appendChild(form);
    card.appendChild(haveLink);
    return card;
  }

  function pasteLinkForm(onKey) {
    var inp = h('input', { type: 'url', placeholder: t('personal_link_ph'), 'aria-label': t('personal_link') });
    return h('form', { class: 'inline', onsubmit: function (ev) {
      ev.preventDefault();
      var m = inp.value.match(/#\/edit\/([A-Za-z0-9]+)/);
      if (!m) { toast(t('err_bad_paste'), 'bad'); return; }
      onKey(m[1]);
    } }, inp, h('button', { class: 'btn primary', text: t('add') }));
  }

  function memberCard(m, viewKey, g) {
    var bd = m.birthday;
    var count = m.items.length;
    var card = h('a', { class: 'member card' + (m.isMine ? ' mine' : ''), href: '#/g/' + viewKey + '/' + m.listId },
      h('div', { class: 'member-top' },
        h('div', {},
          h('div', { class: 'member-name', text: m.name + (m.isMine ? ' · ' + t('you') : '') }),
          bd ? h('div', { class: 'muted', text: eventIcon('birthday') + ' ' + fmtDate(bd.date) + ' · ' + daysText(bd.days) }) : null),
        h('div', { class: 'count', text: t('n_wishes', { n: count }) })),
      m.needsFill ? h('div', { class: 'banner', onclick: function (ev) { ev.preventDefault(); } },
        h('span', { text: m.isMine ? t('fill_banner_mine') : t('fill_banner_other', { name: m.name }) }),
        m.isMine ? h('span', { class: 'btn small primary', onclick: function (ev) { ev.preventDefault(); go('/my/' + m.listId); }, text: t('fill_list') })
          : h('span', { class: 'btn small', onclick: function (ev) { ev.preventDefault(); remindInChat(m, viewKey); }, text: t('remind_chat') })) : null);
    return card;
  }

  function remindInChat(m, viewKey) {
    var text = t('remind_msg', { name: m.name, n: m.birthday ? m.birthday.days : '' });
    modal(t('remind_chat'), [h('p', { class: 'quote', text: text }), shareButtons(text, groupLink(viewKey))]);
  }

  function cancelByCodeCard() {
    var inp = h('input', { placeholder: 'ABCD-EF23', maxlength: 12, autocapitalize: 'characters', 'aria-label': t('cancel_code') });
    return h('details', { class: 'card small-card' }, h('summary', { text: t('cancel_by_code') }),
      h('form', { class: 'inline', onsubmit: function (ev) {
        ev.preventDefault();
        doCancel(inp.value);
      } }, inp, h('button', { class: 'btn', text: t('cancel_reservation') })));
  }

  function doCancel(code) {
    return api('cancel', { cancelCode: code }).then(function (r) {
      update(function (d) { delete d.claims[r.claimId]; });
      toast(t('cancelled', { title: r.itemTitle }));
      render();
    }).catch(showError);
  }

  /* ---- organizer (F3, F29, F31) */

  function adminCard(data, viewKey) {
    var adminKey = load().groups[viewKey].adminKey;
    var types = data.group.events.map(function (e) { return e.type; });
    var xmas = h('input', { type: 'checkbox', checked: types.indexOf('christmas') >= 0 });
    var ny = h('input', { type: 'checkbox', checked: types.indexOf('newyear') >= 0 });
    var saveEvents = function () {
      var ev = []; if (xmas.checked) ev.push('christmas'); if (ny.checked) ev.push('newyear');
      api('setGroupEvents', { adminKey: adminKey, events: ev }).then(function () { toast(t('saved')); render(); }).catch(showError);
    };
    xmas.addEventListener('change', saveEvents); ny.addEventListener('change', saveEvents);
    return h('details', { class: 'card admin' },
      h('summary', { text: '🛠 ' + t('organizer_tools') }),
      h('p', { class: 'muted', text: t('organizer_hint') }),
      h('h3', { text: t('group_events') }),
      h('label', { class: 'check' }, xmas, ' ' + t('event_christmas')),
      h('label', { class: 'check' }, ny, ' ' + t('event_newyear')),
      h('h3', { text: t('reissue_title') }),
      h('p', { class: 'muted', text: t('reissue_text') }),
      data.members.map(function (m) {
        return h('div', { class: 'row-between' }, h('span', { text: m.name }),
          h('button', { class: 'btn small', onclick: function () { reissue(adminKey, m); }, text: t('reissue_btn') }));
      }),
      h('h3', { text: t('organizer_link') }),
      h('p', { class: 'muted', text: t('organizer_link_text') }),
      shareButtons(t('save_admin_msg', { name: data.group.name }), adminLink(adminKey), t('send_to_self')));
  }

  function reissue(adminKey, m) {
    var close = modal(t('reissue_title'), [
      h('p', { text: t('reissue_confirm', { name: m.name }) }),
      h('button', { class: 'btn primary wide', onclick: function () {
        api('reissueLink', { adminKey: adminKey, listId: m.listId }).then(function (r) {
          close();
          modal(t('reissue_done', { name: r.name }), [
            h('p', { text: t('reissue_send', { name: r.name }) }),
            h('p', { class: 'link-box', text: editLink(r.editKey) }),
            shareButtons(t('reissue_msg', { name: r.name }), editLink(r.editKey))]);
        }).catch(showError);
      }, text: t('reissue_btn') })]);
  }

  /* ---- one member's list in a group */

  function memberPage(data, viewKey, m) {
    themeFor(m.nextEvent);
    var d = load();
    var myClaims = {};
    Object.keys(d.claims).forEach(function (cid) { var c = d.claims[cid]; if (c.viewKey === viewKey) (myClaims[c.itemId] = myClaims[c.itemId] || []).push(Object.assign({ id: cid }, c)); });
    var bd = m.birthday;
    var out = [
      header(m.name, { sub: [h('a', { class: 'back', href: '#/g/' + viewKey, text: '‹ ' + data.group.name }),
        bd ? h('span', { class: 'muted', text: ' · ' + eventIcon('birthday') + ' ' + fmtDate(bd.date) + ' · ' + daysText(bd.days) }) : null] })
    ];
    if (m.isMine) {
      out.push(h('section', { class: 'card note' },
        h('p', { text: m.surpriseHidden ? t('mine_surprise_note') : t('mine_note') }),
        h('a', { class: 'btn primary', href: '#/my/' + m.listId, text: t('edit_my_list') })));
    }
    if (m.needsFill && !m.isMine) {
      out.push(h('div', { class: 'banner' }, h('span', { text: t('fill_banner_other', { name: m.name }) }),
        h('button', { class: 'btn small', onclick: function () { remindInChat(m, viewKey); }, text: t('remind_chat') })));
    }
    if (!m.items.length) out.push(h('p', { class: 'muted center', text: t('empty_list_other') }));
    out.push(h('section', { class: 'items' }, m.items.map(function (it) {
      return itemCard(it, {
        actions: m.isMine ? null : giverActions(it, viewKey, m, myClaims[it.id] || [], data.group.isAdmin)
      });
    })));
    out.push(footer());
    return out;
  }

  function itemCard(it, opts) {
    var img = isHttps(it.imageUrl) ? h('img', { class: 'thumb', src: it.imageUrl, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer', onerror: function () { this.remove(); } }) : null;
    var links = (it.links || []).filter(isHttps);
    return h('article', { class: 'item card' + (it.available === 0 ? ' taken' : '') + (it.removedByOwner ? ' removed' : '') },
      img,
      h('div', { class: 'item-body' },
        h('div', { class: 'item-top' }, priorityBadge(it.priority), it.price !== null && it.price !== undefined ? h('span', { class: 'price', text: '≈ ' + euro(it.price) }) : null),
        h('h3', { text: it.title + (it.quantity > 1 ? ' × ' + it.quantity : '') }),
        it.comment ? h('p', { class: 'comment', text: it.comment }) : null,
        links.length ? h('div', { class: 'links' }, links.map(function (u, i) {
          var host = u.replace(/^https:\/\//i, '').split('/')[0];
          return h('a', { href: u, target: '_blank', rel: 'noopener noreferrer nofollow', text: '🔗 ' + (host || t('link') + ' ' + (i + 1)) });
        })) : (links.length === 0 && !it.price ? h('p', { class: 'hint', text: t('idea_hint') }) : null),
        it.removedByOwner ? h('p', { class: 'warn', text: t('removed_by_owner') }) : null,
        opts.status || null,
        opts.actions || null));
  }

  function giverActions(it, viewKey, m, mine, isAdmin) {
    var wrap = h('div', { class: 'actions' });
    var status = it.reserved > 0
      ? (it.quantity > 1 ? t('reserved_n_of', { n: it.reserved, q: it.quantity }) : t('reserved'))
      : t('free');
    wrap.appendChild(h('span', { class: 'status ' + (it.available ? 'free' : 'taken'), text: status }));
    mine.forEach(function (c) {
      wrap.appendChild(h('div', { class: 'my-claim' },
        h('span', { text: '✅ ' + t('you_reserved', { date: fmtDate(c.eventDate) }) + ' · ' + t('code') + ' ' + c.code }),
        h('button', { class: 'btn small', onclick: function () { if (confirm(t('cancel_confirm'))) doCancel(c.code); }, text: t('cancel_reservation') })));
    });
    if (it.available > 0 && !it.removedByOwner) {
      wrap.appendChild(h('button', { class: 'btn primary', onclick: function () { reserveDialog(it, viewKey, m); }, text: '🎁 ' + t('reserve') }));
    }
    if (isAdmin && it.claims && it.claims.length) {
      wrap.appendChild(h('div', { class: 'admin-claims' }, it.claims.map(function (c) {
        return h('button', { class: 'btn small danger', onclick: function () {
          if (!confirm(t('admin_remove_confirm'))) return;
          api('adminRemoveClaim', { adminKey: load().groups[viewKey].adminKey, claimId: c.id }).then(function () { toast(t('removed')); render(); }).catch(showError);
        }, text: t('admin_remove', { date: fmtDate(c.eventDate) }) });
      })));
    }
    return wrap;
  }

  function reserveDialog(it, viewKey, m) {
    var opts = it.reserveOptions || [];
    var sel = h('select', { name: 'event' }, opts.map(function (e, i) {
      return h('option', { value: e.date, selected: i === 0, text: eventIcon(e.type) + ' ' + (e.type === 'birthday' ? t('birthday_of', { name: m.name }) : eventName(e)) + ' · ' + fmtDateY(e.date) });
    }));
    var close = modal(t('reserve_title'), [
      h('p', { class: 'strong', text: it.title }),
      field(t('reserve_for'), sel, t('reserve_for_hint')),
      h('p', { class: 'hint', text: t('reserve_anon') }),
      h('button', { class: 'btn primary wide', onclick: function () {
        api('reserve', { viewKey: viewKey, itemId: it.id, eventDate: sel.value }).then(function (r) {
          update(function (d) { d.claims[r.claimId] = { code: r.cancelCode, itemId: it.id, viewKey: viewKey, title: r.itemTitle, owner: r.ownerName, eventDate: r.eventDate }; });
          close();
          modal(t('reserved_done'), [
            h('p', { text: t('reserved_done_text', { title: r.itemTitle, name: r.ownerName, date: fmtDateY(r.eventDate) }) }),
            h('p', { class: 'code-box', text: r.cancelCode }),
            h('p', { class: 'hint', text: t('code_hint') })
          ], { onClose: render });
        }).catch(function (e) { close(); showError(e); render(); });
      }, text: t('reserve_confirm') })]);
  }

  /* ---- my list (owner) */

  function viewMyList(listId) {
    var d = load();
    var entry = d.lists[listId];
    if (!entry) {
      return h('main', {}, header(t('my_list')), h('section', { class: 'card' }, h('p', { text: t('list_unknown') }), pasteLinkForm(function (k) { go('/edit/' + k); })), footer());
    }
    var main = h('main', {}, header(null), h('p', { class: 'center muted', text: t('loading') }));
    api('getList', { editKey: entry.editKey }, { cache: true }).then(function (l) {
      update(function (s) {
        s.lists[listId].name = l.name;
        l.groups.forEach(function (g) { if (!s.groups[g.viewKey]) s.groups[g.viewKey] = { name: g.name }; });
      });
      fill(main, ownerPage(l, entry.editKey));
    }).catch(function (e) {
      if (e.code === 'list_not_found') {
        update(function (s) { delete s.lists[listId]; });
        main.replaceChildren(header(t('my_list')), h('section', { class: 'card' }, h('p', { text: t('err_list_not_found') }), pasteLinkForm(function (k) { go('/edit/' + k); })), footer());
      } else main.replaceChildren(header(null), errorCard(e));
    });
    return main;
  }

  function ownerPage(l, editKey) {
    themeFor(l.nextEvent);
    var ne = l.nextEvent;
    var out = [
      header(t('my_list_of', { name: l.name }), { sub: ne ? eventIcon(ne.type) + ' ' + (ne.type === 'birthday' ? t('event_birthday') : eventName(ne)) + ' · ' + fmtDate(ne.date) + ' · ' + daysText(ne.days) : null })
    ];
    if (l.needsFill) out.push(h('div', { class: 'banner' }, h('span', { text: t('fill_banner_mine') })));
    if (l.groups.length) {
      out.push(h('div', { class: 'chips' }, h('span', { class: 'muted', text: t('in_groups') + ' ' }),
        l.groups.map(function (g) { return h('a', { class: 'chip', href: '#/g/' + g.viewKey, text: g.name }); })));
    }
    out.push(h('p', { class: 'hint surprise-line', text: l.surprise ? '🙈 ' + t('surprise_on_note') : '👀 ' + t('surprise_off_note') }));
    out.push(h('button', { class: 'btn primary wide', onclick: function () { itemDialog(editKey, null); }, text: '＋ ' + t('add_wish') }));
    if (!l.items.length) out.push(h('p', { class: 'muted center', text: t('empty_list_mine') }));
    out.push(h('section', { class: 'items' }, l.items.map(function (it) {
      var status = !l.surprise && it.reserved > 0
        ? h('p', { class: 'status taken', text: it.quantity > 1 ? t('reserved_n_of', { n: it.reserved, q: it.quantity }) : t('reserved') }) : null;
      return itemCard(it, { status: status, actions: h('div', { class: 'actions' },
        h('button', { class: 'btn small', onclick: function () { itemDialog(editKey, it); }, text: '✏️ ' + t('edit') }),
        h('button', { class: 'btn small', onclick: function () {
          api('setItemActive', { editKey: editKey, itemId: it.id, active: false }).then(function () { toast(t('moved_inactive')); render(); }).catch(showError);
        }, text: t('not_wanted') }),
        h('button', { class: 'btn small danger', onclick: function () { deleteItem(editKey, it); }, text: t('delete') })) });
    })));
    if (l.inactive.length) {
      out.push(h('details', { class: 'card' }, h('summary', { text: t('inactive_block', { n: l.inactive.length }) }),
        l.inactive.map(function (it) {
          return h('div', { class: 'row-between' }, h('span', { text: it.title }), h('span', {},
            h('button', { class: 'btn small', onclick: function () {
              api('setItemActive', { editKey: editKey, itemId: it.id, active: true }).then(function () { render(); }).catch(showError);
            }, text: t('restore') }),
            h('button', { class: 'btn small danger', onclick: function () { deleteItem(editKey, it); }, text: t('delete') })));
        })));
    }
    if (l.gifted.length) {
      out.push(h('details', { class: 'card', open: true }, h('summary', { text: '🎉 ' + t('gifted_block', { n: l.gifted.length }) }),
        h('p', { class: 'hint', text: t('gifted_hint') }),
        l.gifted.map(function (it) {
          return h('div', { class: 'row-between' }, h('span', { text: it.title }), h('span', {},
            h('button', { class: 'btn small', onclick: function () {
              api('returnItem', { editKey: editKey, itemId: it.id }).then(function () { toast(t('returned')); render(); }).catch(showError);
            }, text: t('not_received') }),
            h('button', { class: 'btn small danger', onclick: function () { deleteItem(editKey, it); }, text: t('delete') })));
        })));
    }
    out.push(settingsCard(l, editKey));
    out.push(footer());
    return out;
  }

  function deleteItem(editKey, it) {
    if (!confirm(t('delete_confirm', { title: it.title }))) return;
    api('deleteItem', { editKey: editKey, itemId: it.id }).then(function (r) {
      toast(r.deleted ? t('deleted') : t('deleted_kept'));
      render();
    }).catch(showError);
  }

  function itemDialog(editKey, it) {
    it = it || {};
    var title = h('input', { name: 'title', required: true, maxlength: 120, value: it.title || '', placeholder: t('wish_title_ph') });
    var links = h('textarea', { name: 'links', rows: 2, placeholder: 'https://…', value: (it.links || []).join('\n') });
    var priceIn = h('input', { name: 'price', inputmode: 'decimal', value: it.price != null ? String(it.price).replace('.', lang === 'en' ? '.' : ',') : '', placeholder: '25' });
    var qty = h('input', { name: 'quantity', type: 'number', min: 1, max: 99, value: it.quantity || 1 });
    var img = h('input', { name: 'imageUrl', type: 'url', value: it.imageUrl || '', placeholder: 'https://…/bild.jpg' });
    var comment = h('textarea', { name: 'comment', rows: 2, maxlength: 500, value: it.comment || '', placeholder: t('comment_ph') });
    var prio = it.priority || 2;
    var prioRow = h('div', { class: 'prio-pick', role: 'radiogroup', 'aria-label': t('priority') }, [1, 2, 3].map(function (p) {
      return h('label', { class: 'prio-opt prio' + p }, h('input', { type: 'radio', name: 'prio', value: p, checked: p === prio }), ' ' + t('prio' + p));
    }));
    var close = modal(it.id ? t('edit_wish') : t('add_wish'), h('form', { class: 'stack', onsubmit: function (ev) {
      ev.preventDefault();
      var linkList = links.value.split(/\s+/).map(function (s) { return s.trim(); }).filter(Boolean);
      var bad = linkList.concat(img.value.trim() ? [img.value.trim()] : []).filter(function (u) { return !isHttps(u); });
      if (bad.length) { toast(t('err_bad_link'), 'bad'); return; }
      var item = {
        id: it.id, title: title.value, links: linkList, price: priceIn.value.trim(), imageUrl: img.value.trim(),
        comment: comment.value, quantity: qty.value, priority: +prioRow.querySelector('input:checked').value
      };
      api('saveItem', { editKey: editKey, item: item }).then(function () { close(); toast(t('saved')); render(); }).catch(showError);
    } },
      field(t('wish_title'), title),
      field(t('priority'), prioRow),
      field(t('links'), links, t('links_hint')),
      h('div', { class: 'row2' }, field(t('price'), priceIn), field(t('quantity'), qty)),
      field(t('comment'), comment),
      field(t('image'), img, t('image_hint')),
      h('button', { class: 'btn primary wide', text: t('save') })));
    return close;
  }

  function settingsCard(l, editKey) {
    var name = h('input', { required: true, maxlength: 60, value: l.name });
    var dm = dayMonthFields(l.birthday && l.birthday.day, l.birthday && l.birthday.month);
    var surprise = h('input', { type: 'checkbox', checked: l.surprise });
    return h('details', { class: 'card' }, h('summary', { text: '⚙️ ' + t('settings') }),
      h('form', { class: 'stack', onsubmit: function (ev) {
        ev.preventDefault();
        api('saveList', { editKey: editKey, name: name.value, eventDay: dm.querySelector('[name=day]').value, eventMonth: dm.querySelector('[name=month]').value, surprise: surprise.checked, lang: lang })
          .then(function () { toast(t('saved')); render(); }).catch(showError);
      } },
        field(t('your_name'), name),
        field(t('your_birthday'), dm, t('no_year')),
        h('label', { class: 'check' }, surprise, ' ' + t('surprise_label')),
        h('p', { class: 'hint', text: t('surprise_hint') }),
        h('button', { class: 'btn primary', text: t('save') })),
      h('h3', { text: t('my_personal_link') }),
      h('p', { class: 'muted', text: t('my_personal_link_text') }),
      shareButtons(t('save_list_msg'), editLink(editKey), t('send_to_self')));
  }

  function viewPrivacy() {
    themeFor(null);
    return h('main', {}, header(t('privacy')),
      h('section', { class: 'card prose' }, t('privacy_text').split('\n\n').map(function (p) {
        return p.indexOf('## ') === 0 ? h('h2', { text: p.slice(3) }) : h('p', { text: p });
      })), footer());
  }

  /* ---------------------------------------------------------------- router */

  function render() {
    document.documentElement.lang = lang;
    Array.prototype.forEach.call(document.querySelectorAll('.modal-wrap'), function (m) { m.remove(); });
    var parts = (location.hash.replace(/^#\/?/, '') || '').split('/').filter(Boolean);
    var view;
    switch (parts[0]) {
      case 'new': view = viewNewGroup(parts[1]); break;
      case 'g': view = parts[1] ? viewGroup(parts[1], parts[2]) : viewHome(); break;
      case 'edit': view = viewEditLink(parts[1]); break;
      case 'my': view = viewMyList(parts[1]); break;
      case 'admin': view = viewAdmin(parts[1]); break;
      case 'privacy': view = viewPrivacy(); break;
      default: view = viewHome();
    }
    app.replaceChildren(view);
  }

  window.addEventListener('hashchange', function () { render(); window.scrollTo(0, 0); });
  render();
})();

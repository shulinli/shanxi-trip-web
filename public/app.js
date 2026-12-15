/* =========================================================================
 * 页面逻辑
 * -------------------------------------------------------------------------
 * 1. 加载 Leaflet（多 CDN 兜底）
 * 2. 用 data/trip.data.js 渲染时间轴
 * 3. 卡片 <-> 地图 双向联动
 * 4. 日期 / 类型筛选、手机抽屉、行前清单持久化、倒计时
 * ========================================================================= */

(function () {
  'use strict';

  let DATA = loadData();

  function loadData() {
    return window.TRIP || { meta: {}, days: [], budget: [], checklist: [], tips: [] };
  }
  if (!DATA) {
    document.body.insertAdjacentHTML(
      'afterbegin',
      '<p style="padding:24px;color:#b23a2e">没有找到行程数据，请确认 data/trip.data.js 已加载。</p>'
    );
    return;
  }

  /* ---------- 常量 ---------- */

  const TYPE = {
    sight: { label: '景点', color: '#b23a2e' },
    food: { label: '餐饮', color: '#c08a3e' },
    hotel: { label: '住宿', color: '#3d5a68' },
    transport: { label: '交通', color: '#6b7f8c' },
    car: { label: '租还车', color: '#8a6a4a' }
  };

  const META_LABEL = {
    duration: '耗时',
    distance: '车程',
    stay: '停留',
    ticket: '门票',
    perPerson: '人均',
    cost: '费用',
    note: ''
  };

  /* 四种走法：标签名和颜色，和地图上的线型对应 */
  const MODE_NAME = {
    drive: '自驾',
    bus: '公交',
    walk: '步行',
    train: '高铁',
    flight: '飞行'
  };

  const MODE_COLOR = {
    drive: '#b23a2e',
    bus: '#3d5a68',
    walk: '#6f7f5c',
    train: '#2f4b5e',
    flight: '#6b5b7a'
  };

  const CHECK_KEY = 'shanxi-trip.checklist.v1';
  const MOBILE_Q = window.matchMedia('(max-width: 1023px)');

  const state = { day: 'all', filter: 'all', active: null, compact: false };

  /** itemId -> item */
  const items = new Map();
  /** itemId -> day */
  const itemDay = new Map();
  /** itemId -> 真实路线算出来的那一段 */
  const legCache = new Map();
  /** dayId -> 这一天的所有路段（与 items 对齐，含 day.from 的那一段） */
  const dayLegs = new Map();

  let detailId = null;

  /* ---------- 小工具 ---------- */

  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

  const esc = (s) =>
    String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));

  const money = (n) => (typeof n === 'number' ? '¥' + n.toLocaleString('zh-CN') : n);

  const isMobile = () => MOBILE_Q.matches;

  function metaEntries(item, hasLeg) {
    if (!item.meta) return [];
    return Object.keys(item.meta)
      .filter((k) => item.meta[k] != null && item.meta[k] !== '')
      // 距离和耗时已经在上面那一行「从哪儿来」里了，不再重复
      .filter((k) => !(hasLeg && (k === 'distance' || k === 'duration')))
      .map((k) => ({ k, text: metaText(item, k, item.meta[k]) }));
  }

  function metaText(item, k, v) {
    const label = META_LABEL[k];
    if (k === 'ticket') return '门票 ' + (v === 0 ? '免费' : money(v));
    if (k === 'perPerson') return '人均 ' + money(v);
    if (k === 'cost') return '约 ' + money(v);
    if (k === 'note') return v;
    // 距离按这一站的交通方式写：公交 25 km / 步行 820 m / 车程 …
    if (k === 'distance') return (LEG_LABEL[item.travel] || '车程 ') + v;
    return (label ? label + ' ' : '') + v;
  }

  function navUrl(place) {
    const name = place.name || '目的地';
    const dlat = place.lat.toFixed(6);
    const dlon = place.lng.toFixed(6);
    // 手机上用 geo: —— 系统会弹出「用哪个地图打开」的选择框
    if (isMobile()) {
      if (/iPhone|iPad|iPod/i.test(navigator.userAgent)) {
        return 'https://maps.apple.com/?daddr=' + dlat + ',' + dlon +
          '&q=' + encodeURIComponent(name) + '&dirflg=d';
      }
      return 'geo:' + dlat + ',' + dlon + '?q=' + dlat + ',' + dlon +
        '(' + encodeURIComponent(name) + ')';
    }
    if (false) {
      return (
        'amapuri://route/plan/?dlat=' + dlat + '&dlon=' + dlon +
        '&dname=' + name + '&dev=0&t=0'
      );
    }
    return (
      'https://uri.amap.com/marker?position=' + dlon + ',' + dlat +
      '&name=' + name + '&coordinate=gaode&callnative=1'
    );
  }

  const ICON_NAV =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">' +
    '<path d="M3 11l19-9-9 19-2-8-8-2z" stroke-linejoin="round"/></svg>';

  /* ---------- 1. Leaflet 加载 ---------- */

  const CDNS = [
    { css: 'https://cdn.staticfile.org/leaflet/1.9.4/leaflet.css', js: 'https://cdn.staticfile.org/leaflet/1.9.4/leaflet.js' },
    { css: 'https://lib.baomitu.com/leaflet/1.9.4/leaflet.css', js: 'https://lib.baomitu.com/leaflet/1.9.4/leaflet.js' },
    { css: 'https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.css', js: 'https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.js' },
    { css: 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.css', js: 'https://unpkg.com/leaflet@1.9.4/dist/leaflet.js' }
  ];

  function loadTag(tag, attrs, timeout) {
    return new Promise((resolve, reject) => {
      const el = document.createElement(tag);
      Object.keys(attrs).forEach((k) => el.setAttribute(k, attrs[k]));
      const src = attrs.href || attrs.src;
      let done = false;
      const finish = (ok) => {
        if (done) return;
        done = true;
        ok ? resolve() : reject(new Error('load failed: ' + src));
      };
      el.addEventListener('load', () => finish(true));
      el.addEventListener('error', () => finish(false));
      window.setTimeout(() => finish(false), timeout || 3500);
      document.head.appendChild(el);
    });
  }

  async function loadLeaflet() {
    if (window.L) return true;
    for (const cdn of CDNS) {
      try {
        await loadTag('link', { rel: 'stylesheet', href: cdn.css });
        await loadTag('script', { src: cdn.js });
        if (window.L) return true;
      } catch (e) {
        /* 换下一个 CDN */
      }
    }
    return false;
  }

  /* ---------- 2. 渲染 ---------- */

  function renderHero() {
    const m = DATA.meta;
    $('#heroTitle').innerHTML = esc(m.title).replace('·', '<span>·</span>');
    $('#heroSub').textContent = m.subtitle;

    const chips = [
      m.days + ' 天 ' + m.nights + ' 晚',
      m.distance,
      m.companions,
      '大同 -15℃ ~ 0℃'
    ];
    $('#heroMeta').innerHTML = chips.filter(Boolean).map((c) => '<li>' + esc(c) + '</li>').join('');

    renderCountdown();
  }

  function renderCountdown() {
    const box = $('#countdown');
    const start = new Date(DATA.meta.start + 'T00:00:00');
    const end = new Date(DATA.meta.end + 'T23:59:59');
    const now = new Date();

    const dayMs = 86400000;
    const toStart = Math.ceil((start - now) / dayMs);

    if (now >= start && now <= end) {
      const d = Math.floor((now - start) / dayMs) + 1;
      box.innerHTML = '<b>D' + d + '</b>行程进行中';
    } else if (now > end) {
      box.innerHTML = '<b>✓</b>行程已结束';
    } else {
      box.innerHTML = '<b>' + toStart + '</b>天后出发';
    }
  }

  function renderTabs() {
    const wrap = $('#days');
    const all = '<button class="day-tab" role="tab" data-day="all" aria-selected="true">' +
      '<b>总览</b><small>全程</small></button>';

    wrap.innerHTML = all + DATA.days.map((d) =>
      '<button class="day-tab" role="tab" data-day="' + d.id + '" aria-selected="false">' +
        '<b>' + esc(d.short) + '</b><small>' + esc(d.weekday) + '</small>' +
      '</button>'
    ).join('');

    const filters = $('#filters');
    filters.innerHTML =
      '<button class="chip" data-type="all" aria-pressed="true">全部</button>' +
      Object.keys(TYPE).map((k) =>
        '<button class="chip" data-type="' + k + '" aria-pressed="false" ' +
        'style="--c:' + TYPE[k].color + '"><i style="background:' + TYPE[k].color + '"></i>' +
        TYPE[k].label + '</button>'
      ).join('');
  }

  function cardHtml(item, color, hasLeg) {
    const metas = metaEntries(item, hasLeg);
    const status = item.status
      ? '<span class="status ' + (/已订|完成/.test(item.status) ? 'status--done' : 'status--todo') + '">' +
        esc(item.status) + '</span>'
      : '';

    const navPlace = (item.parking && typeof item.parking.lng === 'number' && item.place)
      ? { name: (item.place.name || item.title) + '停车场', lng: item.parking.lng, lat: item.parking.lat }
      : item.place;
    const nav = item.place
      ? '<a class="nav-btn" href="' + esc(navUrl(navPlace)) + '" target="_blank" rel="noopener" ' +
        'data-nav="' + esc(item.id) + '">' + ICON_NAV + '导航</a>'
      : '';

    return (
      '<article class="item" data-id="' + esc(item.id) + '" data-type="' + esc(item.type) + '" ' +
        'tabindex="0" role="button" aria-label="' + esc(item.title) + '" style="--c:' + color + '">' +
        '<div class="item__time"><b>' + esc(item.time) + '</b>' +
          (item.endTime ? '<span>' + esc(item.endTime) + '</span>' : '') + '</div>' +
        '<div class="item__rail"><i class="dot"></i></div>' +
        '<div class="item__body">' +
          '<div class="item__top">' +
            '<span class="item__kind">' + esc((TYPE[item.type] || {}).label || item.type) + '</span>' +
            '<h3 class="item__title">' + esc(item.title) + '</h3>' +
          '</div>' +
          (item.desc ? '<p class="item__desc">' + esc(item.desc) + '</p>' : '') +
          (metas.length ? '<ul class="item__meta">' +
            metas.map((x) => '<li data-k="' + esc(x.k) + '">' + esc(x.text) + '</li>').join('') +
            '</ul>' : '') +
          (status || nav ? '<div class="item__foot">' + status + nav + detailBtn(item) + '</div>'
            : '<div class="item__foot">' + detailBtn(item) + '</div>') +
          (item.tips ? '<div class="tips">' + esc(item.tips) + '</div>' : '') +
        '</div>' +
      '</article>'
    );
  }

  /** 「详情」按钮：点卡片只选中，点它才开弹窗 */
  function detailBtn(item) {
    return (
      '<button class="dt-open" type="button" data-detail="' + esc(item.id) + '" ' +
        'aria-label="查看' + esc(item.title) + '的详情">详情<i>›</i></button>'
    );
  }

  /** 「从上一站到这一站」的独立一行：点它看这段路 */
  function legRowHtml(day, idx, item, leg) {
    const mode = leg.mode || 'drive';
    const color = MODE_COLOR[mode] || MODE_COLOR.drive;
    const dist = leg.dist || '…';
    const dur = leg.dur || '…';

    return (
      '<div class="leg" role="button" tabindex="0" data-day="' + day.id + '" data-leg="' + idx +
        '" data-dest="' + esc(item.id) + '" ' +
        'aria-label="查看从上一站到' + esc(item.title) + '的路线详情">' +
        '<span class="leg__time"></span>' +
        '<span class="leg__rail"><i style="--c:' + color + '"></i></span>' +
        '<span class="leg__body">' +
          '<span class="leg__mode" style="--c:' + color + '">' +
            esc(MODE_NAME[mode] || '自驾') + '</span>' +
          '<span class="leg__nums" data-nums>' + esc(dist) + ' · ' + esc(dur) + '</span>' +
          '<button class="leg__more" type="button" data-route="1" aria-label="查看这段路的路线详情">路线详情 ›</button>' +
        '</span>' +
      '</div>'
    );
  }

  /** 两个点是不是同一个地方（60 米内算同一处） */
  function samePlace(a, b) {
    return Math.abs(a.lat - b.lat) < 0.0006 && Math.abs(a.lng - b.lng) < 0.0006;
  }

  /** 算出某个 item 的「从哪来」信息，没有就返回 null */
  function legForItem(day, idx) {
    const item = day.items[idx];
    const prev = idx > 0 ? day.items[idx - 1] : null;
    const meta = item.meta || {};

    if (!prev) {
      if (!day.from) return null;
      // 出发地和第一站是同一个地方（比如酒店楼下取车），不用画路线
      if (
        item.place &&
        Math.abs(item.place.lat - day.from.lat) < 0.0006 &&
        Math.abs(item.place.lng - day.from.lng) < 0.0006
      ) {
        return null;
      }
      return {
        from: day.from.name,
        mode: item.travel || 'drive',
        dist: meta.distance || '',
        dur: meta.duration || ''
      };
    }

    if (!item.place || !prev.place || samePlace(item.place, prev.place)) return null;

    return {
      from: prev.place.name,
      mode: item.travel || 'drive',
      dist: meta.distance || '',
      dur: meta.duration || ''
    };
  }

  function renderTimeline() {
    const wrap = $('#timeline');

    wrap.innerHTML = DATA.days.map((day, i) => {
      const rows = [];
      day.items.forEach((item, idx) => {
        items.set(item.id, item);
        itemDay.set(item.id, day.id);

        const leg = legForItem(day, idx);
        if (leg) rows.push(legRowHtml(day, idx, item, leg));
        rows.push(cardHtml(item, (TYPE[item.type] || {}).color || '#6e6a63', !!leg));
      });
      const itemsHtml = rows.join('');

      const first = day.items[0];
      const last = day.items[day.items.length - 1];
      const facts = [];
      if (day.items.length) facts.push(day.items.length + ' 站');
      if (first) facts.push(esc(first.time) + ' 出发');
      if (last && (last.endTime || last.time)) facts.push('到 ' + esc(last.endTime || last.time));

      return (
        '<section class="day-block" data-day="' + day.id + '" id="day-' + day.id + '">' +
          '<header class="day-head">' +
            '<div class="day-head__num">' + esc(day.short) + '<small>DAY ' + (i + 1) + '</small></div>' +
            '<div class="day-head__txt">' +
              '<h2 class="day-head__title">' + esc(day.title) + '</h2>' +
              '<p class="day-head__sub">' + esc(day.subtitle) + '</p>' +
            '</div>' +
            (day.stay && day.stay !== '—'
              ? '<span class="day-head__stay">宿 ' + esc(day.stay) + '</span>'
              : '') +
          '</header>' +
          (facts.length ? '<div class="day-facts">' +
            facts.map((f) => '<span>' + f + '</span>').join('') + '</div>' : '') +
          '<div class="items">' + itemsHtml + '</div>' +
        '</section>'
      );
    }).join('');

    if (typeof window.__afterRender === 'function') window.__afterRender();
  }

  function renderBudget() {
    const list = DATA.budget || [];
    if (!list.length) return;
    const total = list.reduce((s, b) => s + (Number(b.amount) || 0), 0);
    const per = Math.round(total / 2);

    $('#budget').innerHTML =
      list.map((b) =>
        '<div class="budget__row">' +
          '<span class="budget__label">' + esc(b.label) + '</span>' +
          '<span class="budget__note">' + esc(b.note || '') + '</span>' +
          '<span class="budget__num">' + money(b.amount) + '</span>' +
        '</div>'
      ).join('') +
      '<div class="budget__total"><span>合计 · 2 人</span><b>' + money(total) + '</b></div>' +
      '<div class="budget__total" style="border:0;padding-top:6px;margin-top:0">' +
        '<span>人均</span><b style="font-size:19px;color:var(--ink)">' + money(per) + '</b></div>';
  }

  function loadChecked() {
    try {
      return JSON.parse(localStorage.getItem(CHECK_KEY) || '{}');
    } catch (e) {
      return {};
    }
  }

  let checked = loadChecked();

  function renderChecklist() {
    const list = DATA.checklist || [];
    const groups = {};
    list.forEach((c) => {
      (groups[c.group] = groups[c.group] || []).push(c);
    });

    const html = Object.keys(groups).map((g) =>
      '<div class="check-group"><div class="check-group__name">' + esc(g) + '</div>' +
        groups[g].map((c) => {
          const id = 'chk-' + encodeURIComponent(c.label).replace(/%/g, '');
          return (
            '<label class="check" for="' + id + '">' +
              '<input type="checkbox" id="' + id + '" data-label="' + esc(c.label) + '"' +
                (checked[c.label] ? ' checked' : '') + '>' +
              '<span class="check__box"></span>' +
              '<span class="check__text">' + esc(c.label) + '</span>' +
            '</label>'
          );
        }).join('') +
      '</div>'
    ).join('');

    $('#checklist').innerHTML =
      '<div class="check-bar"><span class="check-bar__track"><span class="check-bar__fill" id="checkFill"></span></span>' +
      '<span id="checkCount">0 / 0</span></div>' + html;

    updateCheckProgress();
  }

  function updateCheckProgress() {
    const boxes = $$('#checklist input[type=checkbox]');
    const done = boxes.filter((b) => b.checked).length;
    const fill = $('#checkFill');
    const count = $('#checkCount');
    if (fill) fill.style.width = boxes.length ? (done / boxes.length) * 100 + '%' : '0%';
    if (count) count.textContent = done + ' / ' + boxes.length;
  }

  function renderTips() {
    $('#tips').innerHTML = (DATA.tips || []).map((t) =>
      '<div class="tip-item"><b>' + esc(t.title) + '</b><span>' + esc(t.text) + '</span></div>'
    ).join('');
  }

  /* ---------- 真实路线 ---------- */

  const routeLoaded = new Set();

  function routePoints(day) {
    return day.items.filter((it) => it.place && typeof it.place.lat === 'number');
  }

  /** "1h40m" / "约 2h10m" / "40 min" -> 秒 */
  function parseDuration(str) {
    if (!str) return null;
    const s = String(str);
    let m = s.match(/(\d+)\s*h(?:\s*(\d+))?/i);
    if (m) return parseInt(m[1], 10) * 3600 + (m[2] ? parseInt(m[2], 10) * 60 : 0);
    m = s.match(/(\d+)\s*(?:min|分)/i);
    if (m) return parseInt(m[1], 10) * 60;
    return null;
  }

  function loadDayRoute(dayId) {
    if (!window.TripRoute || !TripMap.isReady() || routeLoaded.has(dayId)) {
      return Promise.resolve();
    }

    const day = DATA.days.find((d) => d.id === dayId);
    if (!day) return Promise.resolve();
    const pts = routePoints(day);
    if (!pts.length) return Promise.resolve();

    routeLoaded.add(dayId);

    // 有 day.from 时先放一个「出发地」当第一段的起点，
    // 这样早上从酒店到第一个景点的那段路也会算出来、画出来
    const geo = [];
    const arrived = [];   // legs[i] 到达的那张卡片；从出发地到第一站还没有卡片
    if (day.from) {
      geo.push({ lng: day.from.lng, lat: day.from.lat, travel: null, duration: null });
      arrived.push(null);
    }
    pts.forEach((it) => {
      const pp = (it.parking && typeof it.parking.lng === 'number' && (!it.travel || it.travel === 'drive')) ? it.parking : it.place;
      geo.push({
        lng: pp.lng,
        lat: pp.lat,
        travel: it.travel || null,
        duration: parseDuration(it.meta && it.meta.duration)
      });
      arrived.push(it);
    });

    if (geo.length < 2) return Promise.resolve();

    return TripRoute.loadDay(geo)
      .then((legs) => {
        if (!legs || !legs.length) return;
        TripMap.setDayRoute(dayId, legs);
        dayLegs.set(dayId, legs);
        legs.forEach((leg, i) => {
          const dest = arrived[i + 1];
          if (dest) applyLegMeta(dest, leg);
        });
      })
      .catch((err) => {
        routeLoaded.delete(dayId);
        console.warn('[route] ' + dayId + ' 取路线失败，保留示意线：', err && err.message);
      });
  }

  /** 把路线行上的距离和耗时换成真实路网算出来的值 */
  function applyLegMeta(item, leg) {
    if (!leg || leg.mode === 'stop') return;

    const mode = leg.mode || 'drive';
    const color = MODE_COLOR[mode] || MODE_COLOR.drive;
    const dist = TripRoute.fmtDistance(leg.distance);
    const dur = TripRoute.fmtDuration(leg.duration);

    const row = document.querySelector('.leg[data-dest="' + item.id + '"]');
    if (row) {
      const modeEl = row.querySelector('.leg__mode');
      if (modeEl) {
        modeEl.textContent = MODE_NAME[mode] || '自驾';
        modeEl.style.setProperty('--c', color);
      }
      const numsEl = row.querySelector('[data-nums]');
      if (numsEl) numsEl.textContent = dist + ' · ' + dur;
      const dot = row.querySelector('.leg__rail i');
      if (dot) dot.style.setProperty('--c', color);
      row.title = LEG_TIP[mode] || '';
    }

    // 同步到数据并刷新弹窗，弹窗里也是实测值
    if (item.meta) {
      if (item.meta.duration != null) item.meta.duration = dur;
      if (item.meta.distance != null) item.meta.distance = dist;
    }

    // 如果正开着这段路的详情，顺手把里面的数字也换成实测值
    if (detailId && detailId.indexOf('leg:') === 0) {
      const dayId = itemDay.get(item.id);
      const d = DATA.days.find((x) => x.id === dayId);
      const idx = d ? d.items.findIndex((x) => x.id === item.id) : -1;
      if (idx >= 0 && detailId === 'leg:' + dayId + ':' + idx) {
        $('#detailBody').innerHTML = routeDetailHtml(d, idx);
      }
    }
  }

  const LEG_TIP = {
    walk: '步行路线按真实步道计算',
    bus: '公交沿路网行驶，时间按 18 km/h 含等车估算',
    drive: '按真实路网计算，不含堵车与休息',
    train: '铁路没有公开路径，按直线示意，时间取车次时间',
    flight: '航线按直线示意'
  };

  /* ---------- 详情弹窗 ---------- */

  const FACT_LABEL = {
    ticket: '门票',
    stay: '停留',
    perPerson: '人均',
    cost: '费用',
    note: '备注',
    distance: '距离',
    duration: '用时'
  };

  function factValue(k, v) {
    if (k === 'ticket') return v === 0 ? '免费' : money(v);
    if (k === 'perPerson') return money(v) + ' / 人';
    if (k === 'cost') return money(v);
    return String(v);
  }

  /** 停车信息：字符串或 { lot, fee, walk, tip } */
  function parkInfo(p) {
    if (!p) return null;
    if (typeof p === 'string') return { tip: p };
    return p;
  }

  function parkingShort(p) {
    const info = parkInfo(p);
    if (!info) return '';
    return info.lot || info.tip || '';
  }

  function parkingBlock(p) {
    const info = parkInfo(p);
    if (!info) return '';
    const rows = [];
    if (info.lot) rows.push(['停车场', info.lot]);
    if (info.fee) rows.push(['收费', info.fee]);
    if (info.walk) rows.push(['步行到景点', info.walk]);

    return (
      '<div class="dt__park">' +
        '<h3>停车</h3>' +
        (rows.length
          ? '<dl>' + rows.map((r) =>
              '<div><dt>' + esc(r[0]) + '</dt><dd>' + esc(r[1]) + '</dd></div>'
            ).join('') + '</dl>'
          : '') +
        (info.tip ? '<p>' + esc(info.tip) + '</p>' : '') +
        '<span class="dt__park-note">价格与车位为参考，以现场公示为准</span>' +
      '</div>'
    );
  }

  /** 外部链接：地图实景、讲解视频、游记攻略 */
  function placeLinks(item) {
    if (!item.place) return [];
    const raw = item.title.replace(/[（(].*$/, '').trim();
    const name = encodeURIComponent(raw);
    const list = [
      {
        label: '高德看实景',
        url: 'https://uri.amap.com/marker?position=' + item.place.lng + ',' + item.place.lat +
          '&name=' + name + '&coordinate=gaode&callnative=1'
      },
      {
        label: 'B 站讲解',
        url: 'https://search.bilibili.com/all?keyword=' + encodeURIComponent(raw + ' 讲解')
      },
      {
        label: '马蜂窝攻略',
        url: 'https://www.mafengwo.cn/search/q.php?q=' + name
      },
      {
        label: '百度百科',
        url: 'https://baike.baidu.com/item/' + name
      }
    ];
    return (item.links || []).concat(list);
  }

  function detailHtml(item, day, idx, leg) {
    const type = TYPE[item.type] || {};
    const color = type.color || '#6e6a63';
    const dayNo = DATA.days.indexOf(day) + 1;
    const when =
      esc(item.time) + (item.endTime ? ' – ' + esc(item.endTime) : '') +
      '　·　第 ' + dayNo + ' 天 ' + esc(day.short) + ' ' + esc(day.weekday) +
      '　·　第 ' + (idx + 1) + ' 站';

    const facts = [];
    if (item.place) {
      facts.push({ k: '地址', v: item.place.address || item.place.name, wide: true });
    }
    Object.keys(item.meta || {}).forEach((k) => {
      const v = item.meta[k];
      if (v == null || v === '') return;
      if (leg && (k === 'distance' || k === 'duration')) return;
      facts.push({ k: FACT_LABEL[k] || k, v: factValue(k, v) });
    });
    if (item.place) {
      facts.push({
        k: '坐标',
        v: item.place.lng.toFixed(5) + ', ' + item.place.lat.toFixed(5),
        wide: true
      });
    }

    const mode = (leg && leg.mode) || 'drive';
    const legBlock = leg
      ? '<div class="dt__leg">' +
          (leg.from ? '<span class="dt__leg-from">从 ' + esc(leg.from) + '</span>' : '') +
          '<span class="dt__leg-mode" style="--c:' + (MODE_COLOR[mode] || MODE_COLOR.drive) + '">' +
            esc(MODE_NAME[mode] || '自驾') + '</span>' +
          '<b>' + esc(leg.dist || '—') + '</b><i>·</i><b>' + esc(leg.dur || '—') + '</b>' +
        '</div>'
      : '';

    const links = item.type === 'transport' ? [] : placeLinks(item);
    const coverChar = item.title.replace(/[（(].*$/, '').trim().slice(0, 1);

    return (
      '<div class="dt">' +
        '<div class="dt__cover" style="--c:' + color + '">' +
          '<span class="dt__cover-char">' + esc(coverChar) + '</span>' +
          '<span class="dt__cover-kicker">' + esc(day.title) + ' · 第 ' + dayNo + ' 天</span>' +
        '</div>' +
        '<div class="dt__head">' +
          '<span class="dt__kind" style="--c:' + color + '">' +
            esc(type.label || item.type) + '</span>' +
          (item.status
            ? '<span class="dt__status' + (/已订|完成/.test(item.status) ? ' is-done' : '') + '">' +
              esc(item.status) + '</span>'
            : '') +
        '</div>' +
        '<h2 class="dt__title">' + esc(item.title) + '</h2>' +
        '<div class="dt__when">' + when + '</div>' +
        legBlock +
        (item.desc ? '<p class="dt__desc">' + esc(item.desc) + '</p>' : '') +
        (item.story
          ? '<div class="dt__story"><h3>导览</h3><p>' + esc(item.story) + '</p></div>'
          : '') +
        (facts.length
          ? '<dl class="dt__facts">' +
            facts.map((f) =>
              '<div class="dt__fact' + (f.wide ? ' dt__fact--wide' : '') + '">' +
                '<dt>' + esc(f.k) + '</dt><dd>' + esc(f.v) + '</dd>' +
              '</div>'
            ).join('') +
            '</dl>'
          : '') +
        (item.tips ? '<div class="dt__tips">' + esc(item.tips) + '</div>' : '') +
        parkingBlock(item.parking) +
        (links.length
          ? '<div class="dt__links">' +
            links.map((l) =>
              '<a class="dt__link" href="' + esc(l.url) + '" target="_blank" rel="noopener">' +
                esc(l.label) + '</a>'
            ).join('') +
            '</div>'
          : '') +
        '<div class="dt__actions">' +
          (item.place
            ? '<a class="dt__btn dt__btn--primary" href="' + esc(navUrl(item.place)) +
              '" target="_blank" rel="noopener">' + ICON_NAV + '导航过去</a>'
            : '') +
          (item.place
            ? '<button class="dt__btn" data-copy="' + esc(item.place.lng + ',' + item.place.lat) +
              '">复制坐标</button>'
            : '') +
        '</div>' +
      '</div>'
    );
  }

  /** 路线详情：方式、距离、耗时、油费过路费、终点停车 */
  function routeDetailHtml(day, itemIdx) {
    const item = day.items[itemIdx];
    const prev = itemIdx > 0 ? day.items[itemIdx - 1] : null;
    const fromName = prev
      ? (prev.place && prev.place.name) || prev.title
      : (day.from && day.from.name) || '起点';

    const offset = day.from ? 1 : 0;
    const legs = dayLegs.get(day.id);
    const leg = legs ? legs[itemIdx + offset - 1] : null;

    const mode = (leg && leg.mode) || item.travel || 'drive';
    const distM = leg ? leg.distance : null;
    const dist = distM != null
      ? TripRoute.fmtDistance(distM)
      : (item.meta && item.meta.distance) || '—';
    const dur = leg
      ? TripRoute.fmtDuration(leg.duration)
      : (item.meta && item.meta.duration) || '—';
    const km = distM != null ? distM / 1000 : null;
    const color = MODE_COLOR[mode] || MODE_COLOR.drive;

    const facts = [
      { k: '距离', v: dist },
      { k: '耗时', v: dur }
    ];

    if (mode === 'drive' && km != null) {
      facts.push({ k: '油费', v: '约 ¥' + Math.round(km * 0.65) });
      facts.push({
        k: '过路费',
        v: km > 25 ? '约 ¥' + Math.round(km * 0.45) : '市区道路，一般无'
      });
    } else if (mode === 'bus') {
      facts.push({ k: '票价', v: '¥2 起（扫码）' });
    } else if (mode === 'train') {
      facts.push({ k: '票价', v: '二等座约 ¥120' });
    }

    if (item.parking) facts.push({ k: '终点停车', v: parkingShort(item.parking), wide: true });

    const tip = LEG_TIP[mode] || '';

    return (
      '<div class="dt">' +
        '<div class="dt__head">' +
          '<span class="dt__kind" style="--c:' + color + '">路线</span>' +
          '<span class="dt__status" style="color:' + color + ';border-color:' + color + '">' +
            esc(MODE_NAME[mode] || '自驾') + '</span>' +
        '</div>' +
        '<h2 class="dt__title dt__title--route">' +
          esc(fromName) + '<i>→</i>' + esc((item.place && item.place.name) || item.title) +
        '</h2>' +
        '<div class="dt__when">第 ' + (DATA.days.indexOf(day) + 1) + ' 天 · ' +
          esc(day.short) + ' ' + esc(day.weekday) + ' · 到站 ' + esc(item.time) + '</div>' +
        '<dl class="dt__facts">' +
          facts.map((f) =>
            '<div class="dt__fact' + (f.wide ? ' dt__fact--wide' : '') + '">' +
              '<dt>' + esc(f.k) + '</dt><dd>' + esc(f.v) + '</dd>' +
            '</div>'
          ).join('') +
        '</dl>' +
        (tip ? '<div class="dt__tips">' + esc(tip) + '</div>' : '') +
        '<div class="dt__actions">' +
          (item.place
            ? '<a class="dt__btn dt__btn--primary" href="' + esc(navUrl(item.place)) +
              '" target="_blank" rel="noopener">' + ICON_NAV + '按这段导航</a>'
            : '') +
        '</div>' +
      '</div>'
    );
  }

  function openRouteDetail(dayId, itemIdx) {
    const day = DATA.days.find((d) => d.id === dayId);
    if (!day) return;
    $('#detailBody').innerHTML = routeDetailHtml(day, itemIdx);
    $('#detail').classList.add('is-open');
    $('#detailPanel').scrollTop = 0;
    detailId = 'leg:' + dayId + ':' + itemIdx;
    document.body.classList.add('detail-open');
  }

  /** 点路线行：地图只留这一段 + 打开路线详情 */
  function focusLeg(dayId, itemIdx, destId) {
    const day = DATA.days.find((d) => d.id === dayId);
    if (!day) return;

    state.active = null;
    $$('.item.is-active').forEach((el) => el.classList.remove('is-active'));
    $$('.leg.is-active').forEach((el) => el.classList.remove('is-active'));

    const row = document.querySelector(
      '.leg[data-day="' + dayId + '"][data-leg="' + itemIdx + '"]'
    );
    if (row) row.classList.add('is-active');

    const offset = day.from ? 1 : 0;
    const legIndex = itemIdx + offset - 1;

    if (TripMap.isReady()) TripMap.focusLeg(dayId, legIndex, destId);
    openRouteDetail(dayId, itemIdx);

    const prev = itemIdx > 0 ? day.items[itemIdx - 1] : null;
    const fromName = prev ? (prev.place && prev.place.name) || prev.title
      : (day.from && day.from.name) || '起点';
    const toName = (day.items[itemIdx].place && day.items[itemIdx].place.name) ||
      day.items[itemIdx].title;
    setLabel(fromName + ' → ' + toName);

    const fabText = $('#fabText');
    if (fabText) fabText.textContent = '地图 · 这段路';
  }

  function openDetail(id) {
    const item = items.get(id);
    if (!item) return;
    const dayId = itemDay.get(id);
    const day = DATA.days.find((d) => d.id === dayId);
    if (!day) return;

    const idx = day.items.findIndex((x) => x.id === id);
    const base = legForItem(day, idx);      // 从哪来 + 手写的距离时间
    const eng = legCache.get(id);           // 真实路网算出来的

    let leg = base;
    if (base && eng) {
      leg = {
        from: base.from,
        mode: eng.mode || base.mode,
        dist: TripRoute.fmtDistance(eng.distance),
        dur: TripRoute.fmtDuration(eng.duration)
      };
    }

    $('#detailBody').innerHTML = detailHtml(item, day, idx, leg);
    $('#detail').classList.add('is-open');
    $('#detailPanel').scrollTop = 0;
    detailId = id;
    document.body.classList.add('detail-open');
  }

  function closeDetail() {
    $('#detail').classList.remove('is-open');
    document.body.classList.remove('detail-open');
    detailId = null;
  }

  /* ---------- 3. 视图状态 ---------- */

  function applyView() {
    $$('.day-block').forEach((block) => {
      const dayOk = state.day === 'all' || block.dataset.day === state.day;

      let shown = 0;
      $$('.item', block).forEach((el) => {
        const typeOk = state.filter === 'all' || el.dataset.type === state.filter;
        const on = dayOk && typeOk;
        el.hidden = !on;
        if (on) shown++;
      });

      block.hidden = !dayOk || shown === 0;
    });

    $$('.day-tab').forEach((tab) => {
      tab.setAttribute('aria-selected', String(tab.dataset.day === state.day));
    });
    $$('.chip').forEach((chip) => {
      chip.setAttribute('aria-pressed', String(chip.dataset.type === state.filter));
    });
  }

  function setDay(day, opts) {
    const o = opts || {};
    state.day = day;

    // 换天时把选中态清掉，地图上也退出聚焦
    if (state.active) {
      state.active = null;
      $$('.item.is-active').forEach((el) => el.classList.remove('is-active'));
    }

    if (TripMap.isReady()) TripMap.showDay(day);
    applyView();
    setLabel(dayLabel(day));
    if (day !== 'all') loadDayRoute(day);

    if (day !== 'all' && o.scroll !== false) {
      const block = $('#day-' + day);
      if (block) block.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
    if (day === 'all' && o.scroll === 'top') {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
    writeHash();
  }

  function setFilter(type) {
    state.filter = type;
    if (state.active) {
      state.active = null;
      $$('.item.is-active').forEach((el) => el.classList.remove('is-active'));
    }
    if (TripMap.isReady()) TripMap.setFilter(type);
    applyView();
  }

  function selectItem(id, opts) {
    const o = opts || {};
    if (!items.has(id)) return;
    state.active = id;

    $$('.item.is-active').forEach((el) => el.classList.remove('is-active'));
    const card = $('.item[data-id="' + id + '"]');
    if (card) {
      card.classList.add('is-active');
      if (o.scroll !== false) {
        card.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }

    // 手机上先抽屉后飞行，否则地图在屏幕外飞，展开时看到的是全程而不是这一站
    const openingSheet =
      isMobile() && o.openSheet !== false && !$('#mapPane').classList.contains('is-open');
    if (openingSheet) openSheet();

    if (TripMap.isReady()) {
      const run = () => TripMap.select(id, { fly: o.fly !== false, popup: o.popup !== false });
      if (openingSheet) window.setTimeout(run, 360);
      else run();
    }

    setLabel(items.get(id).title);
    writeHash('#' + id);

    // 手机上卡片只是选中，不弹窗、不跳地图；用悬浮按钮上的名字提示「地图里已经定位到它了」
    const fabText = $('#fabText');
    if (fabText) {
      const t = items.get(id).title;
      fabText.textContent = t.length > 6 ? '地图 · ' + t.slice(0, 6) + '…' : '地图 · ' + t;
    }
  }

  function clearActive() {
    state.active = null;
    $$('.item.is-active').forEach((el) => el.classList.remove('is-active'));
    if (TripMap.isReady()) TripMap.clearSelection();
    setLabel(dayLabel(state.day));
    const fabText = $('#fabText');
    if (fabText) fabText.textContent = '地图';
    writeHash();
  }

  function dayLabel(dayId) {
    if (dayId === 'all') return '全程 · 点左侧卡片看位置';
    const d = DATA.days.find((x) => x.id === dayId);
    return d ? d.short + ' · ' + d.title : '全程';
  }

  function setLabel(text) {
    const el = $('#mapLabel');
    if (el) el.textContent = text;
  }

  function writeHash(hash) {
    const next = hash == null ? '#' + state.day : hash;
    try {
      history.replaceState(null, '', next);
    } catch (e) {
      /* file:// 下部分浏览器禁止 replaceState，忽略即可 */
    }
  }

  /* ---------- 4. 手机抽屉 ---------- */

  function openSheet() {
    const pane = $('#mapPane');
    if (!pane) return;
    pane.classList.add('is-open');
    $('#backdrop').classList.add('is-open');
    document.body.classList.add('sheet-open');
    $('#mapFab').setAttribute('aria-expanded', 'true');
    if (TripMap.isReady()) TripMap.resize();
  }

  function closeSheet() {
    const pane = $('#mapPane');
    if (!pane) return;
    pane.classList.remove('is-open');
    $('#backdrop').classList.remove('is-open');
    document.body.classList.remove('sheet-open');
    $('#mapFab').setAttribute('aria-expanded', 'false');
  }

  /* ---------- 5. 事件绑定 ---------- */

  function bind() {
    // 日期
    $('#days').addEventListener('click', (e) => {
      const tab = e.target.closest('.day-tab');
      if (!tab) return;
      closeDetail();
      setDay(tab.dataset.day);
      closeSheet();
    });

    // 筛选
    $('#filters').addEventListener('click', (e) => {
      const chip = e.target.closest('.chip');
      if (!chip) return;
      closeDetail();
      setFilter(chip.dataset.type);
    });

    // 卡片：只选中 + 定位地图，不弹窗
    $('#timeline').addEventListener('click', (e) => {
      if (e.target.closest('.nav-btn')) {
        e.stopPropagation();
        return;
      }
      const dt = e.target.closest('.dt-open');
      if (dt) {
        e.stopPropagation();
        openDetail(dt.dataset.detail);
        return;
      }
      const routeBtn = e.target.closest('.leg__more');
      if (routeBtn) {
        e.stopPropagation();
        const row = routeBtn.closest('.leg');
        openRouteDetail(row.dataset.day, Number(row.dataset.leg));
        return;
      }
      const legRow = e.target.closest('.leg');
      if (legRow) {
        e.stopPropagation();
        focusLeg(legRow.dataset.day, Number(legRow.dataset.leg), legRow.dataset.dest);
        return;
      }
      const card = e.target.closest('.item');
      if (!card) return;
      selectItem(card.dataset.id, { openSheet: false });
    });

    $('#timeline').addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const card = e.target.closest('.item');
      if (!card || e.target.closest('.dt-open')) return;
      e.preventDefault();
      selectItem(card.dataset.id, { openSheet: false });
    });

    // 地图标记 -> 卡片
    document.addEventListener('tripmap:select', (e) => {
      const id = e.detail.id;
      const item = items.get(id);
      const dayId = itemDay.get(id);
      if (!item) return;

      // 卡片可能被当前的日期 / 类型筛选藏起来了，先切回来
      if (state.day !== 'all' && state.day !== dayId) setDay(dayId, { scroll: false });
      if (state.filter !== 'all' && state.filter !== item.type) setFilter('all');

      selectItem(id, { fly: false, popup: false, openSheet: false });
      openDetail(id);
    });
    document.addEventListener('tripmap:blank', () => clearActive());

    // 详情弹窗
    $('#detailClose').addEventListener('click', closeDetail);
    $('#detailBackdrop').addEventListener('click', closeDetail);
    $('#detail').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-copy]');
      if (!btn) return;
      const text = btn.getAttribute('data-copy');
      const done = () => {
        btn.textContent = '已复制';
        window.setTimeout(() => { btn.textContent = '复制坐标'; }, 1600);
      };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done).catch(done);
      } else {
        done();
      }
    });

    // 手机地图
    $('#mapFab').addEventListener('click', openSheet);
    $('#backdrop').addEventListener('click', closeSheet);
    $('#mapClose').addEventListener('click', closeSheet);

    // 水墨滤镜
    $('#inkToggle').addEventListener('click', (e) => {
      const btn = e.currentTarget;
      const on = btn.getAttribute('aria-pressed') !== 'true';
      btn.setAttribute('aria-pressed', String(on));
      TripMap.setInk(on);
    });

    // 回到全程
    $('#fitAll').addEventListener('click', () => {
      setDay('all');
      if (TripMap.isReady()) TripMap.fitAll();
    });

    // 清单
    $('#checklist').addEventListener('change', (e) => {
      const box = e.target;
      if (!box.matches('input[type=checkbox]')) return;
      checked[box.dataset.label] = box.checked;
      try {
        localStorage.setItem(CHECK_KEY, JSON.stringify(checked));
      } catch (err) { /* 隐私模式下写不进去，忽略 */ }
      updateCheckProgress();
    });

    // Esc 先关详情，再关抽屉
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      if (detailId) {
        closeDetail();
        return;
      }
      closeSheet();
    });

    // 打印
    $('#printBtn').addEventListener('click', () => window.print());

    // 精简 / 详细
    const compactBtn = $('#compactBtn');
    if (compactBtn) compactBtn.addEventListener('click', toggleCompact);

    // 表格编辑
    const tableBtn = $('#tableViewBtn');
    if (tableBtn) {
      tableBtn.addEventListener('click', () => {
        if (window.TripTable) window.TripTable.open();
      });
    }

    // 断点变化时重置抽屉
    MOBILE_Q.addEventListener('change', () => {
      closeSheet();
      if (TripMap.isReady()) TripMap.resize();
    });
  }

  /* ---------- 5.5 数据替换 / 表格驱动 ---------- */

  function persist() {
    try { window.localStorage.setItem('shanxi-trip.data.v2', JSON.stringify(DATA)); } catch (e) {}
    if (typeof window.__tripSave === 'function') {
      try { window.__tripSave(DATA); } catch (e) { console.error(e); }
    }
  }

  /** 用新数据整体重渲染（表格编辑、导入之后调用） */
  function rebuild() {
    items.clear();
    itemDay.clear();
    legCache.clear();
    dayLegs.clear();
    detailId = null;

    if (state.active && !items.has(state.active)) state.active = null;

    renderHero();
    renderTabs();
    renderTimeline();
    renderBudget();
    renderChecklist();
    renderTips();
    applyView();
    syncCompact();

    if (window.TripMap && TripMap.isReady && TripMap.isReady()) {
      TripMap.setData(DATA.days);
      TripMap.showDay(state.day);
      TripMap.setFilter(state.filter);
      TripMap.clearSelection();
      TripMap.resize();
    }

    // 路线按天重新算（路由层有缓存，重复算很快）
    DATA.days.forEach((d) => loadDayRoute(d.id));
  }

  function replaceData(next, opts) {
    if (!next || !Array.isArray(next.days) || !next.days.length) return false;
    DATA = next;
    if (!opts || opts.persist !== false) persist();
    rebuild();
    return true;
  }

  function resetData() {
    try { window.localStorage.removeItem('shanxi-trip.data.v2'); } catch (e) {}
    DATA = window.TRIP;
    rebuild();
  }

  function syncCompact() {
    document.body.classList.toggle('compact', !!state.compact);
    const btn = $('#compactBtn');
    if (btn) btn.textContent = state.compact ? '详细' : '精简';
  }

  function toggleCompact() {
    state.compact = !state.compact;
    try { window.localStorage.setItem('shanxi-trip.compact', state.compact ? '1' : '0'); } catch (e) {}
    syncCompact();
  }

  window.TripApp = {
    get data() { return DATA; },
    replaceData: replaceData,
    reset: resetData,
    rebuild: rebuild,
    persist: persist,
    state: state
  };

  /* ---------- 6. 启动 ---------- */

  function boot() {
    try { state.compact = window.localStorage.getItem('shanxi-trip.compact') === '1'; } catch (e) {}
    renderHero();
    renderTabs();
    renderTimeline();
    renderBudget();
    renderChecklist();
    renderTips();
    bind();
    applyView();

    // 从 hash 恢复
    const hash = decodeURIComponent(location.hash.replace('#', ''));
    if (hash && /^d\d/.test(hash)) {
      const dayId = hash.slice(0, 2);
      if ($('#day-' + dayId)) {
        setDay(dayId, { scroll: false });
        if (items.has(hash)) {
          window.setTimeout(() => selectItem(hash, { scroll: false, openSheet: false }), 400);
        }
      }
    }

    // 工具栏高度 -> CSS 变量（地图 sticky 定位要用）
    const toolbar = $('#toolbar');
    const syncH = () => {
      document.documentElement.style.setProperty('--toolbar-h', toolbar.offsetHeight + 'px');
    };
    syncH();
    if (window.ResizeObserver) new ResizeObserver(syncH).observe(toolbar);
    window.addEventListener('resize', syncH);

    // 地图
    loadLeaflet().then((ok) => {
      if (!ok || !window.L) {
        $('#mapPane').classList.add('is-failed');
        return;
      }
      TripMap.init($('#map'))
        .then(() => {
          TripMap.setData(DATA.days);
          TripMap.showDay(state.day);
          TripMap.setFilter(state.filter);
          if (state.active) TripMap.select(state.active, { fly: true, popup: false });

          // 等工具栏高度、地图容器尺寸都稳定后再校准一次，
          // 否则初始 fitBounds 会按旧容器算缩放，导致太原被挤出画面
          window.setTimeout(() => {
            TripMap.resize();
            window.setTimeout(() => {
              if (!TripMap.isReady()) return;
              // 已经选中了某一站就别再用全程视野盖掉它
              if (state.active) TripMap.select(state.active, { fly: true, popup: false });
              else if (state.day === 'all') TripMap.fitAll();
              else TripMap.showDay(state.day);
            }, 220);
          }, 320);

          // 真实路线：先算当前这天，其余按顺序补（别把公共服务打崩）
          const ids = DATA.days.map((d) => d.id);
          const first = state.day !== 'all' && ids.indexOf(state.day) >= 0 ? state.day : ids[0];
          loadDayRoute(first);

          (async () => {
            for (const id of ids) {
              if (id === first) continue;
              await loadDayRoute(id);
              await new Promise((r) => window.setTimeout(r, 600));
            }
          })();
        })
        .catch(() => $('#mapPane').classList.add('is-failed'));
    });

    $('#mapRetry').addEventListener('click', () => location.reload());
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();








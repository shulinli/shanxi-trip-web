/* =========================================================================
 * 地图适配层
 * -------------------------------------------------------------------------
 * 对外只暴露这几个方法，页面其他部分不直接碰 Leaflet：
 *   TripMap.init(el)          初始化
 *   TripMap.setData(days)     灌入行程数据，生成标记与路线
 *   TripMap.showDay(dayId)    只显示某天（'all' 显示全部）
 *   TripMap.setFilter(types)  按类型过滤
 *   TripMap.select(itemId)    选中并飞过去
 *   TripMap.fit(dayId)        缩放到某天范围
 *   TripMap.setInk(bool)      水墨滤镜
 *   TripMap.resize()          容器尺寸变化（手机抽屉展开时）
 *
 * 以后如果要换成高德 JS API 原生，只需要重新实现这几个方法，
 * app.js 和 style.css 都不用动。
 * ========================================================================= */

window.TripMap = (function () {
  'use strict';

  /* 高德栅格瓦片（GCJ-02 坐标系，无需 Key） */
  const TILE_URL =
    'https://webrd0{s}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x={x}&y={y}&z={z}';
  const TILE_SUBDOMAINS = ['1', '2', '3', '4'];
  const ATTRIBUTION = '底图 © 高德地图 · 行程数据自制';

  const TYPE_COLOR = {
    sight: '#b23a2e',
    food: '#c08a3e',
    hotel: '#3d5a68',
    transport: '#6b7f8c',
    car: '#8a6a4a'
  };

  const TYPE_GLYPH = {
    sight: '景',
    food: '食',
    hotel: '宿',
    transport: '车',
    car: '租'
  };

  const TYPE_NAME = {
    sight: '景点',
    food: '餐饮',
    hotel: '住宿',
    transport: '交通',
    car: '租还车'
  };

  let map = null;
  let ready = false;
  let tileLayer = null;

  /** itemId -> { marker, item } */
  const markers = new Map();
  /** dayId -> { group, line } */
  const dayGroups = new Map();

  let allMarkers = null;      // L.layerGroup
  const routes = new Map();   // dayId -> L.polyline[]
  const labels = new Map();   // dayId -> L.marker[]（每段的耗时标签）
  const dayFrom = new Map();  // dayId -> [lat, lng]（当天的出发地，用来算视野）

  let currentDay = 'all';
  let currentFilter = 'all';
  let activeId = null;
  let activeLeg = null;       // { dayId, index } 当前选中的那一段
  /* 聚焦：选中某一项时只显示这一项
     - 地点：只留这个点
     - 行程段：留起点 + 终点 + 这一段路线 */
  let focus = null;           // { dayId, order, isLeg, legIndex }

  /* ---------- 工具 ---------- */

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
  }

  function money(n) {
    if (n == null || n === 0) return '';
    return typeof n === 'number' ? '¥' + n : String(n);
  }

  function popupHtml(item) {
    const metaBits = [];
    if (item.time) metaBits.push(esc(item.time) + (item.endTime ? '–' + esc(item.endTime) : ''));
    if (item.meta && item.meta.duration) metaBits.push(esc(item.meta.duration));
    if (item.meta && item.meta.ticket) metaBits.push('门票 ' + money(item.meta.ticket));
    if (item.meta && item.meta.perPerson) metaBits.push('人均 ' + money(item.meta.perPerson));
    if (item.meta && item.meta.cost) metaBits.push('约 ' + money(item.meta.cost));

    return (
      '<div class="pop" style="--c:' + (TYPE_COLOR[item.type] || '#6e6a63') + '">' +
        '<div class="pop__kind">' + esc(TYPE_NAME[item.type] || item.type) + '</div>' +
        '<div class="pop__title">' + esc(item.title) + '</div>' +
        (metaBits.length ? '<div class="pop__meta">' + metaBits.join(' · ') + '</div>' : '') +
      '</div>'
    );
  }

  function markerIcon(item) {
    const color = TYPE_COLOR[item.type] || '#6e6a63';
    const glyph = TYPE_GLYPH[item.type] || '·';
    return L.divIcon({
      className: 'mk-wrap',
      html: '<div class="mk" style="--c:' + color + '">' + glyph + '</div>',
      iconSize: [30, 30],
      iconAnchor: [15, 15],
      popupAnchor: [0, -18]
    });
  }

  /** 二次贝塞尔弧线，让路线不至于贴着直线叠在一起 */
  function arc(a, b) {
    const [x1, y1] = a;
    const [x2, y2] = b;
    const dLng = Math.abs(x2 - x1);
    const dLat = Math.abs(y2 - y1);
    const dist = Math.sqrt(dLng * dLng + dLat * dLat) * 111; // 粗略公里
    let bend = 0.14;
    if (dist > 150) bend = 0.05;
    else if (dist > 60) bend = 0.09;

    const mx = (x1 + x2) / 2;
    const my = (y1 + y2) / 2;
    const cx = mx - (y2 - y1) * bend;
    const cy = my + (x2 - x1) * bend;

    const pts = [];
    const steps = 26;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const u = 1 - t;
      const x = u * u * x1 + 2 * u * t * cx + t * t * x2;
      const y = u * u * y1 + 2 * u * t * cy + t * t * y2;
      pts.push([y, x]); // Leaflet 是 [lat, lng]
    }
    return pts;
  }

  /* 老城里几个点距离只有几十米，缩小时图标会叠成一坨。
     按类型做一点像素偏移（只改图标外观，不改真实坐标），放大到街道级就归位。 */
  const SPREAD = {
    sight: [-11, -10],
    food: [11, -10],
    hotel: [-11, 8],
    car: [11, 8],
    transport: [0, 13]
  };

  function applySpread() {
    if (!map) return;
    const on = map.getZoom() < 14.5;
    markers.forEach((m) => {
      const el = m.getElement() && m.getElement().querySelector('.mk');
      if (!el) return;
      const off = on ? (SPREAD[m.__item.type] || [0, 0]) : [0, 0];
      el.style.setProperty('--ox', off[0] + 'px');
      el.style.setProperty('--oy', off[1] + 'px');
    });
  }

  /* ---------- 初始化 ---------- */

  function init(el) {
    map = L.map(el, {
      center: [38.6, 112.9],
      zoom: 8,
      zoomControl: false,
      attributionControl: true,
      minZoom: 4,
      maxZoom: 18,
      zoomSnap: 0.5,
      wheelPxPerZoomLevel: 110,
      preferCanvas: false
    });

    tileLayer = L.tileLayer(TILE_URL, {
      subdomains: TILE_SUBDOMAINS,
      maxZoom: 18,
      minZoom: 4,
      attribution: ATTRIBUTION,
      detectRetina: false
    }).addTo(map);

    tileLayer.on('tileerror', () => {
      // 单块瓦片失败不处理（高德偶发），整体失败由 app.js 判断
    });

    L.control.zoom({ position: 'bottomright' }).addTo(map);

    allMarkers = L.layerGroup().addTo(map);
    ready = true;

    // 地图上点空白处，取消选中
    map.on('click', () => {
      if (activeId) document.dispatchEvent(new CustomEvent('tripmap:blank'));
    });

    map.on('zoomend', () => {
      applySpread();
      applyVisibility();
    });

    // 第一次布局完成后再校准一次尺寸，否则 fitBounds 会按旧容器大小算缩放
    window.requestAnimationFrame(() => {
      map.invalidateSize();
    });

    return Promise.resolve(map);
  }

  /* ---------- 数据 ---------- */

  function setData(days) {
    if (!ready) return;

    markers.clear();
    routes.clear();
    labels.clear();
    dayFrom.clear();
    allMarkers.clearLayers();
    dayGroups.clear();

    days.forEach((day) => {
      const points = [];
      // 有「出发地」时，第一个点在路线里排第 1（第 0 是酒店），序号要整体后移
      const offset = day.from ? 1 : 0;
      if (day.from) dayFrom.set(day.id, [day.from.lat, day.from.lng]);

      day.items.forEach((item) => {
        if (!item.place || typeof item.place.lat !== 'number') return;

        const ll = [item.place.lat, item.place.lng];
        points.push({ ll, item });

        const marker = L.marker(ll, {
          icon: markerIcon(item),
          riseOnHover: true,
          keyboard: false,
          title: item.title
        });

        marker.on('click', () => {
          document.dispatchEvent(
            new CustomEvent('tripmap:select', { detail: { id: item.id } })
          );
        });

        marker.__item = item;
        marker.__order = points.length - 1 + offset;
        marker.__dayId = day.id;
        markers.set(item.id, marker);
        allMarkers.addLayer(marker);
      });

      // 先画示意弧线占位，真实路线到了再替换。
      // path 里把「出发地」也算进去，路段序号才和真实路线一致
      const zig = [];
      if (day.from) zig.push([day.from.lat, day.from.lng]);
      points.forEach((p) => zig.push(p.ll));

      const lines = [];
      for (let i = 1; i < zig.length; i++) {
        const a = [zig[i - 1][1], zig[i - 1][0]];
        const b = [zig[i][1], zig[i][0]];
        if (a[0] === b[0] && a[1] === b[1]) continue;

        const path = arc(a, b);
        const casing = L.polyline(path, {
          color: CASING_COLOR,
          weight: 8,
          opacity: 0.85,
          lineCap: 'round',
          interactive: false,
          className: 'route-casing'
        });
        casing.__leg = { mode: 'drive' };
        casing.__legIndex = i - 1;
        casing.__casing = true;
        lines.push(casing);
        allMarkers.addLayer(casing);

        const line = L.polyline(path, {
          color: '#b53a2b',
          weight: 4,
          opacity: 0.7,
          lineCap: 'round',
          className: 'route-line'
        });
        line.__leg = { mode: 'drive' };
        line.__placeholder = true;
        line.__legIndex = i - 1;
        lines.push(line);
        allMarkers.addLayer(line);
      }
      routes.set(day.id, lines);
    });

    fitAll();
    applySpread();
  }

  /* ---------- 真实路线 ---------- */

  /** 四种走法，四种线型 */
  const MODE_STYLE = {
    drive: { color: '#b53a2b', weight: 4, dash: null, opacity: 0.92 },
    bus: { color: '#2f5871', weight: 4, dash: '9 6', opacity: 0.92 },
    walk: { color: '#5f7a4b', weight: 3, dash: '2 6', opacity: 0.95 },
    train: { color: '#28455c', weight: 4, dash: '16 8', opacity: 0.85 },
    flight: { color: '#6b5b7a', weight: 3, dash: '4 9', opacity: 0.7 }
  };

  const CASING_COLOR = '#fffdf6';

  function lineStyle(line, dayId) {
    const leg = line.__leg || {};
    const mode = leg.mode || 'drive';
    const st = MODE_STYLE[mode] || MODE_STYLE.drive;
    const isActive =
      activeLeg && activeLeg.dayId === dayId && activeLeg.index === line.__legIndex;
    const dayOn = currentDay === 'all' || currentDay === dayId;

    // 白色描边垫在彩色线下面，压在高德底图上才看得清
    if (line.__casing) {
      return {
        color: CASING_COLOR,
        weight: (isActive ? 8 : st.weight) + 4,
        opacity: isActive ? 1 : dayOn ? 0.9 : 0.25,
        lineCap: 'round',
        lineJoin: 'round'
      };
    }

    return {
      color: st.color,
      weight: isActive ? 6 : st.weight,
      opacity: isActive ? 1 : dayOn ? st.opacity : 0.2,
      dashArray: st.dash,
      lineCap: 'round',
      lineJoin: 'round'
    };
  }

  function styleAllLines() {
    routes.forEach((lines, dayId) => {
      lines.forEach((line) => line.setStyle(lineStyle(line, dayId)));
    });
  }

  /**
   * 用真实路网替换某一天的示意线
   * @param {string} dayId
   * @param {Array<{mode,distance,duration,geometry}>} legs
   */
  function setDayRoute(dayId, legs) {
    if (!ready || !legs || !legs.length) return;

    (routes.get(dayId) || []).forEach((l) => allMarkers.removeLayer(l));
    (labels.get(dayId) || []).forEach((m) => allMarkers.removeLayer(m));

    const dayLines = [];
    const dayLabels = [];

    legs.forEach((leg, i) => {
      if (!leg.geometry || leg.geometry.length < 2 || leg.mode === 'stop') return;

      const casing = L.polyline(leg.geometry, {
        color: CASING_COLOR,
        weight: (MODE_STYLE[leg.mode] || MODE_STYLE.drive).weight + 4,
        opacity: 0.9,
        lineCap: 'round',
        lineJoin: 'round',
        interactive: false,
        className: 'route-casing'
      });
      casing.__leg = leg;
      casing.__legIndex = i;
      casing.__casing = true;
      dayLines.push(casing);
      allMarkers.addLayer(casing);

      const line = L.polyline(leg.geometry, Object.assign(lineStyle({ __leg: leg, __legIndex: i }, dayId), {
        className: 'route-line'
      }));
      line.__leg = leg;
      line.__legIndex = i;
      dayLines.push(line);
      allMarkers.addLayer(line);

      // 几十米的路段不挂标签，否则老城里几个标签会叠在一起
      const showLabel =
        leg.distance >= 600 || leg.mode === 'train' || leg.mode === 'flight';
      if (!showLabel) return;

      // 只有两个点的线段（铁路 / 直线示意）标签要放在真正的中点上，
      // 否则会贴到终点，和终点的标记叠在一起
      const g = leg.geometry;
      const mid = g.length > 2
        ? g[Math.floor(g.length / 2)]
        : [(g[0][0] + g[1][0]) / 2, (g[0][1] + g[1][1]) / 2];
      const modeClass =
        leg.mode === 'walk' ? ' seg-label--walk'
          : leg.mode === 'bus' ? ' seg-label--bus'
            : (leg.mode === 'train' || leg.mode === 'flight') ? ' seg-label--rail'
              : '';
      const marker = L.marker(mid, {
        icon: L.divIcon({
          className: 'seg-label-wrap',
          html:
            '<span class="seg-label' + modeClass + '">' +
            window.TripRoute.label(leg) +
            '</span>',
          iconSize: [0, 0],
          iconAnchor: [0, 0]
        }),
        interactive: false,
        keyboard: false,
        zIndexOffset: -100
      });
      marker.__leg = leg;
      marker.__legIndex = i;
      marker.__minZoom = leg.mode === 'walk' ? 13 : 0;
      dayLabels.push(marker);
      allMarkers.addLayer(marker);
    });

    routes.set(dayId, dayLines);
    labels.set(dayId, dayLabels);
    applyVisibility();
    styleAllLines();
  }

  /* ---------- 显示控制 ---------- */

  function applyVisibility() {
    const day = currentDay;
    const filter = currentFilter;

    markers.forEach((marker, id) => {
      const item = marker.__item;
      const dayOk = day === 'all' || id.indexOf(day + '-') === 0;
      const filterOk = filter === 'all' || item.type === filter;

      let show = dayOk && filterOk;

      // 聚焦模式：只留选中的那一项；选中的是一段行程时，起点也留着
      if (focus) {
        const sameDay = marker.__dayId === focus.dayId;
        const inFocus =
          marker.__order === focus.order ||
          (focus.isLeg && marker.__order === focus.order - 1);
        show = show && sameDay && inFocus;
      }

      if (show) {
        if (!allMarkers.hasLayer(marker)) allMarkers.addLayer(marker);
        marker.getElement()?.classList.remove('is-dim');
      } else if (allMarkers.hasLayer(marker)) {
        allMarkers.removeLayer(marker);
      }
    });

    routes.forEach((lines, dayId) => {
      const dayOn = day === 'all' || day === dayId;
      lines.forEach((line) => {
        let show = dayOn;
        if (focus) {
          show = focus.isLeg && dayId === focus.dayId && line.__legIndex === focus.legIndex;
        }
        const has = allMarkers.hasLayer(line);
        if (show && !has) allMarkers.addLayer(line);
        if (!show && has) allMarkers.removeLayer(line);
      });
    });

    // 耗时标签：聚焦时只留这一段；平时只看当天，总览只留跨城的几段
    labels.forEach((list, dayId) => {
      const sameDay = day === dayId;
      list.forEach((m) => {
        let show;
        if (focus) {
          show = focus.isLeg && dayId === focus.dayId && m.__legIndex === focus.legIndex;
        } else {
          const big = m.__leg && m.__leg.distance >= 25000;
          const zoomOk = map.getZoom() >= (m.__minZoom || 0);
          show = (day === 'all' || sameDay) && zoomOk && (sameDay || (day === 'all' && big));
        }

        const has = allMarkers.hasLayer(m);
        if (show && !has) allMarkers.addLayer(m);
        if (!show && has) allMarkers.removeLayer(m);
      });
    });

    styleAllLines();
    applySpread();
  }

  function clearFocus() {
    focus = null;
    activeLeg = null;
  }

  function showDay(dayId) {
    currentDay = dayId || 'all';
    clearFocus();
    applyVisibility();
    fit();
  }

  function setFilter(type) {
    currentFilter = type || 'all';
    clearFocus();
    applyVisibility();
  }

  function visiblePoints() {
    const pts = [];
    markers.forEach((marker, id) => {
      const dayOk = currentDay === 'all' || id.indexOf(currentDay + '-') === 0;
      const filterOk = currentFilter === 'all' || marker.__item.type === currentFilter;
      if (dayOk && filterOk) pts.push(marker.getLatLng());
    });

    // 当天的第一段路是从酒店出发的，酒店没有标记，但算视野时要把这一段带上
    if (currentDay !== 'all') {
      const f = dayFrom.get(currentDay);
      if (f) pts.push(L.latLng(f[0], f[1]));
    }

    return pts;
  }

  /** 桌面端地图比视口高（sticky），底部会被裁掉一块，
      缩放到范围时把这块补进 padding，否则最南边的太原会被切出画面。
      手机端地图是抽屉，没有裁切问题，必须返回 0，否则会算出荒唐的缩放。 */
  function visibleCrop() {
    if (window.matchMedia('(max-width: 1023px)').matches) return 0;
    const el = map.getContainer();
    const r = el.getBoundingClientRect();
    const visible = Math.min(r.bottom, window.innerHeight) - Math.max(r.top, 0);
    return Math.max(0, Math.min(420, r.height - visible));
  }

  function fitAll() {
    currentDay = 'all';
    clearFocus();
    applyVisibility();
    const pts = visiblePoints();
    if (!pts.length) return;
    map.fitBounds(L.latLngBounds(pts), {
      paddingTopLeft: [46, 46],
      paddingBottomRight: [46, 46 + visibleCrop()],
      maxZoom: 12,
      animate: true
    });
  }

  function fit() {
    const pts = visiblePoints();
    if (!pts.length) return;
    if (pts.length === 1) {
      map.flyTo(pts[0], 13, { duration: 0.8 });
      return;
    }
    map.flyToBounds(L.latLngBounds(pts), {
      paddingTopLeft: [46, 46],
      paddingBottomRight: [46, 46 + visibleCrop()],
      maxZoom: 13,
      duration: 0.8
    });
  }

  /* ---------- 选中 ---------- */

  function select(id, opts) {
    const marker = markers.get(id);
    if (!marker) return;
    const o = opts || {};

    markers.forEach((m) => m.getElement()?.querySelector('.mk')?.classList.remove('is-active'));
    const el = marker.getElement()?.querySelector('.mk');
    if (el) el.classList.add('is-active');

    activeId = id;

    const dayId = id.slice(0, id.indexOf('-'));
    const order = marker.__order;
    const item = marker.__item;
    // 交通 / 租还车 这种「从上一站过来」的条目，按一段行程处理：起点 + 终点 + 线
    const isLeg = (item.type === 'transport' || item.type === 'car') && order > 0;

    focus = { dayId, order, isLeg, legIndex: order - 1 };
    activeLeg = isLeg ? { dayId, index: order - 1 } : null;
    applyVisibility();

    const ll = marker.getLatLng();

    if (o.fly !== false) {
      if (isLeg) {
        const line = (routes.get(dayId) || []).find((l) => l.__legIndex === order - 1);
        if (line) {
          map.flyToBounds(line.getBounds(), {
            paddingTopLeft: [40, 40],
            paddingBottomRight: [40, 40],
            maxZoom: 15,
            duration: 0.8
          });
        } else {
          map.flyTo(ll, 15, { duration: 0.8 });
        }
      } else {
        map.flyTo(ll, 15, { duration: 0.8 });
      }
    }

    // 弹窗交给页面的详情面板，这里只负责定位和高亮
  }

  /** 只聚焦某一段路线：起点 + 终点 + 这条线 */
  function focusLeg(dayId, legIndex, destId) {
    const m = destId ? markers.get(destId) : null;

    markers.forEach((x) => x.getElement()?.querySelector('.mk')?.classList.remove('is-active'));
    activeId = null;
    focus = { dayId: dayId, order: m ? m.__order : -1, isLeg: true, legIndex: legIndex };
    activeLeg = { dayId: dayId, index: legIndex };
    applyVisibility();

    const line = (routes.get(dayId) || []).find(
      (l) => l.__legIndex === legIndex && !l.__casing
    );
    if (line && line.getBounds && line.getBounds().isValid()) {
      map.flyToBounds(line.getBounds(), {
        paddingTopLeft: [50, 50],
        paddingBottomRight: [50, 50],
        maxZoom: 15,
        duration: 0.8
      });
    }
  }

  function clearSelection() {
    markers.forEach((m) => m.getElement()?.querySelector('.mk')?.classList.remove('is-active'));
    activeId = null;
    clearFocus();
    applyVisibility();
    map.closePopup();
  }

  /** 数据更新后刷新弹窗内容（没有绑弹窗就跳过） */
  function refreshPopup(id) {
    const marker = markers.get(id);
    if (marker && marker.getPopup()) marker.setPopupContent(popupHtml(marker.__item));
  }

  function setInk(on) {
    const pane = document.querySelector('.mapPane');
    if (pane) pane.classList.toggle('is-ink', !!on);
  }

  function resize() {
    if (map) window.setTimeout(() => map.invalidateSize(), 120);
  }

  return {
    init,
    setData,
    setDayRoute,
    showDay,
    setFilter,
    select,
    focusLeg,
    clearSelection,
    refreshPopup,
    fitAll,
    fit,
    setInk,
    resize,
    getInstance: () => map,
    isReady: () => ready
  };
})();

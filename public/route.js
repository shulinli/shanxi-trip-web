/* =========================================================================
 * 真实路线服务
 * -------------------------------------------------------------------------
 * 四种走法，各自算各自的路：
 *
 *   drive 自驾  OSRM 车道（真实路网）
 *   bus   公交  OSRM 车道（公交也走马路），时间按 18 km/h 折算
 *   walk  步行  OSRM 步行（routing.openstreetmap.de 的 foot profile，走人行道/小巷）
 *   train 铁路  无公开铁路路径数据，画直线示意，时间取卡片上的车次
 *   flight 飞机 同上
 *
 * 两个坐标系要来回倒：
 *   页面数据和地图瓦片是高德坐标（GCJ-02），OSRM 只认 WGS-84
 *   所以请求前 GCJ→WGS，拿到几何再 WGS→GCJ
 *
 * 请求按「同一交通方式、连续的点」打包成一条链，一条链一次请求。
 * 结果缓存进 localStorage（30 天），刷新页面不重复请求。
 * ========================================================================= */

window.TripRoute = (function () {
  'use strict';

  /* 不想联网算路线（或者嫌慢）就把这里改成 false，页面会退回示意弧线，
     卡片上仍然显示你在 data 里手写的耗时。 */
  const ENABLED = true;

  const ENDPOINTS = {
    car: [
      'https://router.project-osrm.org/route/v1/driving/',
      'https://routing.openstreetmap.de/routed-car/route/v1/driving/'
    ],
    foot: ['https://routing.openstreetmap.de/routed-foot/route/v1/foot/']
  };

  const CACHE_KEY = 'shanxi-trip.routes.v4';
  const TTL = 30 * 24 * 3600 * 1000;

  const WALK_SPEED = 75;    // 米 / 分钟，步行兜底用
  const AUTO_WALK = 1000;   // 没写 travel 时，1 km 以内自动按步行
  const STOP_MAX = 60;      // 小于这个距离视为同一地点，不画线
  const BUS_SPEED = 18;     // km/h，公交折算速度
  const BUS_WAIT = 300;     // 秒，等车

  const PI = Math.PI;
  const A = 6378245.0;
  const EE = 0.00669342162296594323;

  /* ---------- 坐标转换 ---------- */

  function outOfChina(lng, lat) {
    return !(lng > 73.66 && lng < 135.05 && lat > 3.86 && lat < 53.55);
  }

  function tLat(x, y) {
    let r = -100.0 + 2.0 * x + 3.0 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
    r += ((20.0 * Math.sin(6.0 * x * PI) + 20.0 * Math.sin(2.0 * x * PI)) * 2.0) / 3.0;
    r += ((20.0 * Math.sin(y * PI) + 40.0 * Math.sin((y / 3.0) * PI)) * 2.0) / 3.0;
    r += ((160.0 * Math.sin((y / 12.0) * PI) + 320 * Math.sin((y * PI) / 30.0)) * 2.0) / 3.0;
    return r;
  }

  function tLng(x, y) {
    let r = 300.0 + x + 2.0 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
    r += ((20.0 * Math.sin(6.0 * x * PI) + 20.0 * Math.sin(2.0 * x * PI)) * 2.0) / 3.0;
    r += ((20.0 * Math.sin(x * PI) + 40.0 * Math.sin((x / 3.0) * PI)) * 2.0) / 3.0;
    r += ((150.0 * Math.sin((x / 12.0) * PI) + 300.0 * Math.sin((x / 30.0) * PI)) * 2.0) / 3.0;
    return r;
  }

  function wgs2gcj(lng, lat) {
    if (outOfChina(lng, lat)) return [lng, lat];
    let dLat = tLat(lng - 105.0, lat - 35.0);
    let dLng = tLng(lng - 105.0, lat - 35.0);
    const radLat = (lat / 180.0) * PI;
    let magic = Math.sin(radLat);
    magic = 1 - EE * magic * magic;
    const sqrtMagic = Math.sqrt(magic);
    dLat = (dLat * 180.0) / (((A * (1 - EE)) / (magic * sqrtMagic)) * PI);
    dLng = (dLng * 180.0) / ((A / sqrtMagic) * Math.cos(radLat) * PI);
    return [lng + dLng, lat + dLat];
  }

  /** 反向求解，迭代三次误差在 1 米内 */
  function gcj2wgs(lng, lat) {
    let w = [lng, lat];
    for (let i = 0; i < 3; i++) {
      const g = wgs2gcj(w[0], w[1]);
      w = [w[0] - (g[0] - lng), w[1] - (g[1] - lat)];
    }
    return w;
  }

  /* ---------- 小工具 ---------- */

  function meters(a, b) {
    const R = 6371000;
    const dLat = ((b.lat - a.lat) * PI) / 180;
    const dLng = ((b.lng - a.lng) * PI) / 180;
    const mid = (((a.lat + b.lat) / 2) * PI) / 180;
    const x = dLng * Math.cos(mid);
    return Math.sqrt(x * x + dLat * dLat) * R;
  }

  function fmtDistance(m) {
    if (m == null) return '';
    return m >= 1000 ? Math.round(m / 1000) + ' km' : Math.round(m / 10) * 10 + ' m';
  }

  function fmtDuration(sec) {
    if (sec == null) return '';
    const min = Math.round(sec / 60);
    if (min < 60) return min + ' min';
    const h = Math.floor(min / 60);
    const m = min % 60;
    return h + 'h' + (m ? String(m).padStart(2, '0') : '');
  }

  const MODE_PREFIX = {
    walk: '步行 ',
    bus: '公交 ',
    train: '高铁 ',
    flight: '飞行 '
  };

  /** 地图标签上的文案：1h08 · 86km / 步行 12 min · 900 m */
  function label(leg) {
    return (MODE_PREFIX[leg.mode] || '') +
      fmtDuration(leg.duration) + ' · ' + fmtDistance(leg.distance);
  }

  /* ---------- 缓存 ---------- */

  function readCache() {
    try {
      return JSON.parse(localStorage.getItem(CACHE_KEY) || '{}');
    } catch (e) {
      return {};
    }
  }

  function writeCache(obj) {
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify(obj));
    } catch (e) {
      /* 超配额或被禁，忽略 */
    }
  }

  function cacheKey(points) {
    return points.map((p) => p.lng.toFixed(4) + ',' + p.lat.toFixed(4)).join('|');
  }

  function compact(legs) {
    return legs.map((l) => ({
      mode: l.mode,
      distance: Math.round(l.distance),
      duration: Math.round(l.duration),
      geometry: l.geometry.map((p) => [+p[0].toFixed(5), +p[1].toFixed(5)])
    }));
  }

  /* ---------- 几何切分 ---------- */

  /** 按顺序找每个途经点在路线几何上的最近顶点 */
  function nearestIndices(coords, waypoints) {
    let from = 0;
    return waypoints.map((wp) => {
      let best = from;
      let bestD = Infinity;
      for (let i = from; i < coords.length; i++) {
        const dx = coords[i][0] - wp[0];
        const dy = coords[i][1] - wp[1];
        const d = dx * dx + dy * dy;
        if (d < bestD) {
          bestD = d;
          best = i;
        }
      }
      from = best;
      return best;
    });
  }

  function straightLeg(a, b, mode, duration) {
    const straight = meters(a, b);
    return {
      mode: mode,
      distance: straight,
      duration: duration != null ? duration : (straight / WALK_SPEED) * 60,
      geometry: [
        [a.lat, a.lng],
        [b.lat, b.lng]
      ]
    };
  }

  /** 公交时间：按路网距离折算，加等车 */
  function busDuration(distanceM) {
    return (distanceM / 1000 / BUS_SPEED) * 3600 + BUS_WAIT;
  }

  function buildLegs(route, points, wgsPoints, modes) {
    const coords = route.geometry.coordinates;
    const idx = nearestIndices(coords, wgsPoints);
    const legs = [];

    for (let i = 0; i < points.length - 1; i++) {
      const slice =
        idx[i + 1] > idx[i]
          ? coords.slice(idx[i], idx[i + 1] + 1)
          : [coords[idx[i]], coords[idx[i + 1]]];

      // WGS -> GCJ，同时把 [lng,lat] 翻成 Leaflet 的 [lat,lng]
      const geometry = slice.map((c) => {
        const g = wgs2gcj(c[0], c[1]);
        return [g[1], g[0]];
      });

      const raw = route.legs[i] || {};
      const mode = modes[i] || 'drive';
      const distance = raw.distance != null ? raw.distance : meters(points[i], points[i + 1]);
      var duration = raw.duration != null ? raw.duration : (distance / 1000) * 60;

      if (mode === 'bus') duration = busDuration(distance);

      legs.push({ mode, distance, duration, geometry });
    }

    return legs;
  }

  /* ---------- 请求 ---------- */

  function request(url, timeout) {
    return new Promise((resolve, reject) => {
      const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = window.setTimeout(() => {
        if (ctrl) ctrl.abort();
        reject(new Error('route timeout'));
      }, timeout || 12000);

      fetch(url, ctrl ? { signal: ctrl.signal } : {})
        .then((res) => {
          if (!res.ok) throw new Error('route http ' + res.status);
          return res.json();
        })
        .then((data) => {
          window.clearTimeout(timer);
          if (!data || data.code !== 'Ok' || !data.routes || !data.routes.length) {
            throw new Error('route failed: ' + (data && data.code));
          }
          resolve(data.routes[0]);
        })
        .catch((err) => {
          window.clearTimeout(timer);
          reject(err);
        });
    });
  }

  /** 一条连续、同种走法的链路，一次请求，带缓存 */
  async function fetchChain(points, profile, modes) {
    const key = profile + ':' + cacheKey(points);
    const store = readCache();
    const hit = store[key];
    if (hit && Date.now() - hit.ts < TTL && hit.legs && hit.legs.length === points.length - 1) {
      return hit.legs;
    }

    const wgsPoints = points.map((p) => gcj2wgs(p.lng, p.lat));
    const q = wgsPoints.map((w) => w[0].toFixed(6) + ',' + w[1].toFixed(6)).join(';');

    let route = null;
    let lastErr = null;
    for (const base of ENDPOINTS[profile] || []) {
      try {
        route = await request(base + q + '?overview=full&geometries=geojson&steps=false');
        break;
      } catch (err) {
        lastErr = err;
      }
    }
    if (!route) throw lastErr || new Error('route failed');

    const legs = buildLegs(route, points, wgsPoints, modes);

    store[key] = { ts: Date.now(), legs: compact(legs) };
    writeCache(store);

    return legs;
  }

  /* ---------- 一天 ---------- */

  /** 没写 travel 时，短距离自动按步行 */
  function legMode(points, j) {
    const declared = points[j + 1].travel;
    if (declared) return declared;
    return meters(points[j], points[j + 1]) < AUTO_WALK ? 'walk' : 'drive';
  }

  function profileOf(mode) {
    if (mode === 'walk') return 'foot';
    if (mode === 'drive' || mode === 'bus') return 'car';
    return null;
  }

  function sleep(ms) {
    return new Promise((r) => window.setTimeout(r, ms));
  }

  /**
   * 取一天的路线（按出行方式分段）
   * @param {Array<{lng,lat,travel?,duration?}>} points GCJ-02
   * @returns {Promise<Array<{mode,distance,duration,geometry}>>}
   *          geometry 是 [lat,lng] 的 GCJ 坐标，长度恒为 points.length - 1
   */
  async function loadDay(points) {
    const n = points.length;
    if (!ENABLED || n < 2) return [];

    const legs = new Array(n - 1).fill(null);
    const modes = [];
    for (let j = 0; j < n - 1; j++) modes.push(legMode(points, j));

    // 1) 铁路 / 飞机：没有公开的轨道数据，画直线，时间用卡片上的
    for (let j = 0; j < n - 1; j++) {
      const m = modes[j];
      if (m === 'train' || m === 'flight') {
        const straight = meters(points[j], points[j + 1]);
        let dur = points[j + 1].duration;
        if (dur == null) {
          dur = m === 'train'
            ? (straight / 1000) * 0.35 * 60
            : (straight / 1000) * 0.12 * 60 + 120 * 60;
        }
        legs[j] = straightLeg(points[j], points[j + 1], m, dur);
      }
    }

    // 2) 自驾 / 公交 / 步行：按 profile 把连续的点切成链
    let j = 0;
    while (j < n - 1) {
      const profile = profileOf(modes[j]);
      if (!profile) {
        j++;
        continue;
      }
      let k = j;
      while (k < n - 1 && profileOf(modes[k]) === profile) k++;

      const sub = points.slice(j, k + 1);
      const subModes = modes.slice(j, k);
      const subLegs = await fetchChain(sub, profile, subModes);
      subLegs.forEach((lg, idx) => {
        legs[j + idx] = lg;
      });

      j = k;
      if (j < n - 1) await sleep(200);
    }

    // 3) 同一地点的相邻两点不画线
    for (let x = 0; x < legs.length; x++) {
      if (legs[x] && legs[x].distance < STOP_MAX) {
        legs[x] = Object.assign({}, legs[x], { mode: 'stop' });
      }
    }

    return legs;
  }

  function clearCache() {
    try {
      localStorage.removeItem(CACHE_KEY);
    } catch (e) { /* ignore */ }
  }

  return {
    loadDay,
    clearCache,
    label,
    fmtDistance,
    fmtDuration,
    wgs2gcj,
    gcj2wgs
  };
})();

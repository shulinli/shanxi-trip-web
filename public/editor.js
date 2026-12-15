/* =========================================================================
 * 编辑模式：弹层改字段 + 地图选点，不再让用户碰经纬度
 * 依赖 window.TripApp（app.js）与 L（Leaflet）
 * ========================================================================= */
(function () {
  'use strict';

  const $ = (s, r) => (r || document).querySelector(s);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const TYPES = [['sight', '景点'], ['food', '餐饮'], ['hotel', '住宿'], ['transport', '交通'], ['car', '租还车']];
  const MODES = [['drive', '自驾'], ['walk', '步行'], ['bus', '公交'], ['train', '铁路'], ['flight', '飞机']];
  const TILE = 'https://webrd0{s}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x={x}&y={y}&z={z}';

  let editing = false;
  let current = null;   // { dayId, itemId, isNew }
  let pickMap = null, pickMarker = null, picked = null;

  /* ---------------- 工具栏按钮 ---------------- */
  function ensureButton() {
    const btn = $('#tableViewBtn');
    if (!btn) return;
    btn.textContent = editing ? '完成' : '编辑';
    btn.title = editing ? '退出编辑模式' : '编辑行程';
  }

  function setEditing(on) {
    editing = on;
    document.body.classList.toggle('editing', on);
    applyAffordances();
    ensureButton();
  }

  /* 给每张卡片 / 每个天加编辑按钮 */
  function applyAffordances() {
    // 清掉旧的
    document.querySelectorAll('.ed-aff').forEach((n) => n.remove());
    if (!editing) return;

    const days = (window.TripApp && window.TripApp.data && window.TripApp.data.days) || [];
    days.forEach((day) => {
      const sec = document.querySelector('.day-block[data-day="' + day.id + '"]');
      if (!sec) return;

      const add = document.createElement('button');
      add.className = 'ed-add ed-aff';
      add.type = 'button';
      add.textContent = '＋ 添加地点';
      add.addEventListener('click', () => addItem(day.id));
      const itemsBox = sec.querySelector('.items');
      if (itemsBox) itemsBox.appendChild(add);

      day.items.forEach((it, idx) => {
        const card = sec.querySelector('.item[data-id="' + it.id + '"]');
        if (!card) return;
        const bar = document.createElement('div');
        bar.className = 'ed-bar ed-aff';
        bar.innerHTML =
          '<button type="button" data-a="up" title="上移">↑</button>' +
          '<button type="button" data-a="down" title="下移">↓</button>' +
          '<button type="button" data-a="edit">编辑</button>' +
          '<button type="button" data-a="del" title="删除">删</button>';
        bar.addEventListener('click', (e) => {
          const a = e.target.closest('[data-a]');
          if (!a) return;
          e.stopPropagation();
          e.preventDefault();
          const act = a.dataset.a;
          if (act === 'edit') openItem(day.id, it.id);
          else if (act === 'del') removeItem(day.id, it.id);
          else if (act === 'up') moveItem(day.id, idx, -1);
          else if (act === 'down') moveItem(day.id, idx, 1);
        });
        card.appendChild(bar);
      });
    });
  }

  /* ---------------- 工具：数据操作 ---------------- */
  function data() { return window.TripApp.data; }
  function replace() {
    window.TripApp.replaceData(data());
    if (editing) applyAffordances();
  }
  function dayById(id) { return data().days.find((d) => d.id === id); }

  function addItem(dayId) {
    const day = dayById(dayId);
    if (!day) return;
    const last = day.items[day.items.length - 1];
    const item = {
      id: 'n' + Date.now().toString(36) + Math.floor(Math.random() * 999),
      time: last ? (last.endTime || last.time || '') : '',
      type: 'sight',
      travel: 'drive',
      title: '新地点',
      desc: '',
      meta: {},
      place: { name: '', lng: 0, lat: 0, address: '' }
    };
    day.items.push(item);
    replace();
    openItem(dayId, item.id);
  }

  function removeItem(dayId, itemId) {
    if (!confirm('删除这个地点？')) return;
    const day = dayById(dayId);
    if (!day) return;
    day.items = day.items.filter((x) => x.id !== itemId);
    replace();
  }

  function moveItem(dayId, idx, dir) {
    const day = dayById(dayId);
    if (!day) return;
    const j = idx + dir;
    if (j < 0 || j >= day.items.length) return;
    const arr = day.items;
    [arr[idx], arr[j]] = [arr[j], arr[idx]];
    replace();
  }

  /* ---------------- 地点弹层 ---------------- */
  function openItem(dayId, itemId) {
    const day = dayById(dayId);
    if (!day) return;
    const item = day.items.find((x) => x.id === itemId);
    if (!item) return;
    current = { dayId, itemId };
    const meta = item.meta || {};

    const wrap = document.createElement('div');
    wrap.className = 'ef';
    wrap.id = 'efSheet';
    wrap.innerHTML =
      '<div class="ef__panel">' +
        '<div class="ef__head"><h3>编辑地点</h3><button class="ef__x" type="button" data-close>×</button></div>' +
        '<div class="ef__body">' +
          '<div class="ef__row"><label>时间</label><input id="efTime" value="' + esc(item.time || '') + '" placeholder="08:30"></div>' +
          '<div class="ef__row"><label>结束（可选）</label><input id="efEnd" value="' + esc(item.endTime || '') + '" placeholder="10:30"></div>' +
          '<div class="ef__row"><label>类型</label><select id="efType">' +
            TYPES.map(([k, v]) => '<option value="' + k + '"' + (item.type === k ? ' selected' : '') + '>' + v + '</option>').join('') +
          '</select></div>' +
          '<div class="ef__row"><label>标题</label><input id="efTitle" value="' + esc(item.title || '') + '" placeholder="例如：云冈石窟"></div>' +
          '<div class="ef__row"><label>地点</label>' +
            '<div class="ef__place"><input id="efPlace" value="' + esc((item.place && item.place.name) || '') + '" placeholder="地点名称">' +
            '<button class="ef__pick" id="efPick" type="button">地图选点</button></div>' +
          '</div>' +
          '<div class="ef__coord" id="efCoord"></div>' +
          '<div class="ef__row"><label>说明</label><textarea id="efDesc" rows="2" placeholder="一两句话说明">' + esc(item.desc || '') + '</textarea></div>' +
          '<div class="ef__row"><label>提示（可选）</label><input id="efTips" value="' + esc(item.tips || '') + '"></div>' +
          '<div class="ef__grid">' +
            '<div><label>门票</label><input id="efTicket" inputmode="decimal" value="' + (meta.ticket != null ? meta.ticket : '') + '"></div>' +
            '<div><label>停留</label><input id="efStay" value="' + esc(meta.stay || '') + '" placeholder="2h"></div>' +
            '<div><label>人均</label><input id="efPer" inputmode="decimal" value="' + (meta.perPerson != null ? meta.perPerson : '') + '"></div>' +
            '<div><label>状态</label><input id="efStatus" value="' + esc(item.status || '') + '" placeholder="待订/已订"></div>' +
          '</div>' +
        '</div>' +
        '<div class="ef__foot">' +
          '<button type="button" class="ef__btn ef__btn--danger" data-a="del">删除</button>' +
          '<span style="flex:1"></span>' +
          '<button type="button" class="ef__btn" data-a="cancel">取消</button>' +
          '<button type="button" class="ef__btn ef__btn--go" data-a="save">保存</button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(wrap);

    const coordEl = wrap.querySelector('#efCoord');
    const showCoord = () => {
      const p = item.place;
      coordEl.textContent = (p && p.lng && p.lat) ? ('已定位：' + Number(p.lng).toFixed(5) + ', ' + Number(p.lat).toFixed(5)) : '还没选点，点「地图选点」定位';
      coordEl.classList.toggle('on', !!(p && p.lng && p.lat));
    };
    showCoord();

    wrap.addEventListener('click', (e) => {
      if (e.target === wrap || e.target.closest('[data-close]')) { wrap.remove(); return; }
      const a = e.target.closest('[data-a]');
      if (!a) return;
      if (a.dataset.a === 'cancel') { wrap.remove(); return; }
      if (a.dataset.a === 'del') { wrap.remove(); removeItem(dayId, itemId); return; }
      if (a.dataset.a === 'pick') { openPicker(item.place, (place) => { item.place = place; wrap.querySelector('#efPlace').value = place.name; showCoord(); }); return; }
      if (a.dataset.a === 'save') {
        const val = (id) => (wrap.querySelector('#' + id).value || '').trim();
        item.time = val('efTime');
        item.endTime = val('efEnd') || undefined;
        item.type = wrap.querySelector('#efType').value;
        item.title = val('efTitle') || '未命名';
        const pname = val('efPlace');
        if (pname) {
          item.place = item.place || { name: '', lng: 0, lat: 0, address: '' };
          item.place.name = pname;
        }
        item.desc = val('efDesc');
        item.tips = val('efTips') || undefined;
        const m = item.meta = item.meta || {};
        const num = (v) => { const n = parseFloat(v); return isFinite(n) ? n : undefined; };
        const t = num(val('efTicket')); if (t === undefined) delete m.ticket; else m.ticket = t;
        const n = num(val('efPer')); if (n === undefined) delete m.perPerson; else m.perPerson = n;
        const s = val('efStay'); if (s) m.stay = s; else delete m.stay;
        const st = val('efStatus'); if (st) item.status = st; else delete item.status;
        wrap.remove();
        replace();
      }
    });

    wrap.querySelector('#efPick').addEventListener('click', () => {
      openPicker(item.place, (place) => {
        item.place = place;
        wrap.querySelector('#efPlace').value = place.name;
        showCoord();
      });
    });

    setTimeout(() => { const t = wrap.querySelector('#efTitle'); if (t) t.focus(); }, 30);
  }

  /* ---------------- 地图选点弹层 ---------------- */
  function openPicker(initial, done) {
    if (!window.L) { alert('地图还没加载完成，稍等一下'); return; }
    const wrap = document.createElement('div');
    wrap.className = 'pk';
    wrap.innerHTML =
      '<div class="pk__panel">' +
        '<div class="pk__bar">' +
          '<input id="pkSearch" type="search" placeholder="搜索地点，例如：云冈石窟">' +
          '<button id="pkGo" type="button">搜索</button>' +
        '</div>' +
        '<div id="pkMap" class="pk__map"></div>' +
        '<div class="pk__foot">' +
          '<span id="pkCoord">在地图上点一下定位</span>' +
          '<button type="button" class="ef__btn" data-a="cancel">取消</button>' +
          '<button type="button" class="ef__btn ef__btn--go" data-a="ok">使用这个位置</button>' +
        '</div>' +
        '<ul id="pkList" class="pk__list" hidden></ul>' +
      '</div>';
    document.body.appendChild(wrap);

    const start = (initial && initial.lat) ? [initial.lat, initial.lng] : [39.9, 112.8];
    pickMap = L.map(wrap.querySelector('#pkMap'), { zoomControl: true }).setView(start, initial && initial.lat ? 13 : 6);
    L.tileLayer(TILE, { maxZoom: 18 }).addTo(pickMap);
    picked = (initial && initial.lat) ? { name: initial.name || '', lng: initial.lng, lat: initial.lat } : null;

    const setMarker = (lat, lng, name) => {
      picked = { name: name || picked && picked.name || '', lng, lat };
      if (pickMarker) pickMarker.setLatLng([lat, lng]);
      else pickMarker = L.marker([lat, lng]).addTo(pickMap);
      wrap.querySelector('#pkCoord').textContent = '已选：' + lat.toFixed(5) + ', ' + lng.toFixed(5) + (picked.name ? ' · ' + picked.name : '');
      pickMap.setView([lat, lng], Math.max(pickMap.getZoom(), 13));
    };

    pickMap.on('click', async (e) => {
      setMarker(e.latlng.lat, e.latlng.lng, '');
      try {
        const res = await fetch('/api/place/near?lng=' + e.latlng.lng + '&lat=' + e.latlng.lat);
        const out = await res.json().catch(() => ({}));
        if (out.name) {
          picked.name = out.name;
          wrap.querySelector('#pkCoord').textContent = '已选：' + e.latlng.lat.toFixed(5) + ', ' + e.latlng.lng.toFixed(5) + ' · ' + out.name;
        }
      } catch (err) { /* 取不到名字就算了 */ }
    });
    if (picked) setMarker(picked.lat, picked.lng, picked.name);

    const doSearch = async () => {
      const q = wrap.querySelector('#pkSearch').value.trim();
      if (!q) return;
      const list = wrap.querySelector('#pkList');
      list.hidden = false;
      list.innerHTML = '<li>搜索中…</li>';
      try {
        const r = await fetch('/api/place/search?q=' + encodeURIComponent(q));
        const out = await r.json().catch(() => ({}));
        if (r.status === 401) { list.innerHTML = '<li>登录已过期，请刷新页面</li>'; return; }
        const arr = out.results || [];
        if (!arr.length) { list.innerHTML = '<li>没搜到，直接在地图上点选吧</li>'; return; }
        list.innerHTML = arr.map((x, i) =>
          '<li data-i="' + i + '"><b>' + esc(x.name) + '</b><span>' + esc((x.address || '').slice(0, 70)) + '</span></li>'
        ).join('');
        list.querySelectorAll('li[data-i]').forEach((li) => li.addEventListener('click', () => {
          const x = arr[Number(li.dataset.i)];
          setMarker(x.lat, x.lng, x.name);
          list.hidden = true;
        }));
      } catch (e) {
        list.innerHTML = '<li>搜索失败，直接在地图上点选吧</li>';
      }
    };
    wrap.querySelector('#pkGo').addEventListener('click', doSearch);
    wrap.querySelector('#pkSearch').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); doSearch(); } });

    wrap.addEventListener('click', (e) => {
      if (e.target === wrap) { cleanup(); return; }
      const a = e.target.closest('[data-a]');
      if (!a) return;
      if (a.dataset.a === 'cancel') { cleanup(); return; }
      if (a.dataset.a === 'ok') {
        if (!picked) { wrap.querySelector('#pkCoord').textContent = '请先在地图上点一下'; return; }
        const name = (wrap.querySelector('#pkSearch').value || picked.name || '').trim() || picked.name || '未命名地点';
        cleanup();
        done({ name, lng: picked.lng, lat: picked.lat, address: '' });
      }
    });

    function cleanup() {
      if (pickMap) { pickMap.remove(); pickMap = null; pickMarker = null; }
      wrap.remove();
    }
    setTimeout(() => pickMap.invalidateSize(), 60);
  }

  /* ---------------- 入口 ---------------- */
  window.TripTable = {
    open() { setEditing(!editing); }
  };

  // 时间线重绘后重新挂载编辑按钮
  window.__afterRender = function () {
    if (editing) applyAffordances();
    ensureButton();
  };
})();


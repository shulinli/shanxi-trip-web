/* =========================================================================
 * 行程表格：所有数据都从这张表来，改完立刻重绘页面
 * 依赖 window.TripApp（app.js 暴露）
 * ========================================================================= */
(function () {
  'use strict';

  const TYPES = [['sight', '景点'], ['food', '餐饮'], ['hotel', '住宿'], ['transport', '交通'], ['car', '租还车']];
  const MODES = [['drive', '自驾'], ['walk', '步行'], ['bus', '公交'], ['train', '铁路'], ['flight', '飞机']];
  const TYPE_CN = Object.fromEntries(TYPES);
  const TYPE_KEY = Object.fromEntries(TYPES.map(([k, v]) => [v, k]));
  const MODE_CN = Object.fromEntries(MODES);
  const MODE_KEY = Object.fromEntries(MODES.map(([k, v]) => [v, k]));

  const COLS = [
    { k: 'day', label: '天', w: 52 },
    { k: 'time', label: '时间', w: 66 },
    { k: 'endTime', label: '结束', w: 66 },
    { k: 'type', label: '类型', w: 76 },
    { k: 'title', label: '标题', w: 190 },
    { k: 'place', label: '地点', w: 170 },
    { k: 'lng', label: '经度', w: 88 },
    { k: 'lat', label: '纬度', w: 88 },
    { k: 'travel', label: '方式', w: 70 },
    { k: 'distance', label: '距离', w: 80 },
    { k: 'duration', label: '耗时', w: 80 },
    { k: 'ticket', label: '门票', w: 64 },
    { k: 'perPerson', label: '人均', w: 64 },
    { k: 'cost', label: '费用', w: 64 },
    { k: 'desc', label: '说明', w: 240 }
  ];

  let overlay = null;

  /* ---------- 数据 <-> 行 ---------- */

  function rowsFrom(data) {
    const rows = [];
    data.days.forEach((day) => {
      day.items.forEach((it) => {
        const meta = it.meta || {};
        rows.push({
          id: it.id,
          dayId: day.id,
          day: day.short,
          time: it.time || '',
          endTime: it.endTime || '',
          type: TYPE_CN[it.type] || it.type || '景点',
          title: it.title || '',
          place: (it.place && it.place.name) || '',
          lng: it.place ? it.place.lng : '',
          lat: it.place ? it.place.lat : '',
          travel: MODE_CN[it.travel] || (it.place ? '自驾' : ''),
          distance: meta.distance || '',
          duration: meta.duration || '',
          ticket: meta.ticket != null ? meta.ticket : '',
          perPerson: meta.perPerson != null ? meta.perPerson : '',
          cost: meta.cost != null ? meta.cost : '',
          desc: it.desc || ''
        });
      });
    });
    return rows;
  }

  /** 用表格行重建数据：保留原有 item 的未编辑字段 */
  function dataFrom(rows, base) {
    const byId = new Map();
    const byDay = new Map();
    base.days.forEach((d) => {
      byDay.set(d.id, d);
      d.items.forEach((it) => byId.set(it.id, it));
    });

    const days = [];
    const dayIndex = new Map();

    rows.forEach((row, i) => {
      if (!row.title.trim()) return;

      const dayKey = row.dayId || ('d' + (days.length + 1));
      let day = dayIndex.get(dayKey);
      if (!day) {
        const src = byDay.get(dayKey);
        day = src
          ? JSON.parse(JSON.stringify(src, (k, v) => (k === 'items' ? undefined : v)))
          : {
              id: dayKey,
              date: '',
              weekday: '',
              short: row.day || ('D' + (days.length + 1)),
              title: row.day || '',
              subtitle: '',
              city: '',
              stay: ''
            };
        day.short = row.day || day.short;
        day.items = [];
        dayIndex.set(dayKey, day);
        days.push(day);
        byDay.set(dayKey, day);
      }

      const src = byId.get(row.id);
      const item = src ? JSON.parse(JSON.stringify(src)) : { id: row.id || ('x' + i) };
      item.time = row.time.trim();
      item.endTime = row.endTime.trim() || undefined;
      item.type = TYPE_KEY[row.type] || row.type || 'sight';
      item.title = row.title.trim();
      item.desc = row.desc.trim();
      if (row.travel && MODE_KEY[row.travel]) item.travel = MODE_KEY[row.travel];

      item.meta = Object.assign({}, src && src.meta ? src.meta : {});
      setOrDelete(item.meta, 'distance', row.distance.trim());
      setOrDelete(item.meta, 'duration', row.duration.trim());
      setNumOrDelete(item.meta, 'ticket', row.ticket);
      setNumOrDelete(item.meta, 'perPerson', row.perPerson);
      setNumOrDelete(item.meta, 'cost', row.cost);

      const lng = parseFloat(row.lng);
      const lat = parseFloat(row.lat);
      if (isFinite(lng) && isFinite(lat)) {
        item.place = Object.assign({}, src && src.place ? src.place : {}, {
          name: row.place.trim() || (src && src.place && src.place.name) || item.title,
          lng: lng,
          lat: lat
        });
      } else if (src && src.place) {
        item.place = src.place;
      }

      day.items.push(item);
    });

    return { meta: base.meta, days: days, budget: base.budget, checklist: base.checklist, tips: base.tips };
  }

  function setOrDelete(obj, key, val) {
    if (val) obj[key] = val;
    else delete obj[key];
  }
  function setNumOrDelete(obj, key, val) {
    const n = parseFloat(val);
    if (isFinite(n) && String(val).trim() !== '') obj[key] = n;
    else delete obj[key];
  }

  /* ---------- TSV ---------- */

  function toTSV(data) {
    const head = COLS.map((c) => c.label).join('\t');
    const body = rowsFrom(data)
      .map((r) => COLS.map((c) => String(r[c.k] == null ? '' : r[c.k]).replace(/[\t\n]/g, ' ')).join('\t'))
      .join('\n');
    return head + '\n' + body;
  }

  function parseTSV(text) {
    const lines = text.replace(/\r/g, '').split('\n').filter((l) => l.trim());
    if (!lines.length) return [];
    let start = 0;
    if (/天/.test(lines[0]) && /标题/.test(lines[0])) start = 1;

    return lines.slice(start).map((line) => {
      const cells = line.split('\t');
      const row = {};
      COLS.forEach((c, i) => { row[c.k] = (cells[i] || '').trim(); });
      return row;
    });
  }

  /* ---------- 渲染 ---------- */

  function open() {
    if (overlay) { overlay.hidden = false; return; }
    overlay = document.createElement('div');
    overlay.className = 'tbl';
    overlay.id = 'tripTable';
    overlay.innerHTML =
      '<div class="tbl__bar">' +
        '<div class="tbl__title">行程表格<small>改完点「保存」，页面立刻重绘</small></div>' +
        '<div class="tbl__acts">' +
          '<button class="tbl__btn" data-act="paste">粘贴表格</button>' +
          '<button class="tbl__btn" data-act="copy">复制表格</button>' +
          '<button class="tbl__btn" data-act="add">＋ 加一行</button>' +
          '<button class="tbl__btn" data-act="reset">恢复默认</button>' +
          '<button class="tbl__btn tbl__btn--go" data-act="save">保存</button>' +
          '<button class="tbl__btn tbl__btn--x" data-act="close">关闭</button>' +
        '</div>' +
      '</div>' +
      '<div class="tbl__wrap"><table class="tbl__grid"><thead><tr>' +
        '<th class="tbl__ord">#</th>' +
        COLS.map((c) => '<th style="min-width:' + c.w + 'px">' + c.label + '</th>').join('') +
        '<th class="tbl__op">操作</th>' +
      '</tr></thead><tbody id="tblBody"></tbody></table></div>' +
      '<div class="tbl__hint">从腾讯文档 / Excel 复制整块表格，点「粘贴表格」粘贴进来，格式自动对齐。</div>';

    document.body.appendChild(overlay);
    document.body.classList.add('tbl-open');
    drawRows(rowsFrom(window.TripApp.data));
    bind();
  }

  function close() {
    if (!overlay) return;
    overlay.hidden = true;
    document.body.classList.remove('tbl-open');
  }

  function drawRows(rows) {
    const tb = document.getElementById('tblBody');
    tb.innerHTML = rows.map((row, i) => rowHtml(row, i)).join('');
  }

  function rowHtml(row, i) {
    const cells = COLS.map((c) => {
      if (c.k === 'type') {
        return '<td><select data-k="type">' +
          TYPES.map(([k, v]) => '<option value="' + v + '"' + (row.type === v ? ' selected' : '') + '>' + v + '</option>').join('') +
          '</select></td>';
      }
      if (c.k === 'travel') {
        return '<td><select data-k="travel"><option value=""></option>' +
          MODES.map(([k, v]) => '<option value="' + v + '"' + (row.travel === v ? ' selected' : '') + '>' + v + '</option>').join('') +
          '</select></td>';
      }
      return '<td><input data-k="' + c.k + '" value="' + escAttr(row[c.k]) + '"' +
        (c.k === 'day' ? ' style="width:44px"' : '') + '></td>';
    }).join('');

    return '<tr data-id="' + escAttr(row.id || '') + '" data-dayid="' + escAttr(row.dayId || '') + '">' +
      '<td class="tbl__ord">' + (i + 1) + '</td>' + cells +
      '<td class="tbl__op">' +
        '<button data-act="up" title="上移">↑</button>' +
        '<button data-act="down" title="下移">↓</button>' +
        '<button data-act="del" title="删除">×</button>' +
      '</td></tr>';
  }

  function readRows() {
    return Array.from(document.querySelectorAll('#tblBody tr')).map((tr) => {
      const row = { id: tr.dataset.id, dayId: tr.dataset.dayid };
      tr.querySelectorAll('[data-k]').forEach((el) => { row[el.dataset.k] = el.value; });
      return row;
    });
  }

  function bind() {
    overlay.addEventListener('click', (e) => {
      const act = e.target.closest('[data-act]');
      if (!act) return;
      const a = act.dataset.act;
      const tr = act.closest('tr');

      if (a === 'close') close();
      else if (a === 'save') save();
      else if (a === 'add') addRow();
      else if (a === 'reset') {
        if (window.confirm('恢复成内置的初始行程？你改的内容会丢。')) {
          window.TripApp.reset();
          drawRows(rowsFrom(window.TripApp.data));
        }
      } else if (a === 'copy') copyTSV();
      else if (a === 'paste') openPaste();
      else if (a === 'up' && tr) moveRow(tr, -1);
      else if (a === 'down' && tr) moveRow(tr, 1);
      else if (a === 'del' && tr) tr.remove();
    });

    document.addEventListener('keydown', onKey);
  }

  function onKey(e) {
    if (!overlay || overlay.hidden) return;
    if (e.key === 'Escape' && !document.getElementById('tblPaste')) close();
    if (e.key === 's' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      save();
    }
  }

  function moveRow(tr, dir) {
    const rows = Array.from(document.querySelectorAll('#tblBody tr'));
    const i = rows.indexOf(tr);
    const j = i + dir;
    if (j < 0 || j >= rows.length) return;
    if (dir < 0) rows[j].before(tr);
    else rows[j].after(tr);
    renumber();
  }

  function renumber() {
    document.querySelectorAll('#tblBody tr').forEach((tr, i) => {
      tr.querySelector('.tbl__ord').textContent = i + 1;
    });
  }

  function addRow() {
    const rows = readRows();
    const last = rows[rows.length - 1] || {};
    const tb = document.getElementById('tblBody');
    const row = {
      id: 'n' + Date.now().toString(36) + Math.floor(Math.random() * 100),
      dayId: last.dayId || '',
      day: last.day || '',
      time: '',
      endTime: '',
      type: '景点',
      title: '',
      place: '',
      lng: '',
      lat: '',
      travel: '自驾',
      distance: '',
      duration: '',
      ticket: '',
      perPerson: '',
      cost: '',
      desc: ''
    };
    tb.insertAdjacentHTML('beforeend', rowHtml(row, tb.children.length));
    const tr = tb.lastElementChild;
    tr.scrollIntoView({ block: 'center' });
    const input = tr.querySelector('input[data-k="title"]');
    if (input) input.focus();
  }

  function save() {
    const rows = readRows();
    const next = dataFrom(rows, window.TripApp.data);
    if (!next.days.length || !next.days.some((d) => d.items.length)) {
      toast('表格里没有有效行程');
      return;
    }
    window.TripApp.replaceData(next);
    toast('已保存，页面已更新');
    close();
  }

  async function copyTSV() {
    const tsv = toTSV(window.TripApp.data);
    try {
      await navigator.clipboard.writeText(tsv);
      toast('已复制，可以直接粘到腾讯文档');
    } catch (e) {
      showText('复制下面这段，粘到表格里', tsv);
    }
  }

  function openPaste() {
    if (document.getElementById('tblPaste')) return;
    const box = document.createElement('div');
    box.className = 'tbl__paste';
    box.id = 'tblPaste';
    box.innerHTML =
      '<div class="tbl__pasteBox">' +
        '<h3>粘贴表格</h3>' +
        '<p>从腾讯文档 / Excel 复制整块（含表头），粘在下面，点「替换」。</p>' +
        '<textarea placeholder="在这里 Ctrl+V"></textarea>' +
        '<div class="tbl__pasteActs">' +
          '<button class="tbl__btn" data-act="cancel">取消</button>' +
          '<button class="tbl__btn tbl__btn--go" data-act="apply">替换</button>' +
        '</div>' +
      '</div>';
    overlay.appendChild(box);
    const ta = box.querySelector('textarea');
    ta.focus();
    box.addEventListener('click', (e) => {
      const b = e.target.closest('[data-act]');
      if (!b) return;
      if (b.dataset.act === 'cancel') box.remove();
      if (b.dataset.act === 'apply') {
        const rows = parseTSV(ta.value);
        if (!rows.length) { toast('没解析到内容'); return; }
        drawRows(rows.map((r, i) => Object.assign({ id: r.id || ('p' + i) }, r)));
        box.remove();
        toast('已载入 ' + rows.length + ' 行，确认后点保存');
      }
    });
  }

  function showText(title, text) {
    const box = document.createElement('div');
    box.className = 'tbl__paste';
    box.innerHTML =
      '<div class="tbl__pasteBox"><h3>' + title + '</h3>' +
      '<textarea readonly></textarea>' +
      '<div class="tbl__pasteActs"><button class="tbl__btn" data-act="ok">关闭</button></div></div>';
    overlay.appendChild(box);
    const ta = box.querySelector('textarea');
    ta.value = text;
    ta.select();
    box.addEventListener('click', (e) => {
      if (e.target.closest('[data-act="ok"]')) box.remove();
    });
  }

  let toastTimer = null;
  function toast(msg) {
    let el = document.getElementById('tblToast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'tblToast';
      el.className = 'tbl__toast';
      document.body.appendChild(el);
    }
    el.textContent = msg;
    el.classList.add('is-on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('is-on'), 2200);
  }

  const escAttr = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

  window.TripTable = { open: open, close: close, toTSV: toTSV, parseTSV: parseTSV };
})();

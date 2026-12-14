// ---------------------------------------------------------------- 2b. 自由橱窗
/**
 * 每个列表 = 一块可以摆在画布任意位置的「橱窗」。
 * 位置和尺寸只存在本机（localStorage），不跟随云端同步 —— 这是看板的样子，不是数据。
 */
const Windows = {
  KEY: 'bnlog_windows_v1',
  MIN_H: 180,
  MAX_H: 2400,
  SIZE: {
    s: { w: 252, h: 280, label: 'Small' },
    m: { w: 316, h: 333, label: 'Medium' },
    l: { w: 384, h: 470, label: 'Large' }
  },
  GAP: 18,
  PAD: 22,
  /** 手机竖屏（≤720px）或触屏横屏（粗指针且高度 ≤500px）：统一走流式摊平布局 */
  FLOW_MQ: '(max-width: 720px), (pointer: coarse) and (max-height: 500px)',

  /** 手机上橱窗按文档流上下叠，不参与自由摆放（见 View.applyBoardMode） */
  flowMode() {
    try { return window.matchMedia(this.FLOW_MQ).matches; } catch (e) { return false; }
  },

  /** 能不能拖：摊平模式下不拖；触屏（粗指针）也不拖，免得抢走滚动 */
  canDrag() {
    if (this.flowMode()) return false;
    try { return window.matchMedia('(pointer: fine)').matches; } catch (e) { return true; }
  },

  /** 手机端折叠状态：哪个橱窗收起来了。跟摆法一样存在本机并同步 */
  FOLD_KEY: 'bnlog_flow_fold_v1',
  readFold() {
    try {
      const v = JSON.parse(localStorage.getItem(this.FOLD_KEY) || 'null');
      return v && typeof v === 'object' ? v : {};
    } catch (e) { return {}; }
  },
  isFolded(id) { return !!this.readFold()[id]; },
  setFold(id, on) {
    const map = this.readFold();
    if (on) map[id] = 1; else delete map[id];
    try { localStorage.setItem(this.FOLD_KEY, JSON.stringify(map)); } catch (e) { /* 无痕模式：当次有效即可 */ }
    UiSync.push({ fold: map });
  },

  /** 宽屏浏览器折叠状态（独立于手机端折叠，互不干扰） */
  DESK_FOLD_KEY: 'bnlog_desk_fold_v1',
  readDeskFold() {
    try {
      const v = JSON.parse(localStorage.getItem(this.DESK_FOLD_KEY) || 'null');
      return v && typeof v === 'object' ? v : {};
    } catch (e) { return {}; }
  },
  setDeskFold(id, on) {
    const map = this.readDeskFold();
    if (on) map[id] = 1; else delete map[id];
    try { localStorage.setItem(this.DESK_FOLD_KEY, JSON.stringify(map)); } catch (e) {}
    UiSync.push({ deskFold: map });
  },

  read() {
    try {
      const v = JSON.parse(localStorage.getItem(this.KEY) || 'null');
      return v && typeof v === 'object' ? v : {};
    } catch (e) { return {}; }
  },

  write(map) {
    try { localStorage.setItem(this.KEY, JSON.stringify(map)); } catch (e) { /* 无痕模式：当次有效即可 */ }
    UiSync.push({ windows: map });
  },

  sizeOf(entry) { return entry && this.SIZE[entry.size] ? entry.size : 'm'; },

  heightOf(entry) {
    const dim = this.SIZE[this.sizeOf(entry)];
    const raw = entry && Number(entry.h);
    if (Number.isFinite(raw) && raw >= this.MIN_H) {
      return Math.min(this.MAX_H, Math.round(raw));
    }
    return dim.h;
  },

  /** 首次打开：按当前画布宽度铺成几行；之后只给新列表腾位置，不动已有的 */
  ensure(cols) {
    const map = this.read();
    let dirty = false;

    Object.keys(map).forEach(id => {
      if (!cols.some(c => c.id === id)) { delete map[id]; dirty = true; }
    });

    const missing = cols.filter(c => !map[c.id]);
    if (missing.length) {
      if (!Object.keys(map).length) this.flow(cols, map);
      else {
        let bottom = 0;
        cols.forEach(c => {
          const e = map[c.id];
          if (e) bottom = Math.max(bottom, e.y + this.heightOf(e));
        });
        let x = this.PAD;
        const y = bottom + this.GAP;
        missing.forEach(c => {
          const dim = this.SIZE.m;
          map[c.id] = { x, y, size: 'm' };
          x += dim.w + this.GAP;
        });
        this.write(map);
      }
      dirty = true;
    }
    if (dirty) this.write(map);
    return map;
  },

  /** 按列表顺序重新铺成行：整理按钮和首次打开都用它 */
  flow(cols, map) {
    const board = document.getElementById('board');
    const avail = Math.max(720, (board ? board.clientWidth : window.innerWidth) - this.PAD * 2);
    let x = this.PAD, y = this.PAD, rowH = 0;
    cols.forEach(col => {
      const prev = map[col.id];
      const size = this.sizeOf(prev);
      const dim = this.SIZE[size];
      const h = this.heightOf(prev);
      if (x > this.PAD && x + dim.w > this.PAD + avail) { x = this.PAD; y += rowH + this.GAP; rowH = 0; }
      const next = { x, y, size };
      if (prev && Number.isFinite(Number(prev.h)) && Number(prev.h) >= this.MIN_H) next.h = h;
      map[col.id] = next;
      x += dim.w + this.GAP;
      rowH = Math.max(rowH, h);
    });
    this.write(map);
    return map;
  },

  patch(id, patch) {
    const map = this.read();
    map[id] = Object.assign({ x: this.PAD, y: this.PAD, size: 'm' }, map[id], patch);
    if (patch && patch.h === null) delete map[id].h;
    this.write(map);
    return map;
  }
};

// ---------------------------------------------------------------- 统计面板（可拖动）
const Stats = {
  KEY_POS: 'bnlog_stats_pos_v1',
  KEY_MODS: 'bnlog_stats_modules_v1',
  PALETTE: ['#6ea8fe', '#7fd2b6', '#f2c382', '#f09328', '#c56bff', '#72d1e4', '#95a800', '#ff7b72', '#8a7dff', '#e5c07b'],
  MODULES: [
    { id: 'total', label: 'Total cards' },
    { id: 'columns', label: 'By window' },
    { id: 'status', label: 'By status' },
    { id: 'genre', label: 'Genre (pie)' },
    { id: 'lang', label: 'Language (pie)' },
    { id: 'host', label: 'Host' },
    { id: 'secondBn', label: '2nd BN' },
    { id: 'completeness', label: 'Completeness' },
    { id: 'records', label: 'Statistics' }
  ],

  enabled() {
    try {
      const v = JSON.parse(localStorage.getItem(this.KEY_MODS) || 'null');
      if (Array.isArray(v)) {
        const ids = v.filter(id => this.MODULES.some(m => m.id === id));
        if (ids.length) return ids;
      }
    } catch (e) {}
    return ['total'];
  },
  writeMods(list) {
    try { localStorage.setItem(this.KEY_MODS, JSON.stringify(list)); } catch (e) {}
    this.syncPrefs();
  },
  /** 位置和模块一起推：服务端的 stats 是整块替换，分开推会互相清掉 */
  syncPrefs() {
    const st = { mods: this.enabled() };
    const p = this.pos();
    if (p) st.pos = p;
    UiSync.push({ stats: st });
  },
  pos() {
    try {
      const v = JSON.parse(localStorage.getItem(this.KEY_POS) || 'null');
      if (v && Number.isFinite(v.x) && Number.isFinite(v.y)) return v;
    } catch (e) {}
    return null;
  },
  savePos(x, y) {
    try { localStorage.setItem(this.KEY_POS, JSON.stringify({ x: Math.round(x), y: Math.round(y) })); } catch (e) {}
    this.syncPrefs();
  },

  windowHTML() {
    // 手机端：统计窗改成底部抽屉 —— 收起只露一条 46px 的标题条，点开才铺满，
    // 不再是一个 320px 宽、既拖不动又关不掉的浮窗压住列表。
    if (Windows.flowMode()) {
      return `<div class="stats-scrim" id="statsScrim" hidden></div>
        <section class="stats-win stats-sheet" id="statsWin">
          <header class="stats-head" id="statsHead" role="button" tabindex="0"
                  aria-expanded="false" aria-controls="statsBody" aria-label="Overview statistics">
            <span class="stats-name">Overview</span>
            <span class="stats-count">${(Store.cards || []).length}</span>
            <button class="stats-add" id="statsAdd" title="Add / remove modules">+</button>
          </header>
          <div class="stats-body" id="statsBody"></div>
          <div class="stats-menu" id="statsMenu" hidden></div>
        </section>`;
    }
    const p = this.pos();
    const style = p ? `left:${p.x}px;top:${p.y}px;` : 'right:22px;top:22px;';
    return `<section class="stats-win" id="statsWin" style="${style}">
      <header class="stats-head" id="statsHead">
        <span class="win-grip"></span>
        <span class="stats-name">Overview</span>
        <button class="stats-add" id="statsAdd" title="Add / remove modules">+</button>
      </header>
      <div class="stats-body" id="statsBody"></div>
      <div class="stats-menu" id="statsMenu" hidden></div>
    </section>`;
  },

  mount() {
    const el = document.getElementById('statsWin');
    if (!el) return;
    this.render();
    if (el.classList.contains('stats-sheet')) this.bindSheet(el);
    else if (Store.config.isAdmin) this.bindDrag(el);
    this.bindResize();
    const add = document.getElementById('statsAdd');
    if (add) add.addEventListener('click', ev => { ev.stopPropagation(); this.toggleMenu(); });
    this.clampIntoView();
    if (!this._outside) {
      this._outside = ev => {
        const m = document.getElementById('statsMenu');
        if (m && !m.hidden && !m.contains(ev.target) && ev.target.id !== 'statsAdd') m.hidden = true;
      };
      document.addEventListener('pointerdown', this._outside, true);
    }
  },

  /** 手机端底部抽屉：点标题条展开/收起，点遮罩收起；状态记在 _sheetOpen，重绘后还能保持 */
  bindSheet(el) {
    const head = el.querySelector('.stats-head');
    const scrim = document.getElementById('statsScrim');
    this.setSheetOpen(!!this._sheetOpen);
    if (head) {
      head.addEventListener('click', ev => {
        if (ev.target.closest('button')) return;
        this.setSheetOpen(!el.classList.contains('open'));
      });
      head.addEventListener('keydown', ev => {
        if (ev.key === 'Escape') { this.setSheetOpen(false); return; }
        if (ev.key !== 'Enter' && ev.key !== ' ') return;
        ev.preventDefault();
        this.setSheetOpen(!el.classList.contains('open'));
      });
    }
    if (scrim) scrim.addEventListener('click', () => this.setSheetOpen(false));
  },

  /** 抽屉开合（桌面浮窗调用时什么都不做）；关抽屉顺手把模块菜单也收掉 */
  setSheetOpen(on) {
    const el = document.getElementById('statsWin');
    if (!el || !el.classList.contains('stats-sheet')) return;
    const scrim = document.getElementById('statsScrim');
    const head = el.querySelector('.stats-head');
    el.classList.toggle('open', !!on);
    if (head) head.setAttribute('aria-expanded', on ? 'true' : 'false');
    if (scrim) scrim.hidden = !on;
    document.body.classList.toggle('stats-sheet-open', !!on);
    this._sheetOpen = !!on;
    if (!on) this.closeMenu();
  },

  closeMenu() {
    const m = document.getElementById('statsMenu');
    const el = document.getElementById('statsWin');
    if (m) m.hidden = true;
    if (el) el.classList.remove('menu-open');
  },

  bindDrag(el) {
    const head = el.querySelector('.stats-head');
    if (!head) return;
    head.addEventListener('pointerdown', ev => {
      if (ev.button !== 0 || ev.target.closest('button')) return;
      const board = document.getElementById('board');
      const br = board.getBoundingClientRect();
      const r = el.getBoundingClientRect();
      const startX = ev.clientX, startY = ev.clientY;
      const ox = r.left - br.left, oy = r.top - br.top;
      el.style.right = 'auto';
      el.style.left = ox + 'px';
      el.style.top = oy + 'px';
      el.classList.add('dragging');
      let raf = 0, pending = null;
      const apply = () => {
        raf = 0;
        if (!pending) return;
        const dx = pending.x - startX, dy = pending.y - startY;
        let nx = Math.max(4, Math.min(br.width - el.offsetWidth - 4, ox + dx));
        let ny = Math.max(4, Math.min(br.height - el.offsetHeight - 4, oy + dy));
        // 和橱窗一样吸附：边/中线对齐 + 相邻贴边，8px 以内自动吸住
        const snap = View.snapBox(nx, ny, el.offsetWidth, el.offsetHeight, el, Windows.GAP);
        nx = Math.max(4, Math.min(br.width - el.offsetWidth - 4, snap.x));
        ny = Math.max(4, Math.min(br.height - el.offsetHeight - 4, snap.y));
        el.style.left = nx + 'px';
        el.style.top = ny + 'px';
      };
      const move = e2 => { pending = { x: e2.clientX, y: e2.clientY }; if (!raf) raf = requestAnimationFrame(apply); };
      const up = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        el.classList.remove('dragging');
        if (pending) { cancelAnimationFrame(raf); raf = 0; apply(); }
        // 用户亲手把它放到左半边 = 不再吸附右通道；放在右半边则继续跟着列表走
        const bd = document.getElementById('board');
        if (bd) Stats._dock = (parseFloat(el.style.left) || 0) + el.offsetWidth / 2 > bd.clientWidth / 2;
        Stats.savePos(parseFloat(el.style.left) || 0, parseFloat(el.style.top) || 0);
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
      ev.preventDefault();
    });
  },

  // 浏览器缩放时：贴右侧的浮窗跟着列表右边缘走，其余只做边界收敛，避免压住列表或飞出去
  bindResize() {
    if (this._resizeBound) return;
    this._resizeBound = true;
    let timer = 0;
    window.addEventListener('resize', () => {
      clearTimeout(timer);
      timer = setTimeout(() => Stats.reflow(), 120);
    });
  },

  /** 换设备打开时：别的机器存下的坐标可能落在本机画布外，先收回可视范围。
      只挪不存（savePos），避免把对方那台大屏的摆法改坏 */
  clampIntoView() {
    if (Windows.flowMode()) return;
    const el = document.getElementById('statsWin');
    const board = document.getElementById('board');
    if (!el || !board || !el.style.left) return;
    const x = parseFloat(el.style.left), y = parseFloat(el.style.top);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    const w = el.offsetWidth, h = el.offsetHeight;
    // 与 reflow 同一套规则：吸附态就摆回右侧通道，否则只夹到可视范围内
    if (typeof this._dock !== 'boolean') this._dock = x + w / 2 > board.clientWidth / 2;
    const maxX = board.clientWidth - Windows.PAD - w;
    const nx = this._dock ? Math.max(Windows.PAD, maxX) : Math.max(Windows.PAD, Math.min(maxX, x));
    const ny = Math.max(Windows.PAD, Math.min(board.clientHeight - Windows.PAD - h, y));
    if (nx !== x) el.style.left = nx + 'px';
    if (ny !== y) el.style.top = ny + 'px';
  },

  reflow() {
    // 手机端是固定在底部的抽屉，不参与桌面的坐标收敛
    if (Windows.flowMode()) return;
    const el = document.getElementById('statsWin');
    const board = document.getElementById('board');
    if (!el || !board) return;
    const bw = board.clientWidth, bh = board.clientHeight;
    // 首屏布局还没量出来时（画布 0×0）别算：算出来的 (PAD,PAD) 会被当成用户摆位存下来
    if (!bw || !bh || bw < 200 || bh < 200) return;
    const w = el.offsetWidth, h = el.offsetHeight;
    const br = board.getBoundingClientRect();
    let x = parseFloat(el.style.left), y = parseFloat(el.style.top);
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      const r = el.getBoundingClientRect();
      x = r.left - br.left;
      y = r.top - br.top;
      el.style.right = 'auto';
    }
    // 「靠在列表右边」是一种意图，不是坐标：窗口一旦被夹到左半边，光看 x 就再也回不到右边了
    // （缩放回来时列表旁边明明有地方，它却停在中间）。记下这个意图，缩回宽屏时据此重新吸附；
    // 只有用户亲手把它拖到左半边才会取消（见 bindDrag 的 pointerup）。
    if (typeof this._dock !== 'boolean') this._dock = x + w / 2 > bw / 2;
    // 右侧通道是列表的 padding-right（见 Styles.html：360px / 316px），
    // 所以「贴着列表」= 贴画布右边缘再让出 PAD，比逐次量 .list-panel 更稳（量的是上一帧的宽度）
    if (this._dock) x = bw - Windows.PAD - w;
    x = Math.max(Windows.PAD, Math.min(bw - Windows.PAD - w, x));
    y = Math.max(Windows.PAD, Math.min(bh - Windows.PAD - h, y));
    el.style.left = x + 'px';
    el.style.top = y + 'px';
    this.savePos(x, y);
  },

  toggleMenu() {
    const m = document.getElementById('statsMenu');
    if (!m) return;
    const el = document.getElementById('statsWin');
    const sheet = el && el.classList.contains('stats-sheet');
    // 抽屉是固定在底部的，收着的时候菜单会被裁到屏幕外 —— 先摊开再列模块
    if (sheet && m.hidden) this.setSheetOpen(true);
    const on = new Set(this.enabled());
    m.innerHTML = this.MODULES.map(x =>
      `<label class="stats-opt"><input type="checkbox"${on.has(x.id) ? ' checked' : ''} onchange="Stats.toggle('${x.id}')"><span>${x.label}</span></label>`
    ).join('');
    m.hidden = !m.hidden;
    if (el) el.classList.toggle('menu-open', !m.hidden);
  },
  toggle(id) {
    const on = new Set(this.enabled());
    if (on.has(id)) on.delete(id); else on.add(id);
    this.writeMods(this.MODULES.map(m => m.id).filter(k => on.has(k)));
    this.render();
  },

  group(cards, keyFn, limit, foldCase) {
    const m = new Map();
    cards.forEach(c => {
      const raw = String(keyFn(c) || '').trim() || 'Unknown';
      const k = foldCase ? raw.toLowerCase() : raw;
      const cur = m.get(k);
      if (cur) cur.n += 1; else m.set(k, { name: raw, n: 1 });
    });
    const arr = [...m.values()].sort((a, b) => b.n - a.n);
    if (!limit || arr.length <= limit) return arr;
    const head = arr.slice(0, limit);
    const rest = arr.slice(limit).reduce((s, x) => s + x.n, 0);
    if (rest) head.push({ name: 'Other', n: rest, rest: true });
    return head;
  },
  colorOf(items, i) {
    return items[i].rest ? '#999999' : this.PALETTE[i % this.PALETTE.length];
  },
  bars(items, max, filterType) {
    const real = items.filter(x => !x.rest);
    const top = max || Math.max(1, ...real.map(x => x.n));
    const curVal = filterType ? String((Store.runtime.filters || {})[filterType] || '').toLowerCase() : '';
    return items.map(it => {
      const fval = it.fval !== undefined ? it.fval : it.name;
      const canClick = !!filterType && !it.rest && fval !== '';
      const active = canClick && curVal && String(fval).toLowerCase() === curVal;
      const clickAttr = canClick
        ? ` role="button" tabindex="0" title="Filter by ${App.esc(it.name)}" onclick="Actions.toggleStatFilter(${App.js(filterType)}, ${App.js(fval)})"`
        : '';
      return `
      <div class="bar-row${it.rest ? ' is-rest' : ''}${canClick ? ' stat-clickable' : ''}${active ? ' stat-active' : ''}"${clickAttr}>
        <span class="bar-name" title="${App.esc(it.name)}">${App.esc(it.name)}</span>
        <span class="bar-track">${it.rest ? '' : `<span class="bar-fill" style="width:${Math.round(it.n / top * 100)}%"></span>`}</span>
        <b class="bar-num">${it.n}</b>
      </div>`;
    }).join('');
  },
  pie(items) {
    const total = items.reduce((s, x) => s + x.n, 0) || 1;
    let acc = 0;
    const stops = items.map((it, i) => {
      const a = acc / total * 100;
      acc += it.n;
      return `${this.colorOf(items, i)} ${a.toFixed(2)}% ${(acc / total * 100).toFixed(2)}%`;
    }).join(',');
    return `<div class="pie-wrap">
      <div class="pie" style="background:conic-gradient(${stops})"><span class="pie-hole"><b>${total}</b><i>cards</i></span></div>
      <div class="pie-legend">${items.map((it, i) => `<div class="stat-line"><i style="background:${this.colorOf(items, i)}"></i><span title="${App.esc(it.name)}">${App.esc(it.name)}</span><b>${it.n}</b></div>`).join('')}</div>
    </div>`;
  },

  records() {
    const cards = Store.cards || [];
    const best = (fn, gt) => {
      let b = null, bv = null;
      cards.forEach(c => {
        const v = fn(c);
        if (v === null || v === undefined || v === '' || Number.isNaN(v)) return;
        if (bv === null || gt(v, bv)) { b = c; bv = v; }
      });
      return b ? { card: b, value: bv } : null;
    };
    const rows = [];
    const diffs = best(c => Array.isArray(c.diffs) ? c.diffs.length : 0, (a, b) => a > b);
    if (diffs) rows.push({ label: 'Most difficulties', card: diffs.card, val: String(diffs.value), unit: 'diffs' });
    const star = best(c => Math.max(0, ...(Array.isArray(c.diffs) ? c.diffs.map(d => Number(d.star) || 0) : [0])), (a, b) => a > b);
    if (star && star.value > 0) rows.push({ label: 'Highest SR', card: star.card, val: Number(star.value).toFixed(2), unit: '★' });
    const len = best(c => Math.max(0, ...(Array.isArray(c.diffs) ? c.diffs.map(d => Number(d.length) || 0) : [0])), (a, b) => a > b);
    if (len && len.value > 0) {
      const mm = Math.floor(len.value / 60), ss = String(Math.round(len.value % 60)).padStart(2, '0');
      rows.push({ label: 'Longest map', card: len.card, val: `${mm}:${ss}`, unit: '' });
    }
    const early = best(c => c.submitted || '', (a, b) => a < b);
    if (early) {
      rows.push({ label: 'Earliest upload', card: early.card, val: String(early.value).slice(0, 10), unit: '' });
    } else {
      const firstReq = best(c => c.createdAt || '', (a, b) => a < b);
      if (firstReq) rows.push({ label: 'Earliest upload', card: firstReq.card, val: '—', unit: '', hint: 'Needs osu! beatmap submitted date' });
    }
    const late = best(c => c.createdAt || '', (a, b) => a > b);
    if (late) rows.push({ label: 'Latest request', card: late.card, val: String(late.value).slice(0, 10), unit: '' });
    const played = best(c => (typeof c.playCount === 'number' && c.playCount > 0) ? c.playCount : null, (a, b) => a > b);
    if (played) rows.push({ label: 'Most played', card: played.card, val: Utils.formatNum(played.value), unit: 'plays' });
    const favd = best(c => (typeof c.favouriteCount === 'number' && c.favouriteCount > 0) ? c.favouriteCount : null, (a, b) => a > b);
    if (favd) rows.push({ label: 'Most favourited', card: favd.card, val: Utils.formatNum(favd.value), unit: 'favs' });
    return rows;
  },

  render() {
    const body = document.getElementById('statsBody');
    if (!body) return;
    const on = new Set(this.enabled());
    const cards = Store.cards || [];
    const total = cards.length;
    const out = [];

    if (on.has('total')) {
      out.push(`<section class="stat-card stat-hero">
        <div class="stat-num">${total}</div>
        <div class="stat-cap">All cards</div>
      </section>`);
    }
    if (on.has('columns')) {
      const colName = new Map((Store.columns || []).map(c => [c.id, c.name]));
      const byId = new Map();
      cards.forEach(c => {
        const cid = (c.category === 'Inbox' || colName.has(c.category)) ? c.category : 'Inbox';
        byId.set(cid, (byId.get(cid) || 0) + 1);
      });
      const items = Array.from(byId.entries())
        .map(([cid, n]) => ({ name: cid === 'Inbox' ? 'Inbox' : (colName.get(cid) || cid), fval: cid, n }))
        .sort((a, b) => b.n - a.n);
      out.push(`<section class="stat-card"><h3 class="stat-title">By window</h3><div class="stat-bars">${this.bars(items, 0, 'col')}</div></section>`);
    }
    if (on.has('status')) {
      const curSt = String((Store.runtime.filters || {}).status || '').toLowerCase();
      const items = this.group(cards, c => c.bnStatus || 'Pending', 0).map(it => Object.assign(it, { color: Utils.getTagColor(it.name) }));
      out.push(`<section class="stat-card"><h3 class="stat-title">By status</h3><div class="stat-list">${items.map(it => {
        const active = curSt && it.name.toLowerCase() === curSt;
        return `<div class="stat-line stat-clickable${active ? ' stat-active' : ''}" role="button" tabindex="0" title="Filter by ${App.esc(it.name)}" onclick="Actions.toggleStatFilter('status', ${App.js(it.name)})"><i style="background:${it.color}"></i><span>${App.esc(it.name)}</span><b>${it.n}</b></div>`;
      }).join('')}</div></section>`);
    }
    if (on.has('genre')) {
      const items = this.group(cards, c => c.genre, 5);
      out.push(`<section class="stat-card"><h3 class="stat-title">Genre</h3>${this.pie(items)}</section>`);
    }
    if (on.has('lang')) {
      const items = this.group(cards, c => c.lang, 5);
      out.push(`<section class="stat-card"><h3 class="stat-title">Language</h3>${this.pie(items)}</section>`);
    }
    if (on.has('host')) {
      const items = this.group(cards, c => c.host, 8, true);
      out.push(`<section class="stat-card"><h3 class="stat-title">Host</h3><div class="stat-bars">${this.bars(items, 0, 'host')}</div></section>`);
    }
    if (on.has('secondBn')) {
      const assigned = cards.filter(c => {
        const v = String(c.secondBn || '').trim();
        return v && v !== 'Open' && v !== 'None';
      });
      const items = this.group(assigned, c => String(c.secondBn).trim(), 8, true);
      out.push(`<section class="stat-card"><h3 class="stat-title">2nd BN</h3>${items.length
        ? `<div class="stat-bars">${this.bars(items, 0, 'secondBn')}</div>`
        : `<div class="stat-empty">No 2nd BN assigned yet</div>`}</section>`);
    }
    if (on.has('completeness')) {
      const withCover = cards.filter(c => c.coverUrl).length;
      const withSecond = cards.filter(c => {
        const v = String(c.secondBn || '').trim();
        return v && v !== 'Open' && v !== 'None';
      }).length;
      const diffN = cards.reduce((n, c) => n + (Array.isArray(c.diffs) ? c.diffs.length : 0), 0);
      out.push(`<section class="stat-card"><h3 class="stat-title">Completeness</h3><div class="stat-list">
        <div class="stat-line"><span>With cover</span><b>${withCover} / ${total}</b></div>
        <div class="stat-line"><span>2nd BN set</span><b>${withSecond} / ${total}</b></div>
        <div class="stat-line"><span>With difficulties</span><b>${diffN}</b></div>
      </div></section>`);
    }
    if (on.has('records')) {
      const rows = this.records();
      out.push(`<section class="stat-card"><h3 class="stat-title">Statistics</h3>
        <div class="rec-list">${rows.map(r => `<div class="rec-row" role="button" tabindex="0" title="${App.esc(r.card.title)}" onclick="Actions.openDetailModal(${App.js(r.card.id)})">
          ${r.card.coverUrl
            ? App.coverImgHtml(r.card.coverUrl, 'list', 'rec-cover')
            : `<span class="rec-cover rec-cover-empty">${App.esc((r.card.title || '?').slice(0, 1))}</span>`}
          <span class="rec-main"><em>${App.esc(r.label)}</em><b>${App.esc(r.card.title)}</b></span>
          <span class="rec-val${/^\d{4}-\d{2}-\d{2}$/.test(r.val) ? ' rec-val-date' : ''}">${App.esc(r.val)}${r.unit ? `<i>${App.esc(r.unit)}</i>` : ''}</span>
        </div>`).join('')}</div>
      </section>`);
    }
    body.innerHTML = out.join('');
  }
};
window.Stats = Stats;

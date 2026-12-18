// ---------------------------------------------------------------- 4. Actions
const Actions = {
  /** 待提交的删除任务（id → {timer}）：撤销窗口 6 秒 */
  _pendingDeletes: {},

  toggleSidebar(state) {
    const sidebar = document.getElementById('sidebar');
    if (!sidebar) return;
    const isCollapsed = state !== undefined ? !!state : !sidebar.classList.contains('collapsed');
    this.applySidebar(isCollapsed, true);
  },

  /** @param {boolean} persist 移动端自动折叠时不要写 localStorage（否则回到桌面会一直是收起） */
  applySidebar(collapsed, persist) {
    const sidebar = document.getElementById('sidebar');
    const btn = document.getElementById('sidebarToggle');
    if (!sidebar) return;
    sidebar.classList.toggle('collapsed', collapsed);
    if (btn) btn.innerHTML = Ico(collapsed ? 'chevRight' : 'chevLeft', 14);
    Store.config.sidebarCollapsed = collapsed;
    // 窄屏抽屉：打开时压一层遮罩，点遮罩收起（桌面端这层永不显示）
    const scrim = document.getElementById('sidebarScrim');
    if (scrim) scrim.classList.toggle('show', !collapsed);
    const nav = document.getElementById('navToggle');
    if (nav) nav.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
    if (persist !== false) {
      localStorage.setItem('sidebar_collapsed', collapsed);
      UiSync.push({ sidebar: collapsed });
    }
    setTimeout(() => View.fitWindowsToViewport(), 240);
  },

  /** 窄屏汉堡：只切抽屉，不写 localStorage */
  toggleNav() {
    const sidebar = document.getElementById('sidebar');
    if (!sidebar) return;
    this.applySidebar(!sidebar.classList.contains('collapsed'), false);
  },

  switchView(view, skipRender) {
    if (view === 'requests' && !Store.config.isAdmin) view = 'grid';
    Store.config.view = view;
    if (view !== 'requests') {
      localStorage.setItem('board_view', view);
      UiSync.push({ view });
    }
    const g = document.getElementById('btnViewGrid');
    const l = document.getElementById('btnViewList');
    const r = document.getElementById('btnViewRequests');
    if (g) g.classList.toggle('active', view === 'grid');
    if (l) l.classList.toggle('active', view === 'list');
    if (r) r.classList.toggle('active', view === 'requests');
    View.applyBoardMode();
    if (view === 'requests') {
      if (!skipRender) View.renderRequestsBoard();
      if (!Store.runtime.pendingLoaded) this.loadPendingRequests();
      return;
    }
    if (!skipRender) View.renderAll();
  },

  /** 切换橱窗尺寸：只影响摆法，不碰数据 */
  setWindowSize(id, size) {
    if (!Store.config.isAdmin) return;
    const el = document.getElementById('column-container-' + id);
    const dim = Windows.SIZE[size];
    if (!el || !dim) return;
    el.dataset.size = size;
    el.classList.remove('size-s', 'size-m', 'size-l');
    el.classList.add('size-' + size);
    el.style.width = dim.w + 'px';
    el.style.height = dim.h + 'px';
    el.querySelectorAll('.win-size').forEach(b => b.classList.toggle('on', b.dataset.size === size));
    Windows.patch(id, {
      x: parseFloat(el.style.left) || Windows.PAD,
      y: parseFloat(el.style.top) || Windows.PAD,
      size,
      h: null
    });
    View.fitWindowsToViewport();
    View.bringToFront(el);
    this.hidePeek();
  },

  /**
   * 只"对齐"不改摆放：把已经很接近的左边/上边归到同一条线上（24px 内算同一条），
   * 收敛它们的边距；相差较远的窗口原封不动，既不重排也不往左上角堆。
   */
  tidyWindows() {
    if (!Store.config.isAdmin) return;
    const map = Windows.read();
    const items = (Store.columns || []).map(c => {
      const raw = map[c.id] || {};
      return {
        id: c.id,
        size: Windows.sizeOf(raw),
        x: Number.isFinite(raw.x) ? raw.x : Windows.PAD,
        y: Number.isFinite(raw.y) ? raw.y : Windows.PAD
      };
    });
    if (!items.length) return;

    // 把一组坐标里「挨得近」的归成簇，用簇内平均值作为对齐线
    const clusters = (values) => {
      const sorted = [...new Set(values)].sort((a, b) => a - b);
      const groups = [];
      sorted.forEach(v => {
        const g = groups[groups.length - 1];
        if (g && v - g.anchor <= 24) g.vals.push(v);
        else groups.push({ anchor: v, vals: [v] });
      });
      const map = new Map();
      groups.forEach(g => {
        const mean = Math.round(g.vals.reduce((n, v) => n + v, 0) / g.vals.length);
        g.vals.forEach(v => map.set(v, mean));
      });
      return map;
    };

    const nearPad = (v) => (Math.abs(v - Windows.PAD) <= 24 ? Windows.PAD : v);
    const xs = clusters(items.map(it => it.x));
    const ys = clusters(items.map(it => it.y));

    const moved = [];
    items.forEach(it => {
      const x = nearPad(xs.get(it.x) ?? it.x);
      const y = nearPad(ys.get(it.y) ?? it.y);
      if (x === it.x && y === it.y) return;
      map[it.id] = Object.assign({ x: Windows.PAD, y: Windows.PAD, size: it.size }, map[it.id], { x, y, size: it.size });
      const el = document.getElementById('column-container-' + it.id);
      if (!el) return;
      // 只挪位置，不重建 DOM：不然 160 张卡全部重绘，动画会一卡一卡
      el.classList.add('win-anim');
      el.style.left = x + 'px';
      el.style.top = y + 'px';
      moved.push(el);
    });
    if (moved.length) {
      Windows.write(map);
      setTimeout(() => moved.forEach(el => el.classList.remove('win-anim')), 240);
    }
    Utils.showToast(moved.length ? 'Window margins aligned' : 'Margins already aligned');
  },

  // ---- 卡片菜单 ----
  scheduleCloseMenu(id) {
    if (Store.runtime.menuTimer) clearTimeout(Store.runtime.menuTimer);
    Store.runtime.menuTimer = setTimeout(() => {
      const menu = document.getElementById('menu-' + id);
      if (menu) menu.classList.remove('show');
      const btn = menu ? menu.closest('.card').querySelector('.card-act.more') : null;
      if (btn) btn.classList.remove('active');
    }, 200);
  },

  cancelCloseMenu() {
    if (Store.runtime.menuTimer) {
      clearTimeout(Store.runtime.menuTimer);
      Store.runtime.menuTimer = null;
    }
  },

  toggleCardMenu(id) {
    const menu = document.getElementById('menu-' + id);
    if (!menu) return;
    const btn = menu.closest('.card').querySelector('.card-act.more');
    const isShown = menu.classList.contains('show');
    this.closeAllMenus();
    if (!isShown) {
      menu.classList.add('show');
      if (btn) btn.classList.add('active');
    }
  },

  closeAllMenus() {
    document.querySelectorAll('.card-ctx-menu.show').forEach(el => el.classList.remove('show'));
    document.querySelectorAll('.card-act.active').forEach(el => el.classList.remove('active'));
    document.querySelectorAll('.win-tool-btn.on').forEach(el => el.classList.remove('on'));
    document.querySelectorAll('.column.win.win-menu-open').forEach(el => el.classList.remove('win-menu-open'));
    const statusMenu = document.getElementById('statusMenu');
    const overlay = document.getElementById('overlay');
    if (statusMenu) statusMenu.style.display = 'none';
    if (overlay) overlay.style.display = 'none';
  },

  /** index.html 的遮罩层 onclick 调的是这个名字（旧版没有，点遮罩会报错） */
  closeMenus() { this.closeAllMenus(); },

  openStatusMenu(e, id) {
    if (e) e.stopPropagation();
    Store.runtime.activeCardId = id;

    const menu = document.getElementById('statusMenu');
    if (!menu) return;

    const tags = (Store.tags && Store.tags.length) ? Store.tags : [{ name: 'Pending', color: '#555555' }];
    let html = '<div class="menu-label">Set Status</div>';
    tags.forEach(t => {
      html += `<div class="menu-item" onclick="Actions.changeStatus(${App.js(t.name)})">
        <div class="menu-dot" style="background:${App.esc(/^#[0-9a-f]{3,8}$/i.test(t.color) ? t.color : '#555')}"></div>${App.esc(t.name)}
      </div>`;
    });
    html += '<div class="menu-footer" onclick="Actions.openTagEditor()">' + Ico('sliders', 12) + ' Manage</div>';

    menu.innerHTML = html;
    menu.style.display = 'block';
    menu.style.visibility = 'hidden';

    const rect = (e.currentTarget || e.target).getBoundingClientRect();
    const menuH = menu.offsetHeight || 150;
    const menuW = menu.offsetWidth || 168;
    let top = rect.bottom + 5;
    if (top + menuH > window.innerHeight - 8) top = Math.max(8, rect.top - menuH - 5);

    menu.style.top = top + 'px';
    menu.style.left = Math.max(8, Math.min(rect.left, window.innerWidth - menuW - 8)) + 'px';
    menu.style.visibility = 'visible';

    const overlay = document.getElementById('overlay');
    if (overlay) overlay.style.display = 'block';
  },

  async changeStatus(statusName) {
    const card = Store.cards.find(c => String(c.id) === String(Store.runtime.activeCardId));
    if (!card) return;

    const prev = card.bnStatus;
    card.bnStatus = statusName;
    View.renderAll();
    this.syncDetailFields(card);
    this.closeAllMenus();

    try {
      await App.call('apiUpdateField', card.id, 'status', statusName);
    } catch (e) {
      card.bnStatus = prev;             // 回滚
      View.renderAll();
      this.syncDetailFields(card);
      Utils.fail(e);
    }
  },

  /** 若详情弹窗正打开且显示同一张卡，原地同步 Status / 2nd BN 显示与绑定 */
  syncDetailFields(card) {
    const modal = document.getElementById('detailModal');
    if (!modal || modal.style.display !== 'flex') return;
    if (!card || String(Store.runtime.detailId) !== String(card.id)) return;
    const statusEl = document.getElementById('detailStatus');
    if (statusEl) {
      const st = card.bnStatus || 'Pending';
      statusEl.innerText = st;
      statusEl.style.color = Utils.getTagColor(st);
    }
    const bnEl = document.getElementById('detail2ndBn');
    if (bnEl) {
      const name = (card.secondBn && card.secondBn !== 'Open' && card.secondBn !== 'None')
        ? String(card.secondBn) : 'None';
      bnEl.innerText = name;
      if (Store.config.isAdmin) {
        bnEl.onclick = (ev) => { ev.stopPropagation(); Actions.editSecondBn(card.id, name); };
      }
    }
  },

  /**
   * 2nd BN：不再用浏览器 prompt（挡视野、无候选、不能输入校验）。
   * 改成一个小浮层：带现有 2nd BN 候选、可以一键清空。
   * @param {number|string} id 卡片 id
   * @param {string} currentName 当前值
   * @param {Element} [anchor] 触发元素，用它的位置定位浮层
   */
  async editSecondBn(id, currentName, anchor) {
    if (!Store.config.isAdmin) return;
    if (this._editingSecondBn) return;
    const card = Store.cards.find(c => String(c.id) === String(id));
    if (!card) return;

    this._editingSecondBn = true;
    try {
      const liveName = (card.secondBn && card.secondBn !== 'Open' && card.secondBn !== 'None')
        ? String(card.secondBn) : 'None';
      const curRaw = currentName != null ? String(currentName) : liveName;
      const current = (curRaw === 'None' || curRaw === 'Open') ? '' : curRaw;
      const candidates = [...new Set(
        Store.cards.map(c => (c.secondBn || '').trim())
          .filter(n => n && n !== 'None' && n !== 'Open' && n !== current)
      )].sort((a, b) => a.localeCompare(b)).slice(0, 12);

      const value = await Utils.promptDialog({
        title: '2nd BN',
        label: 'Who nominates this map as 2nd BN?',
        value: current,
        placeholder: 'osu! username',
        suggestions: candidates,
        confirmText: 'Save',
        clearText: current ? 'Clear' : ''
      });
      if (value === null) return;

      const finalName = value.trim() === '' ? 'None' : value.trim();
      const prev = card.secondBn;
      card.secondBn = finalName;
      View.renderCards();
      this.syncDetailFields(card);

      try {
        await App.call('apiUpdateField', id, 'secondBn', finalName);
      } catch (e) {
        card.secondBn = prev;
        View.renderCards();
        this.syncDetailFields(card);
        Utils.fail(e);
      }
    } finally {
      this._editingSecondBn = false;
    }
  },

  // ---- 多选与批量操作 ----
  setSelectMode(on) {
    Store.runtime.selectMode = !!on;
    document.body.classList.toggle('select-mode', Store.runtime.selectMode);

    if (!Store.runtime.selectMode) Store.runtime.selected.clear();

    document.querySelectorAll('.card').forEach(el => {
      if (!Store.runtime.selectMode) el.classList.remove('selected');
    });

    View.updateBulkBar();
  },

  toggleSelect(id, e) {
    if (e && e.stopPropagation) e.stopPropagation();

    const key = String(id);
    const sel = Store.runtime.selected;
    const entering = !Store.runtime.selectMode;

    if (sel.has(key)) sel.delete(key); else sel.add(key);

    if (entering) {
      Store.runtime.selectMode = true;
      document.body.classList.add('select-mode');
    }

    const el = document.getElementById('card-' + key);
    if (el) el.classList.toggle('selected', sel.has(key));
    const lrow = document.getElementById('lrow-' + key);
    if (lrow) lrow.classList.toggle('selected', sel.has(key));

    View.updateBulkBar();
  },

  /** 列表行点击：多选模式或按住 Ctrl/Cmd/Shift 时勾选，否则打开详情弹窗 */
  onListRowClick(e, id) {
    if (Store.config.isAdmin && (Store.runtime.selectMode || e.ctrlKey || e.metaKey || e.shiftKey)) {
      this.toggleSelect(id, e);
      return;
    }
    this.openDetailModal(id);
  },

  selectColumn(colId) {
    this.setSelectMode(true);
    Store.cards.forEach(c => {
      if (String(c.category) === String(colId)) Store.runtime.selected.add(String(c.id));
    });
    View.renderCards();
  },

  selectAllCards() {
    this.setSelectMode(true);
    const list = Store.config.view === 'list'
      ? View.getFilteredListCards()
      : Store.cards.filter(c => !Store.runtime.query || View.matchesQuery(c, Store.runtime.query));
    list.forEach(c => Store.runtime.selected.add(String(c.id)));
    View.renderCards();
  },

  // ---- B5 / B6：列表筛选与排序 + Overview 统计联动 ----
  hasActiveFilters() {
    const f = Store.runtime.filters || {};
    return !!(f.col || f.status || f.bn || f.host || f.secondBn || (Store.runtime.listSort && Store.runtime.listSort !== 'window'));
  },

  setListFilter(key, val) {
    if (!Store.runtime.filters) Store.runtime.filters = { col: '', status: '', bn: '', host: '', secondBn: '' };
    Store.runtime.filters[key] = String(val || '');
    if (Store.config.view === 'list') View.renderListBoard(true);
  },

  toggleStatFilter(key, val) {
    if (!Store.runtime.filters) Store.runtime.filters = { col: '', status: '', bn: '', host: '', secondBn: '' };
    const cur = String(Store.runtime.filters[key] || '');
    const next = cur.toLowerCase() === String(val || '').toLowerCase() ? '' : String(val || '');
    Store.runtime.filters[key] = next;
    if (Store.config.view !== 'list') Actions.switchView('list', false);
    else View.renderListBoard(true);
  },

  setListSort(mode) {
    Store.runtime.listSort = mode || 'window';
    if (Store.config.view === 'list') View.renderListBoard(true);
  },

  resetListFilters() {
    Store.runtime.filters = { col: '', status: '', bn: '', host: '', secondBn: '' };
    Store.runtime.listSort = 'window';
    if (Store.config.view === 'list') View.renderListBoard(true);
    else View.renderCards();
  },

  clearSelection() {
    Store.runtime.selected.clear();
    this.setSelectMode(false);
    View.renderCards();
  },

  /**
   * 批量操作的统一流程：本地乐观更新 → 调接口 → 失败整体回滚。
   * @param {Function} mutate  (ids) => void，改本地 Store.cards
   * @param {Function} call    (ids) => Promise
   */
  async bulkApply(mutate, call) {
    const ids = Array.from(Store.runtime.selected);
    if (!ids.length || Store.runtime.bulkBusy) return;

    Store.runtime.bulkBusy = true;
    const backup = Store.cards.map(c => Object.assign({}, c));

    mutate(ids);
    View.renderCards();

    try {
      const r = await call(ids);
      const n = (r && (r.updated || r.moved || r.deleted)) || ids.length;
      Utils.showToast(`Updated ${n} map(s)`);
    } catch (e) {
      Store.cards = backup;
      View.renderCards();
      Utils.fail(e);
    } finally {
      Store.runtime.bulkBusy = false;
      View.updateBulkBar();
    }
  },

  async bulkSetStatus(name) {
    if (!name) return;
    await this.bulkApply(
      (ids) => Store.cards.forEach(c => {
        if (ids.indexOf(String(c.id)) !== -1) c.bnStatus = name;
      }),
      (ids) => App.call('apiBulkUpdate', ids, 'status', name)
    );
  },

  async bulkMoveTo(colId) {
    if (!colId) return;
    await this.bulkApply(
      (ids) => Store.cards.forEach(c => {
        if (ids.indexOf(String(c.id)) !== -1) c.category = colId;
      }),
      (ids) => App.call('apiBulkMove', ids, colId)
    );
  },

  async bulkDeleteSelected() {
    const ids = Array.from(Store.runtime.selected);
    if (!ids.length) return;
    if (!(await Utils.confirmDialog({
      title: 'Delete maps',
      message: `Delete ${ids.length} selected map(s)? This cannot be undone.`,
      confirmText: 'Delete',
      danger: true
    }))) return;

    const backup = Store.cards.slice();
    Store.cards = Store.cards.filter(c => ids.indexOf(String(c.id)) === -1);
    Store.runtime.selected.clear();
    View.renderCards();

    try {
      const r = await App.call('apiBulkDelete', ids);
      Utils.showToast(`Deleted ${(r && r.deleted) || 0} map(s)`);
      Actions.setSelectMode(false);
    } catch (e) {
      Store.cards = backup;
      View.renderCards();
      Utils.fail(e);
    }
  },

  /** 切换整体界面风格：endfield（默认）/ classic（原版），管理员跨端同步、访客本机生效 */
  setUiStyle(style, silent) {
    const next = style === 'classic' ? 'classic' : 'endfield';
    try { localStorage.setItem('ui_style', next); } catch (e) {}
    Theme.applyStyle(next);
    UiSync.push({ style: next });
    if (!silent) {
      Utils.showToast(next === 'classic' ? 'Switched to Classic style' : 'Switched to Endfield style');
    }
  },

  toggleUiStyle() {
    this.setUiStyle(Theme.style() === 'classic' ? 'endfield' : 'classic');
  },

  /** 主题偏好：dark（默认）/ light / auto（跟随系统），存 localStorage */
  setTheme(theme) {
    const pref = (theme === 'light' || theme === 'dark' || theme === 'auto') ? theme : 'dark';
    document.documentElement.dataset.theme = Theme.resolve(pref);
    try { localStorage.setItem('theme', pref); } catch (e) {}
    UiSync.push({ theme: pref });
    View.syncThemeSwitch();
  },

  /** 强调色：按当前风格的色板校验并写入 html[data-accent] */
  setAccent(id) {
    const st = Theme.style();
    const list = Theme.accents(st);
    const ok = list.some(a => a.id === id) ? id : (st === 'classic' ? 'blue' : 'yellow');
    document.documentElement.dataset.accent = ok;
    try { localStorage.setItem('accent', ok); } catch (e) {}
    UiSync.push({ accent: ok });
    View.syncAccentSwatches();
  },

  // ---- 缩略图悬停：难度列表从卡片下方弹出 ----
  /** 网格视图专用；列表视图仍走点击展开（.show-details） */
  peekDiffs(cardEl, id) {
    if (Store.config.view === 'list') return;
    // 滚动冷却期内不弹，避免滚轮扫过时浮层在相邻卡片之间乱跳
    if (Date.now() < Store.runtime.peekCoolUntil) return;
    // 侧栏 Inbox 的卡片不放浮层（浮层会盖到看板上去）
    if (cardEl.closest('#col-Inbox')) return;
    const card = Store.cards.find(c => String(c.id) === String(id));
    if (!card || !card.diffs || !card.diffs.length) return;

    const el = document.getElementById('diffPeek');
    if (!el) return;
    clearTimeout(Store.runtime.peekTimer);

    el.innerHTML =
      `<div class="diff-peek-head"><span>Difficulties</span>` +
      `<span class="diff-peek-num">${card.diffs.length}</span></div>` +
      View.getDiffListHtml(card);

    const r = cardEl.getBoundingClientRect();
    const GAP = 0, PAD = 10;                     // 0 间距：浮层直接贴住缩略图
    const vw = window.innerWidth, vh = window.innerHeight;

    // 浮层跟着宿主橱窗的档位变形：L 全量、M 只留颜色+数字、S 收缩成一排颜色块
    const win = cardEl.closest('.column.win');
    const size = !win ? 'l' : win.classList.contains('size-s') ? 's' : win.classList.contains('size-m') ? 'm' : 'l';
    el.dataset.cardSize = size;

    el.style.maxHeight = '';
    el.style.width = size === 's' ? 'auto'
      : size === 'm' ? Math.round(Math.max(190, r.width)) + 'px'
      : Math.round(r.width) + 'px';
    el.classList.add('visible');

    const h = el.offsetHeight;
    const availBelow = vh - PAD - (r.bottom + GAP);
    const availAbove = r.top - GAP - PAD;
    let top;

    if (h <= availBelow) {
      top = r.bottom + GAP;                      // 默认只向下弹，贴着缩略图下沿
    } else if (h <= availAbove) {
      top = r.top - GAP - h;                     // 只有下方超出浏览器范围、上方装得下才向上弹
    } else {
      top = r.bottom + GAP;                      // 两边都不够：留在下方，限高滚动
      el.style.maxHeight = Math.max(160, availBelow) + 'px';
    }
    el.style.top = Math.round(top) + 'px';
    const w = el.offsetWidth;
    const wantLeft = (size === 's' || size === 'm') ? r.left + r.width / 2 - w / 2 : r.left;
    el.style.left = Math.round(Math.max(PAD, Math.min(wantLeft, vw - w - PAD))) + 'px';
  },

  /** 顶栏搜索框：实时过滤（90ms 防抖；列表视图只刷新行列表，不动统计窗） */
  setQuery(raw) {
    const q = String(raw || '').trim().toLowerCase();
    if (q === Store.runtime.query) return;
    Store.runtime.query = q;
    document.body.classList.toggle('searching', !!q);
    clearTimeout(Store.runtime.queryTimer);
    Store.runtime.queryTimer = setTimeout(() => {
      if (Store.config.view === 'list') View.renderListBoard(true);
      else View.renderCards();
    }, 90);
  },

  /** 鼠标进入缩略图：先在原地停稳 180ms 再弹，快速划过/滚轮扫过都不出 */
  schedulePeek(cardEl, id) {
    clearTimeout(Store.runtime.peekShowTimer);
    Store.runtime.peekShowTimer = setTimeout(() => {
      Actions.peekDiffs(cardEl, id);
    }, 180);
  },

  /** 任何滚动/滚轮：立刻收起 + 250ms 冷却，冷却结束后重新检测光标下的卡 */
  suspendPeek(x, y) {
    if (typeof x === 'number' && typeof y === 'number') {
      Store.runtime.ptrX = x;
      Store.runtime.ptrY = y;
    }
    clearTimeout(Store.runtime.peekShowTimer);
    clearTimeout(Store.runtime.peekTimer);
    Store.runtime.peekCoolUntil = Date.now() + 250;
    Actions.hidePeek();
    clearTimeout(Store.runtime.peekResumeTimer);
    Store.runtime.peekResumeTimer = setTimeout(() => Actions.resumePeek(), 270);
  },

  /** 冷却结束：如果光标还停在某张缩略图上，补弹一次（用户可能已经停手） */
  resumePeek() {
    const x = Store.runtime.ptrX, y = Store.runtime.ptrY;
    if (!x && !y) return;
    const hit = document.elementFromPoint(x, y);
    if (!hit || !hit.closest) return;
    const cover = hit.closest('.card-bg-layer');
    if (!cover) return;
    const cardEl = cover.closest('.card');
    if (cardEl && cardEl.dataset.id) Actions.peekDiffs(cardEl, cardEl.dataset.id);
  },

  scheduleHidePeek() {
    clearTimeout(Store.runtime.peekShowTimer);
    clearTimeout(Store.runtime.peekTimer);
    Store.runtime.peekTimer = setTimeout(() => Actions.hidePeek(), 90);
  },

  hidePeek() {
    const el = document.getElementById('diffPeek');
    if (el) el.classList.remove('visible');
  },

  /** 设置面板里点内置背景 */
  pickBg(el, url) {
    const input = document.getElementById('bgUrlInput');
    if (input) input.value = url || '';
    document.querySelectorAll('#bgGrid .bg-tile').forEach(b => {
      b.classList.toggle('active', b === el);
    });
    View.previewBgSettings();
  },

  // ---- 设置 ----
  openBgModal() {
    const el = document.getElementById('bgModal');
    if (!el) return;
    this.setSettingsTab('appearance');
    el.style.display = 'flex';
    View.syncRangeValues();
    View.syncBgDependentControls();
    this.syncSettingsFormsSummary();
    // 打开时把焦点放进弹窗，键盘用户不会被留在背后的看板上
    setTimeout(() => {
      const first = el.querySelector('.settings-tab, input[type="range"], button');
      if (first) first.focus();
    }, 30);
  },

  /** 设置分页：Appearance / Data */
  setSettingsTab(name) {
    const tab = name || 'appearance';
    document.querySelectorAll('#bgModal .settings-tab').forEach(btn => {
      const on = btn.dataset.tab === tab;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    document.querySelectorAll('#bgModal .settings-panel').forEach(panel => {
      panel.classList.toggle('active', panel.id === 'panel-' + tab);
    });
    if (tab === 'data') {
      const tg = document.getElementById('trashGroup');
      if (tg && tg.open) Actions.loadTrash();
    }
  },
  closeModal(id) {
    const el = document.getElementById(id);
    if (el) el.style.display = 'none';
    // 背景/图标是「改了就立刻生效」的形式，取消时回滚到已保存的值
    if (id === 'bgModal' && Store.runtime.savedBg) {
      View.applyBgStyles(Store.runtime.savedBg);
      View.applyIcon(Store.runtime.savedIcon || '');
    }
  },

  async saveBg() {
    const c = {
      url: document.getElementById('bgUrlInput').value,
      blur: document.getElementById('bgBlurInput').value,
      dim: document.getElementById('bgDimInput').value,
      position: document.getElementById('bgPosInput').value,
      size: document.getElementById('bgSizeInput').value,
      icon: Store.runtime.icon || ''
    };
    View.applyBgStyles(c);
    Store.runtime.savedBg = c;
    Store.runtime.savedIcon = c.icon;
    Utils.showToast('Saving…');
    try {
      const saved = await App.call('apiSaveGlobalBg', c);
      // 服务端回的是带 _t 的整份外观：记下版本，免得自己的轮询又套一遍
      if (saved && saved._t) UiSync._bgSeen = Number(saved._t) || UiSync._bgSeen;
      Utils.showToast('Appearance saved');
    } catch (e) {
      Utils.fail(e);
    }
  },

  /** 选图 → 居中裁成正方形 → 缩到 96×96 → 存成 data URL（避免体积和跨域问题） */
  pickIcon(input) {
    const file = input && input.files && input.files[0];
    if (!file) return;
    if (!/^image\//.test(file.type)) {
      Utils.showToast('Please choose an image file');
      if (input) input.value = '';
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const raw = String(reader.result || '');
      const img = new Image();
      img.onload = () => {
        try {
          const N = 96;
          const cv = document.createElement('canvas');
          cv.width = N;
          cv.height = N;
          const cx = cv.getContext('2d');
          const side = Math.min(img.width, img.height) || N;
          cx.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, N, N);
          View.applyIcon(cv.toDataURL('image/png'));
        } catch (e) {
          View.applyIcon(raw);
        }
        if (input) input.value = '';
      };
      img.onerror = () => {
        View.applyIcon(raw);
        if (input) input.value = '';
      };
      img.src = raw;
    };
    reader.onerror = () => Utils.showToast('Could not read that file');
    reader.readAsDataURL(file);
  },

  resetIcon() {
    View.applyIcon('');
    const f = document.getElementById('iconFile');
    if (f) f.value = '';
  },

  openTagEditor() {
    this.closeAllMenus();
    const con = document.getElementById('tagListContainer');
    con.innerHTML = '';
    (Store.tags || []).forEach(t => con.appendChild(this.createTagRow(t.name, t.color)));
    document.getElementById('tagEditorModal').style.display = 'flex';
  },

  createTagRow(n, c) {
    const d = document.createElement('div');
    d.className = 'tag-row';
    d.dataset.origName = n || '';
    const color = /^#[0-9a-f]{3,8}$/i.test(c || '') ? c : '#888888';
    d.style.setProperty('--tag', color);
    d.innerHTML = `<label class="tag-color" title="Change color">
        <input type="color" value="${App.esc(color)}" class="edit-color" aria-label="Tag color">
        <span class="tag-color-dot"></span>
      </label>
      <input type="text" value="${App.esc(n)}" class="edit-name" placeholder="Tag name" aria-label="Tag name">
      <button type="button" class="tag-remove" title="Remove tag" aria-label="Remove tag">
        <svg class="ico" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/></svg>
      </button>`;
    const picker = d.querySelector('.edit-color');
    picker.addEventListener('input', () => d.style.setProperty('--tag', picker.value));
    d.querySelector('.tag-remove').addEventListener('click', () => d.remove());
    return d;
  },

  addNewTagRow() {
    document.getElementById('tagListContainer')
      .appendChild(this.createTagRow('New', '#888888'));
  },

  async saveTagConfig() {
    const rows = document.querySelectorAll('.tag-row');
    const nt = [];
    const payload = [];
    const renames = new Map();
    const newNames = new Set();
    rows.forEach(r => {
      const name = r.querySelector('.edit-name').value.trim();
      const color = r.querySelector('.edit-color').value;
      const oldName = (r.dataset.origName || '').trim();
      if (!name || newNames.has(name)) return;
      newNames.add(name);
      nt.push({ name, color });
      payload.push(oldName && oldName !== name ? { name, color, oldName } : { name, color });
      if (oldName && oldName !== name) renames.set(oldName, name);
    });
    if (nt.length === 0) { Utils.showToast('Keep at least one tag', true); return; }

    const prevTags = Store.tags;
    const prevStatuses = Store.cards.map(c => c.bnStatus);
    Store.tags = nt;
    // 本地同步级联改名，避免旧状态卡片瞬间掉色
    renames.forEach((to, from) => {
      if (newNames.has(from)) return;
      Store.cards.forEach(c => { if (c.bnStatus === from) c.bnStatus = to; });
    });
    View.renderCards();
    document.getElementById('tagEditorModal').style.display = 'none';

    try {
      await App.call('apiSaveTags', payload);
      Utils.showToast('Tags saved');
    } catch (e) {
      Store.tags = prevTags;
      Store.cards.forEach((c, i) => { c.bnStatus = prevStatuses[i]; });
      View.renderCards();
      Utils.fail(e);
    }
  },

  // ---- CRUD ----
  async addCard() {
    const input = document.getElementById('urlInput');
    const url = input.value.trim();
    if (!url) {
      // 空输入是一种「状态看不见」：按钮不该看起来可用，点了也要说清原因
      Utils.showToast('Paste an osu! beatmap link first', true);
      input.focus();
      return;
    }

    const btn = document.getElementById('addBtn');
    const loader = document.getElementById('loader');
    btn.disabled = true;
    loader.style.display = 'inline-block';

    try {
      const res = await App.call('apiAddCardEx', url);
      if (res && res.card) {
        if (res.duplicate) {
          Utils.showToast('That map is already on the board', true);
        } else {
          Store.cards.unshift(res.card);
          View.renderCards();
          input.value = '';
          Actions.setQuery('');
          Utils.showToast('Map added!');
        }
      }
    } catch (e) {
      Utils.fail(e);
    } finally {
      btn.disabled = false;
      loader.style.display = 'none';
    }
  },

  /**
   * 删除单张卡：先乐观移除，6 秒后才真正写库 —— 这 6 秒里可以撤销。
   * 以前是 confirm() 挡住一切；现在是「直接做 + 可撤销」，路径短一步。
   */
  async deleteCard(id) {
    const idx = Store.cards.findIndex(c => String(c.id) === String(id));
    const card = idx >= 0 ? Store.cards[idx] : null;
    const key = String(id);
    Store.cards = Store.cards.filter(c => String(c.id) !== key);
    View.renderCards();

    const task = { timer: null, cancelled: false };
    Actions._pendingDeletes[key] = task;
    task.timer = setTimeout(async () => {
      delete Actions._pendingDeletes[key];
      try {
        await App.call('apiDeleteCard', id);
      } catch (e) {
        // 写库失败：把卡片放回去，别让界面说谎
        if (card) Store.cards.splice(Math.min(idx, Store.cards.length), 0, card);
        View.renderCards();
        Utils.fail(e);
      }
    }, 6000);

    Utils.showToast('Map deleted', {
      actionLabel: 'Undo',
      duration: 6000,
      onAction: () => {
        task.cancelled = true;
        clearTimeout(task.timer);
        delete Actions._pendingDeletes[key];
        if (card) Store.cards.splice(Math.min(idx, Store.cards.length), 0, card);
        View.renderCards();
      }
    });
  },

  async refreshCard(id, btnElement) {
    if (btnElement && btnElement.classList.contains('spinning')) return;
    if (btnElement) btnElement.classList.add('spinning');

    try {
      const newData = await App.call('apiRefreshCard', id);
      const idx = Store.cards.findIndex(c => String(c.id) === String(id));
      if (idx !== -1 && newData) {
        Store.cards[idx] = Object.assign({}, Store.cards[idx], newData);
        View.renderCards();
        Utils.showToast('Updated!');
      }
    } catch (e) {
      Utils.fail(e);
    } finally {
      if (btnElement) btnElement.classList.remove('spinning');
    }
  },

  // ---- 回收站（软删除） ----
  async loadTrash() {
    if (!Store.config.isAdmin) return;
    const box = document.getElementById('trashList');
    if (box) box.innerHTML = '<div class="trash-empty">Loading…</div>';
    try {
      const items = await App.call('apiListTrash');
      View.renderTrashList(items);
    } catch (e) {
      if (box) box.innerHTML = '<div class="trash-empty">Failed to load trash.</div>';
      Utils.fail(e);
    }
  },

  async restoreTrashCard(id) {
    try {
      await App.call('apiRestoreCards', [id]);
      await Promise.all([View.reloadCards(), this.loadTrash()]);
      Utils.showToast('Map restored');
    } catch (e) {
      Utils.fail(e);
    }
  },

  async purgeTrashCard(id) {
    if (!(await Utils.confirmDialog({ title: 'Delete permanently', message: 'Permanently delete this map? This cannot be undone.', confirmText: 'Delete', danger: true }))) return;
    try {
      await App.call('apiPurgeTrash', [id]);
      await this.loadTrash();
      Utils.showToast('Permanently deleted');
    } catch (e) {
      Utils.fail(e);
    }
  },

  async purgeAllTrash() {
    if (!(await Utils.confirmDialog({ title: 'Empty trash', message: 'Permanently delete all maps in Trash? This cannot be undone.', confirmText: 'Empty Trash', danger: true }))) return;
    try {
      const res = await App.call('apiPurgeTrash');
      await this.loadTrash();
      Utils.showToast(`Removed ${(res && res.purged) || 0} map(s) permanently`);
    } catch (e) {
      Utils.fail(e);
    }
  },

  // ---- 详情弹窗 ----
  toggleDetails(e, id) {
    // 手机/触屏流式网格下没有悬停菜单，轻点卡片直接打开详情弹窗
    if (Store.config.view !== 'list') {
      if (Windows.flowMode()) this.openDetailModal(id);
      return;
    }
    this.fillCardDetails(id);
    const card = document.getElementById('card-' + id);
    if (!card) return;

    const isOpen = card.classList.contains('show-details');
    document.querySelectorAll('.card.show-details').forEach(c => {
      c.classList.remove('show-details');
      c.style.zIndex = '';
    });
    if (!isOpen) {
      card.classList.add('show-details');
      card.style.zIndex = '500';
      setTimeout(() => card.scrollIntoView({ behavior: 'smooth', block: 'nearest' }), 150);
    }
  },

  fillCardDetails(id) {
    const overlay = document.getElementById('details-overlay-' + id);
    if (!overlay || overlay.hasChildNodes()) return;
    const card = Store.cards.find(c => String(c.id) === String(id));
    if (card) overlay.innerHTML = View.getDiffListHtml(card);
  },

  /** 当前可见卡片的有序 ID 列表（用于详情弹窗 ←/→ 翻卡） */
  visibleCardIds() {
    if (Store.config.view === 'requests') {
      return (Store.runtime.pendingRequests || []).map(c => String(c.id));
    }
    if (Store.config.view === 'list') {
      return View.getFilteredListCards().map(c => String(c.id));
    }
    const q = (Store.runtime.query || '').trim().toLowerCase();
    const order = new Map([['Inbox', 0]]);
    (Store.columns || []).forEach((c, i) => order.set(c.id, i + 1));
    return (Store.cards || [])
      .filter(c => !q || View.matchesQuery(c, q))
      .slice()
      .sort((a, b) => (order.get(a.category) ?? 99) - (order.get(b.category) ?? 99))
      .map(c => String(c.id));
  },

  openDetailModal(idOrData) {
    this.closeAllMenus();
    // 切换卡片前若有未保存的 Memo，顺手保存
    if (Store.runtime.memoDirty && Store.runtime.detailId) this.flushMemo();

    let cardData = idOrData;
    if (typeof idOrData === 'string' || typeof idOrData === 'number') {
      cardData = Store.cards.find(c => String(c.id) === String(idOrData))
        || (Store.runtime.pendingRequests || []).find(c => String(c.id) === String(idOrData));
    }
    if (!cardData) return;

    Store.runtime.detailId = cardData.id;
    Store.runtime.diffsData = cardData.diffs || [];
    Store.runtime.memoDirty = false;
    clearTimeout(Store.runtime.memoTimer);

    const modal = document.getElementById('detailModal');
    document.getElementById('detailCover').style.backgroundImage = App.cssUrl(cardData.coverUrl);
    document.getElementById('detailTitle').innerText = cardData.title;
    document.getElementById('detailHost').innerText = cardData.host || 'Unknown';

    // 上/下翻卡状态与序号
    const vis = this.visibleCardIds();
    const pos = vis.indexOf(String(cardData.id));
    const prevBtn = document.getElementById('detailPrevBtn');
    const nextBtn = document.getElementById('detailNextBtn');
    const posEl = document.getElementById('detailPos');
    if (prevBtn) prevBtn.disabled = pos <= 0;
    if (nextBtn) nextBtn.disabled = pos < 0 || pos >= vis.length - 1;
    if (posEl) posEl.innerText = pos >= 0 ? `${pos + 1} / ${vis.length}` : '';

    // 快捷按钮：osu!direct 链接
    const directBtn = document.getElementById('detailDirectBtn');
    if (directBtn) directBtn.href = 'osu://s/' + encodeURIComponent(cardData.id);

    // 所属橱窗（管理员可直接切换，访客只读显示）
    const colSel = document.getElementById('detailColSelect');
    const colGuest = document.getElementById('detailColName');
    const curCol = cardData.category || 'Inbox';
    if (colSel) {
      colSel.innerHTML = '<option value="Inbox">Inbox</option>' +
        (Store.columns || []).map(c => `<option value="${App.esc(c.id)}">${App.esc(c.name)}</option>`).join('');
      colSel.value = (curCol === 'Inbox' || Store.columns.some(c => c.id === curCol)) ? curCol : 'Inbox';
    }
    if (colGuest) {
      const hit = (Store.columns || []).find(c => c.id === curCol);
      colGuest.innerText = curCol === 'Inbox' ? 'Inbox' : (hit ? hit.name : 'Inbox');
    }

    const statusEl = document.getElementById('detailStatus');
    statusEl.innerText = cardData.bnStatus || 'Pending';
    statusEl.style.color = Utils.getTagColor(cardData.bnStatus);
    statusEl.classList.toggle('detail-editable', !!Store.config.isAdmin);
    // 详情的 STATUS 和卡片上的胶囊走同一个菜单：同一件事只有一种改法
    if (Store.config.isAdmin) {
      statusEl.setAttribute('role', 'button');
      statusEl.setAttribute('tabindex', '0');
      statusEl.setAttribute('aria-haspopup', 'menu');
      statusEl.title = 'Click to change status';
      statusEl.style.cursor = 'pointer';
      statusEl.onclick = (ev) => { ev.stopPropagation(); Actions.openStatusMenu(ev, cardData.id); };
      statusEl.onkeydown = (ev) => {
        if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); Actions.openStatusMenu(ev, cardData.id); }
      };
    } else {
      statusEl.removeAttribute('role');
      statusEl.removeAttribute('tabindex');
      statusEl.removeAttribute('aria-haspopup');
      statusEl.title = '';
      statusEl.style.cursor = '';
      statusEl.onclick = null;
      statusEl.onkeydown = null;
    }

    // 与卡片上的 2nd 胶囊同源：Open / 空 / None 一律显示 None
    const detailBnName = (cardData.secondBn && cardData.secondBn !== 'Open' && cardData.secondBn !== 'None')
      ? String(cardData.secondBn)
      : 'None';
    const detail2ndEl = document.getElementById('detail2ndBn');
    detail2ndEl.innerText = detailBnName;
    detail2ndEl.classList.toggle('detail-editable', !!Store.config.isAdmin);
    detail2ndEl.title = Store.config.isAdmin ? 'Click to edit 2nd BN' : '';
    detail2ndEl.style.cursor = Store.config.isAdmin ? 'pointer' : '';
    detail2ndEl.onclick = Store.config.isAdmin
      ? (ev) => { ev.stopPropagation(); Actions.editSecondBn(cardData.id, detailBnName); }
      : null;
    document.getElementById('detailLinkBtn').href =
      App.safeUrl(cardData.url) || ('https://osu.ppy.sh/beatmapsets/' + encodeURIComponent(cardData.id));
    document.getElementById('metaGenre').innerText = cardData.genre || '---';
    document.getElementById('metaLang').innerText = cardData.lang || '---';

    const playsTag = document.getElementById('metaPlaysTag');
    const favsTag = document.getElementById('metaFavsTag');
    if (playsTag) {
      const hasP = typeof cardData.playCount === 'number' && cardData.playCount > 0;
      playsTag.hidden = !hasP;
      if (hasP) document.getElementById('metaPlays').innerText = Utils.formatNum(cardData.playCount);
    }
    if (favsTag) {
      const hasF = typeof cardData.favouriteCount === 'number' && cardData.favouriteCount > 0;
      favsTag.hidden = !hasF;
      if (hasF) document.getElementById('metaFavs').innerText = Utils.formatNum(cardData.favouriteCount);
    }

    const memoInput = document.getElementById('detailMemoInput');
    const saveBtn = document.querySelector('.btn-save-memo');
    memoInput.value = cardData.memo || '';
    document.getElementById('memoSaveStatus').innerText = '';

    memoInput.readOnly = !Store.config.isAdmin;
    saveBtn.style.display = Store.config.isAdmin ? 'block' : 'none';
    if (saveBtn) saveBtn.classList.remove('dirty');

    const list = document.getElementById('detailDiffList');
    list.innerHTML = '';
    if (Store.runtime.diffsData.length > 0) {
      let maxStarDiff = null, maxStarEl = null;
      Store.runtime.diffsData.forEach(d => {
        const div = document.createElement('div');
        div.className = 'detail-diff-row';
        const color = Utils.getStarColor(d.star);
        div.innerHTML = `<div class="d-dot" style="background:${color}"></div>
          <div class="d-star" style="color:${color}">${Number(d.star || 0).toFixed(2)}</div>
          <div class="d-ver">${App.esc(d.version)}</div>`;
        div.onclick = () => Actions.updateStatsDisplay(d, div);
        list.appendChild(div);
        if (!maxStarDiff || Number(d.star) > Number(maxStarDiff.star)) { maxStarDiff = d; maxStarEl = div; }
      });
      if (maxStarDiff) setTimeout(() => Actions.updateStatsDisplay(maxStarDiff, maxStarEl), 0);
    } else {
      list.innerHTML = '<div style="color:#666; padding:10px;">No difficulties.</div>';
    }

    modal.style.display = 'flex';
    // 手机端底部还有统计抽屉：弹窗打开时把它藏下去，别在遮罩下露出一条
    document.body.classList.add('detail-open');
    Store.runtime.detailReturnFocus = document.activeElement;
    setTimeout(() => {
      const first = modal.querySelector('.detail-modal-close, .modal-close, button');
      if (first) first.focus();
    }, 30);
  },

  updateStatsDisplay(diff, domElement) {
    if (!diff) return;
    if (domElement) {
      document.querySelectorAll('.detail-diff-row').forEach(el => el.classList.remove('active'));
      domElement.classList.add('active');
    }

    document.getElementById('metaBpm').innerText = diff.bpm ? (diff.bpm + ' BPM') : '---';
    document.getElementById('metaTime').innerText = diff.length ? Utils.formatTime(diff.length) : '--:--';

    const updateBar = (k, v) => {
      const bar = document.getElementById('bar' + k);
      const txt = document.getElementById('val' + k);
      const val = Number(v) || 0;
      if (bar) bar.style.width = `${Math.min(100, (val / 10) * 100)}%`;
      if (txt) txt.innerText = val;
    };
    ['CS', 'AR', 'OD', 'HP'].forEach(k => updateBar(k, diff[k.toLowerCase()]));

    const verEl = document.getElementById('selectedDiffVer');
    verEl.textContent = '';
    const verDot = document.createElement('i');
    verDot.className = 'diff-pill-dot';
    verDot.style.background = Utils.getStarColor(diff.star);
    verEl.appendChild(verDot);
    verEl.appendChild(document.createTextNode(`[${Number(diff.star || 0).toFixed(2)}] ${diff.version}`));
  },

  stepDetail(delta) {
    const vis = this.visibleCardIds();
    const idx = vis.indexOf(String(Store.runtime.detailId));
    if (idx < 0) return;
    const nextIdx = idx + delta;
    if (nextIdx < 0 || nextIdx >= vis.length) return;
    this.openDetailModal(vis[nextIdx]);
  },

  async moveDetailCard(targetColId) {
    if (!Store.config.isAdmin || !Store.runtime.detailId || !targetColId) return;
    const id = String(Store.runtime.detailId);
    const card = Store.cards.find(c => String(c.id) === id);
    if (!card || card.category === targetColId) return;
    const prev = card.category;
    card.category = targetColId;
    View.renderCards();
    try {
      const res = await App.call('apiReorderCard', id, targetColId, null);
      if (res && res.order) {
        const byId = new Map(Store.cards.map(c => [String(c.id), c]));
        const ordered = res.order.map(cid => byId.get(cid)).filter(Boolean);
        if (ordered.length === Store.cards.length) Store.cards = ordered;
        View.renderCards();
      }
      Utils.showToast('Moved card');
    } catch (e) {
      card.category = prev;
      const sel = document.getElementById('detailColSelect');
      if (sel) sel.value = prev;
      View.renderCards();
      Utils.fail(e);
    }
  },

  async syncDetailCard() {
    if (!Store.config.isAdmin || !Store.runtime.detailId) return;
    const id = String(Store.runtime.detailId);
    const btn = document.getElementById('detailSyncBtn');
    if (btn && btn.classList.contains('spinning')) return;
    if (btn) btn.classList.add('spinning');
    try {
      const newData = await App.call('apiRefreshCard', id);
      const idx = Store.cards.findIndex(c => String(c.id) === id);
      if (idx !== -1 && newData) {
        Store.cards[idx] = Object.assign({}, Store.cards[idx], newData);
        View.renderCards();
        this.openDetailModal(id);
        Utils.showToast('Metadata refreshed');
      }
    } catch (e) {
      Utils.fail(e);
    } finally {
      if (btn) btn.classList.remove('spinning');
    }
  },

  async copyDetailLink() {
    const btn = document.getElementById('detailLinkBtn');
    const url = (btn && btn.href) || ('https://osu.ppy.sh/beatmapsets/' + encodeURIComponent(Store.runtime.detailId || ''));
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(url);
      } else {
        const ta = document.createElement('textarea');
        ta.value = url;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
      }
      Utils.showToast('Beatmap link copied');
    } catch (e) {
      Utils.showToast('Copy failed', true);
    }
  },

  onMemoInput() {
    if (!Store.config.isAdmin || !Store.runtime.detailId) return;
    Store.runtime.memoDirty = true;
    const status = document.getElementById('memoSaveStatus');
    if (status) status.innerText = 'Unsaved…';
    const btn = document.querySelector('.btn-save-memo');
    if (btn) btn.classList.add('dirty');
    clearTimeout(Store.runtime.memoTimer);
    Store.runtime.memoTimer = setTimeout(() => Actions.saveMemo(true), 1200);
  },

  flushMemo() {
    clearTimeout(Store.runtime.memoTimer);
    Store.runtime.memoTimer = 0;
    if (Store.runtime.memoDirty && Store.runtime.detailId && Store.config.isAdmin) {
      this.saveMemo(true);
    }
  },

  async saveMemo(silent) {
    if (!Store.config.isAdmin || !Store.runtime.detailId) return;
    clearTimeout(Store.runtime.memoTimer);
    Store.runtime.memoTimer = 0;
    const id = String(Store.runtime.detailId);
    const input = document.getElementById('detailMemoInput');
    if (!input) return;
    const text = input.value;
    const btn = document.querySelector('.btn-save-memo');
    const status = document.getElementById('memoSaveStatus');

    const card = Store.cards.find(c => String(c.id) === id);
    const prev = card ? (card.memo || '') : '';
    if (silent && text === prev) {
      Store.runtime.memoDirty = false;
      if (status) status.innerText = '';
      return;
    }
    if (card) card.memo = text;
    Store.runtime.memoDirty = false;
    if (btn) btn.classList.remove('dirty');

    if (btn && !silent) { btn.disabled = true; btn.innerText = 'Saving...'; }
    if (status) status.innerText = 'Saving…';

    try {
      await App.call('apiUpdateField', id, 'memo', text);
      if (status) {
        status.innerText = 'Saved';
        setTimeout(() => { if (status.innerText === 'Saved') status.innerText = ''; }, 2000);
      }
      // 原地同步卡片/列表行的笔记角标，避免整页重绘
      const hasNote = !!text.trim();
      const cardCover = document.querySelector(`#card-${CSS.escape(id)} .card-bg-layer`);
      if (cardCover) {
        let b = cardCover.querySelector('.card-memo-badge');
        if (hasNote && !b) {
          b = document.createElement('span');
          b.className = 'card-memo-badge';
          b.title = 'Has private note';
          b.innerHTML = Ico('note', 11);
          cardCover.appendChild(b);
        } else if (!hasNote && b) b.remove();
      }
      const lrowTitle = document.querySelector(`#lrow-${CSS.escape(id)} .lrow-title`);
      if (lrowTitle) {
        let b = lrowTitle.querySelector('.lrow-memo-ico');
        if (hasNote && !b) {
          b = document.createElement('span');
          b.className = 'lrow-memo-ico';
          b.title = 'Has private note';
          b.innerHTML = Ico('note', 12);
          lrowTitle.appendChild(b);
        } else if (!hasNote && b) b.remove();
      }
    } catch (e) {
      if (card) card.memo = prev;
      Store.runtime.memoDirty = true;
      if (status) status.innerText = 'Save failed';
      Utils.fail(e);
    } finally {
      if (btn) { btn.disabled = false; btn.innerText = 'Save Note'; }
    }
  },

  closeDetailModal(e) {
    if (e && e.target.id !== 'detailModal' && !e.target.closest('.btn-close-detail')) return;
    this.flushMemo();
    document.getElementById('detailModal').style.display = 'none';
    document.body.classList.remove('detail-open');
  },

  // ---- 列管理 ----
  async addNewColumn() {
    const name = await Utils.promptDialog({ title: 'New list', label: 'List name', placeholder: 'e.g. trance [almost] list', confirmText: 'Create' });
    if (!name) return;

    const prev = Store.columns.slice();
    Store.columns.push({ id: 'col_' + Date.now(), name: name });
    View.renderAll();

    try {
      await App.call('apiSaveColumns', Store.columns);
    } catch (e) {
      Store.columns = prev;
      View.renderAll();
      Utils.fail(e);
    }
  },

  /** C9：双击橱窗标题原地重命名（Enter/失焦保存，Esc 取消） */
  inlineRenameColumn(el, id) {
    if (!Store.config.isAdmin || !el || el.querySelector('input')) return;
    const col = Store.columns.find(x => x.id === id);
    if (!col) return;
    const orig = col.name;
    const inp = document.createElement('input');
    inp.type = 'text';
    inp.className = 'win-name-input';
    inp.value = orig;
    inp.setAttribute('aria-label', 'Rename window');
    el.textContent = '';
    el.appendChild(inp);
    inp.focus();
    inp.select();

    let done = false;
    const finish = async (commit) => {
      if (done) return;
      done = true;
      const next = commit ? inp.value.trim() : '';
      el.textContent = next || orig;
      if (!commit || !next || next === orig) return;
      col.name = next;
      try {
        await App.call('apiSaveColumns', Store.columns);
        Utils.showToast('List renamed');
      } catch (e) {
        col.name = orig;
        el.textContent = orig;
        Utils.fail(e);
      }
    };
    inp.addEventListener('pointerdown', ev => ev.stopPropagation());
    inp.addEventListener('click', ev => ev.stopPropagation());
    inp.addEventListener('keydown', ev => {
      ev.stopPropagation();
      if (ev.key === 'Enter') { ev.preventDefault(); finish(true); }
      else if (ev.key === 'Escape') { ev.preventDefault(); finish(false); }
    });
    inp.addEventListener('blur', () => finish(true));
  },

  /** 双击左上角站点标题原地重命名（Enter/失焦保存，Esc 取消，留空恢复默认） */
  inlineRenameSiteTitle(el) {
    if (!Store.config.isAdmin || !el || el.querySelector('input')) return;
    const prevCustom = Store.runtime.siteTitle || '';
    const defTitle = Store.runtime.defaultSiteTitle || 'BN log';
    const orig = (prevCustom || defTitle).trim() || 'BN log';

    const inp = document.createElement('input');
    inp.type = 'text';
    inp.className = 'site-title-input';
    inp.maxLength = 48;
    inp.value = orig;
    inp.setAttribute('aria-label', 'Edit site title');
    el.textContent = '';
    el.appendChild(inp);
    inp.focus();
    inp.select();

    let done = false;
    const finish = async (commit) => {
      if (done) return;
      done = true;
      const raw = commit ? inp.value.trim().slice(0, 48) : '';
      const nextCustom = commit ? ((!raw || raw === defTitle) ? '' : raw) : prevCustom;
      if (!commit || nextCustom === prevCustom) {
        View.applySiteTitle();
        return;
      }
      View.applySiteTitle(nextCustom);
      try {
        const saved = await App.call('apiSaveUi', { siteTitle: nextCustom });
        UiSync._cur.siteTitle = nextCustom;
        if (saved && saved._t && Number(saved._t) > UiSync._seen) UiSync._seen = Number(saved._t);
        View.applySiteTitle(saved && saved.siteTitle, saved && saved.defaultSiteTitle);
        Utils.showToast(nextCustom ? 'Title updated' : 'Title reset to default');
      } catch (e) {
        View.applySiteTitle(prevCustom);
        Utils.fail(e);
      }
    };
    inp.addEventListener('pointerdown', ev => ev.stopPropagation());
    inp.addEventListener('click', ev => ev.stopPropagation());
    inp.addEventListener('keydown', ev => {
      ev.stopPropagation();
      if (ev.key === 'Enter') { ev.preventDefault(); finish(true); }
      else if (ev.key === 'Escape') { ev.preventDefault(); finish(false); }
    });
    inp.addEventListener('blur', () => finish(true));
  },

  /** 橱窗合集菜单：尺寸 S/M/L + 排序 + 全选（删除独立在标题栏外侧） */
  openWinMenu(e, colId) {
    if (!Store.config.isAdmin) return;
    e.stopPropagation();
    this.closeAllMenus();
    const menu = document.getElementById('statusMenu');
    if (!menu) return;

    const colIdJs = App.js(colId);
    const curSize = Windows.sizeOf(Windows.read()[colId]);
    const sizeRow = Object.keys(Windows.SIZE).map(k =>
      `<button type="button" class="win-menu-size${k === curSize ? ' on' : ''}"
               onclick="Actions.pickWindowSize(${colIdJs}, '${k}')">${Windows.SIZE[k].label}</button>`
    ).join('');

    const sortOpts = [
      ['star_desc', 'Highest SR first'],
      ['star_asc', 'Lowest SR first'],
      ['newest', 'Latest request first'],
      ['status', 'By status tag'],
      ['title_asc', 'Title A–Z']
    ];

    menu.innerHTML =
      `<div class="menu-label">Window Size</div>` +
      `<div class="win-menu-sizes" role="group" aria-label="Window size">${sizeRow}</div>` +
      `<div class="win-menu-div"></div>` +
      `<div class="menu-label">Sort Cards</div>` +
      sortOpts.map(([k, label]) =>
        `<div class="menu-item" onclick="Actions.sortWindowCards(${colIdJs}, '${k}')"><span>${App.esc(label)}</span></div>`
      ).join('') +
      `<div class="win-menu-div"></div>` +
      `<div class="menu-item" onclick="Actions.closeAllMenus(); Actions.selectColumn(${colIdJs})">${Ico('checkSquare', 13)}<span>Select all in window</span></div>`;

    menu.style.display = 'block';
    menu.style.visibility = 'hidden';
    const trigger = e.currentTarget || e.target;
    if (trigger && trigger.classList) {
      trigger.classList.add('on');
      const winEl = trigger.closest('.column.win');
      if (winEl) winEl.classList.add('win-menu-open');
    }
    const rect = trigger.getBoundingClientRect();
    const menuW = menu.offsetWidth || 192;
    const menuH = menu.offsetHeight || 240;
    let top = rect.bottom + 6;
    let left = rect.right - menuW;
    if (left < 8) left = 8;
    if (left + menuW > window.innerWidth - 8) left = window.innerWidth - menuW - 8;
    if (top + menuH > window.innerHeight - 8) top = Math.max(8, rect.top - menuH - 6);
    menu.style.top = top + 'px';
    menu.style.left = left + 'px';
    menu.style.visibility = 'visible';

    const overlay = document.getElementById('overlay');
    if (overlay) overlay.style.display = 'block';
  },

  pickWindowSize(colId, size) {
    this.setWindowSize(colId, size);
    this.closeAllMenus();
  },

  async sortWindowCards(colId, mode) {
    this.closeAllMenus();
    if (!Store.config.isAdmin) return;
    const inCol = Store.cards.filter(c => String(c.category) === String(colId));
    if (inCol.length < 2) { Utils.showToast('Not enough cards to sort'); return; }

    const tagOrder = new Map((Store.tags || []).map((t, i) => [t.name, i]));
    const sorted = inCol.slice().sort((a, b) => {
      if (mode === 'star_desc') return Utils.maxStar(b) - Utils.maxStar(a);
      if (mode === 'star_asc') return Utils.maxStar(a) - Utils.maxStar(b);
      if (mode === 'newest') return String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
      if (mode === 'status') return (tagOrder.get(a.bnStatus) ?? 99) - (tagOrder.get(b.bnStatus) ?? 99);
      return String(a.title || '').localeCompare(String(b.title || ''));
    });

    const sortedIds = sorted.map(c => String(c.id));
    const prevCards = Store.cards.slice();
    // 乐观替换该列顺序
    let ptr = 0;
    Store.cards = Store.cards.map(c => String(c.category) === String(colId) ? sorted[ptr++] : c);
    View.renderCards();

    try {
      const res = await App.call('apiReorderColumn', colId, sortedIds);
      if (res && res.order) {
        const byId = new Map(Store.cards.map(c => [String(c.id), c]));
        const ordered = res.order.map(id => byId.get(id)).filter(Boolean);
        if (ordered.length === Store.cards.length) Store.cards = ordered;
        View.renderCards();
      }
      Utils.showToast('Window sorted');
    } catch (err) {
      Store.cards = prevCards;
      View.renderCards();
      Utils.fail(err);
    }
  },

  async renameColumn(id) {
    const col = Store.columns.find(x => x.id === id);
    if (!col) return;
    const name = await Utils.promptDialog({ title: 'Rename list', label: 'List name', value: col.name, confirmText: 'Rename' });
    if (!name) return;

    const prev = col.name;
    col.name = name;
    View.renderAll();

    try {
      await App.call('apiSaveColumns', Store.columns);
    } catch (e) {
      col.name = prev;
      View.renderAll();
      Utils.fail(e);
    }
  },

  async deleteColumn(id) {
    if (!(await Utils.confirmDialog({ title: 'Delete list', message: 'Delete this list? Its cards move back to Inbox.', confirmText: 'Delete', danger: true }))) return;

    const prevCols = Store.columns.slice();
    Store.cards.forEach(c => { if (c.category === id) c.category = 'Inbox'; });
    Store.columns = Store.columns.filter(x => x.id !== id);
    View.renderAll();

    try {
      // 服务端一次调用完成：搬卡片 + 存列定义（旧版是每张卡发一次 apiUpdateField）
      const res = await App.call('apiDeleteColumn', id);
      if (res && res.columns) Store.columns = res.columns;
      View.renderAll();
    } catch (e) {
      Store.columns = prevCols;
      View.renderAll();
      Utils.fail(e);
    }
  },

  // ---- 批量同步（带 1.2s 节流、跳过近期已同步与可中途取消） ----
  async handleSyncAll() {
    if (!Store.config.isAdmin) { Utils.showToast('Admin only', true); return; }
    if (Store.runtime.syncing) {
      Store.runtime.syncCancel = true;
      Utils.showToast('Cancelling sync...');
      return;
    }

    let remaining = Store.cards
      .filter(c => String(c.bnStatus || '').toLowerCase() !== 'ranked')
      .map(c => String(c.id));

    const total = remaining.length;
    if (!total) return Utils.showToast('Nothing to update.');

    const btn = document.getElementById('btnSyncAll');
    const originalHtml = btn.innerHTML;
    const originalTitle = btn.title || 'Update Metadata';
    const radius = 9;
    const circumference = 2 * Math.PI * radius;
    let processed = 0;
    let updated = 0;
    let skipped = 0;
    let failed = 0;
    let rateLimited = false;
    let retryAfter = 0;

    Store.runtime.syncing = true;
    Store.runtime.syncCancel = false;
    btn.classList.add('is-syncing');
    btn.title = 'Click to cancel sync';

    const paint = () => {
      const percent = total ? processed / total : 1;
      const offset = circumference - percent * circumference;
      btn.innerHTML = `
        <div class="sync-loader-wrapper">
          <svg width="20" height="20" viewBox="0 0 24 24" style="transform: rotate(-90deg); flex: 0 0 auto;">
            <circle cx="12" cy="12" r="${radius}" fill="none" stroke="var(--border-2)" stroke-width="2.5"></circle>
            <circle class="progress-ring__circle" cx="12" cy="12" r="${radius}" fill="none" stroke="var(--accent)" stroke-width="2.5"
              stroke-dasharray="${circumference}" stroke-dashoffset="${offset}" stroke-linecap="round"></circle>
          </svg>
          <span class="sync-count-text">${processed}/${total}</span>
        </div>`;
    };
    const waitCancellable = async (ms) => {
      const end = Date.now() + Math.max(0, ms);
      while (!Store.runtime.syncCancel && Date.now() < end) {
        await new Promise(r => setTimeout(r, Math.min(100, Math.max(10, end - Date.now()))));
      }
    };

    paint();
    Utils.showToast(`Syncing up to ${total} non-Ranked maps (~1.2s/map)...`);

    try {
      let guard = 0;
      while (remaining.length && !Store.runtime.syncCancel && guard < 120) {
        guard++;
        const res = await App.call('apiSyncBatch', remaining, 22000);
        processed += res.processed || 0;
        updated += res.updated || 0;
        skipped += res.skipped || 0;
        failed += (res.failures || []).length;
        remaining = res.remaining || [];
        paint();
        if (res.rateLimited) {
          rateLimited = true;
          retryAfter = res.retryAfter || 10;
          break;
        }
        if (res.done || !remaining.length || Store.runtime.syncCancel) break;
        if ((res.updated || 0) > 0) {
          await waitCancellable(Math.max(res.nextDelayMs || 0, 1200));
        }
      }
      if (updated > 0) await View.reloadCards();
      if (rateLimited) {
        Utils.showToast(`Rate limited by osu! — paused with ${remaining.length} left (retry in ~${retryAfter}s)`, true);
      } else if (Store.runtime.syncCancel) {
        Utils.showToast(`Sync cancelled (${updated} updated, ${skipped} skipped, ${remaining.length} left)`);
      } else if (updated === 0 && failed === 0 && skipped > 0) {
        Utils.showToast(`All ${skipped} maps were updated recently`);
      } else {
        const parts = [`${updated} updated`];
        if (skipped) parts.push(`${skipped} skipped`);
        if (failed) parts.push(`${failed} failed`);
        Utils.showToast('Done! ' + parts.join(', '));
      }
    } catch (e) {
      Utils.fail(e);
    } finally {
      Store.runtime.syncing = false;
      Store.runtime.syncCancel = false;
      btn.classList.remove('is-syncing');
      btn.innerHTML = originalHtml;
      btn.title = originalTitle;
    }
  },

  // ---- Special Form 请求（后台可配，严格纯链接 + 24h 冷却）与审核队列 ----
  _strictBeatmapUrlRe: /^https?:\/\/(?:osu|old)\.ppy\.sh\/(?:beatmapsets|s)\/(\d+)(?:[#/?][^\s]*)?$/i,

  getEnabledRequestForms() {
    return (Array.isArray(Store.requestForms) ? Store.requestForms : []).filter(f => f && f.enabled);
  },

  getRequestForm(id) {
    const cid = String(id || '').trim().toLowerCase();
    return (Array.isArray(Store.requestForms) ? Store.requestForms : []).find(f => String(f.id) === cid) || null;
  },

  getEnabledRequestForm(id) {
    const cid = String(id || '').trim().toLowerCase();
    return this.getEnabledRequestForms().find(f => String(f.id) === cid) || null;
  },

  syncMapperRequestVisibility() {
    const btn = document.getElementById('mapperRequestBtn');
    if (!btn) return;
    btn.hidden = this.getEnabledRequestForms().length === 0;
  },

  syncSettingsFormsSummary() {
    const el = document.getElementById('settingsFormsSummary');
    if (!el) return;
    const all = Array.isArray(Store.requestForms) ? Store.requestForms : [];
    const active = all.filter(f => f && f.enabled).length;
    if (!all.length) {
      el.textContent = 'No Special Request Forms configured yet.';
    } else {
      el.textContent = `${active} active · ${all.length} total — configure banners, rules & /?request= links.`;
    }
  },

  _applyDialogAccent(dialogEl, form) {
    if (!dialogEl) return;
    const hex = (form && form.accent) ? String(form.accent).trim() : '';
    if (/^#[0-9a-f]{6}$/i.test(hex)) {
      dialogEl.style.setProperty('--req-accent', hex);
      dialogEl.classList.add('has-custom-accent');
    } else {
      dialogEl.style.removeProperty('--req-accent');
      dialogEl.classList.remove('has-custom-accent');
    }
  },

  _applyBannerEls(imgEl, fbEl, form) {
    const src = App.safeImageSrc(form && form.banner);
    if (src) {
      if (imgEl) { imgEl.src = src; imgEl.alt = (form && form.title) || ''; imgEl.hidden = false; }
      if (fbEl) fbEl.hidden = true;
    } else {
      if (imgEl) { imgEl.removeAttribute('src'); imgEl.alt = ''; imgEl.hidden = true; }
      if (fbEl) fbEl.hidden = false;
    }
  },

  _buildRulesHtml(form) {
    const lines = String((form && form.rules) || '')
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .map(s => s.trim())
      .filter(Boolean);
    const refUrl = /^https?:\/\//i.test(String((form && form.refUrl) || '').trim()) ? App.safeUrl(form.refUrl) : '';
    const refLabel = String((form && form.refLabel) || '').trim() || 'View Reference';
    const linkHtml = refUrl
      ? `<a class="req-artist-link" href="${App.esc(refUrl)}" target="_blank" rel="noopener noreferrer">${App.esc(refLabel)} ↗</a>`
      : '';

    if (!lines.length && !linkHtml) return '';
    if (!lines.length) return `<p class="req-rule-line">${linkHtml}</p>`;
    return lines.map((line, i) => {
      if (i === 0) {
        return `<p class="req-rule-line">${App.esc(line)}${linkHtml ? ' · ' + linkHtml : ''}</p>`;
      }
      return `<p class="req-rule-sub">${App.esc(line)}</p>`;
    }).join('');
  },

  formatCooldownWait(msLeft) {
    const mins = Math.max(1, Math.ceil(Number(msLeft || 0) / 60000));
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    if (h && m) return `${h}h ${m}m`;
    if (h) return `${h}h`;
    return `${m}m`;
  },

  openEntryGate(verified, intentChannel) {
    const modal = document.getElementById('entryGateModal');
    if (!modal) return;
    const forms = this.getEnabledRequestForms();
    const isVerified = !!(verified !== undefined ? verified : Store.config.isVerified);
    const intent = intentChannel ? this.getEnabledRequestForm(intentChannel) : null;
    if (intentChannel && !intent) {
      Utils.showToast('This Special Form is unavailable or closed.', true);
      if (!forms.length) return;
    }
    const ch = intent ? intent.id : '';
    Store.runtime.pendingIntent = ch;

    const dialog = document.getElementById('entryGateDialog');
    const bannerBox = document.getElementById('entryGateBanner');
    const bannerImg = document.getElementById('entryGateBannerImg');
    const bannerFb = document.getElementById('entryGateBannerFallback');
    const head = document.getElementById('entryGateHead');
    const verifyTitle = document.getElementById('entryVerifyTitle');
    const verifyPane = document.getElementById('entryGateVerify');
    const choicePane = document.getElementById('entryGateChoice');
    const choicesBox = document.getElementById('entryChoices');
    const choiceDesc = document.getElementById('entryChoiceDesc');
    const title = document.getElementById('entryGateTitle');
    const desc = document.getElementById('entryVerifyDesc');
    const nameEl = document.getElementById('entryVerifiedName');

    const showBanner = !isVerified && !!intent;
    if (dialog) dialog.dataset.channel = isVerified ? '' : ch;
    this._applyDialogAccent(dialog, showBanner ? intent : null);
    if (bannerBox) bannerBox.hidden = !showBanner;
    if (head) head.hidden = showBanner;
    if (showBanner) this._applyBannerEls(bannerImg, bannerFb, intent);
    if (verifyTitle) {
      verifyTitle.hidden = !showBanner;
      verifyTitle.textContent = intent ? (intent.title + ' · Verify') : '';
    }
    if (verifyPane) verifyPane.hidden = isVerified;
    if (choicePane) choicePane.hidden = !isVerified;
    if (nameEl) nameEl.textContent = Store.config.userName || 'Mapper';

    if (choicesBox) {
      choicesBox.classList.toggle('is-single', forms.length <= 1);
      choicesBox.innerHTML = forms.map(f => {
        const bSrc = App.safeImageSrc(f.banner);
        const st = f.accent ? ` style="--req-accent:${App.esc(f.accent)}"` : '';
        return `
          <button type="button" class="entry-choice-card"${st} onclick="Actions.openRequestModal(${App.js(f.id)})">
            <div class="entry-choice-thumb">
              ${bSrc ? `<img src="${App.esc(bSrc)}" alt="${App.esc(f.title)}">` : '<div class="req-banner-fallback is-thumb"></div>'}
            </div>
            <div class="entry-choice-meta">
              <strong>${App.esc(f.title)}</strong>
              ${f.subtitle ? `<small>${App.esc(f.subtitle)}</small>` : ''}
            </div>
          </button>`;
      }).join('');
    }
    if (choiceDesc) {
      choiceDesc.textContent = forms.length
        ? 'Regular requests: DM on osu! · Choose a Special Form or view log:'
        : 'Verified! No Special Forms are open right now — you can browse the BN log below.';
    }
    if (title) {
      if (isVerified) title.textContent = 'Verified · ' + (Store.config.userName || 'Mapper');
      else if (intent) title.textContent = intent.title + ' · osu! Verification';
      else title.textContent = 'osu! Verification';
    }
    if (desc) {
      if (intent) {
        desc.innerHTML = `Verify your osu! account to open the <strong>${App.esc(intent.title)}</strong> request window directly.`;
      } else if (forms.length && forms.length <= 3) {
        const names = forms.map(f => `<strong>${App.esc(f.title)}</strong>`).join(', ');
        desc.innerHTML = `Regular requests stay on osu! DM. Verify your osu! account to submit a Special Form (${names}), or browse the BN log directly.`;
      } else {
        desc.innerHTML = 'Regular requests stay on osu! DM. Verify your osu! account to submit a Special Form, or browse the BN log directly.';
      }
    }
    modal.style.display = 'flex';
  },

  dismissEntryGate() {
    try { sessionStorage.setItem('bnlog_entry_seen', '1'); } catch (e) {}
    this.closeModal('entryGateModal');
  },

  startOsuVerify(intentChannel) {
    try { sessionStorage.setItem('bnlog_entry_seen', '1'); } catch (e) {}
    const ch = intentChannel || Store.runtime.pendingIntent || '';
    location.href = '/api/osu/login' + (ch ? '?request=' + encodeURIComponent(ch) : '');
  },

  openRequestEntry() {
    this.openEntryGate(!!(Store.config.isVerified || Store.config.isAdmin));
  },

  applyRequestChannelTheme(channel) {
    const forms = this.getEnabledRequestForms();
    const form = this.getEnabledRequestForm(channel) || forms[0];
    if (!form) return null;
    const ch = form.id;
    Store.runtime.reqChannel = ch;
    Store.runtime.reqGenre = '';

    const dialog = document.getElementById('requestModalDialog');
    const bannerImg = document.getElementById('reqBannerImg');
    const bannerFb = document.getElementById('reqBannerFallback');
    const title = document.getElementById('reqHeroTitle');
    const sw = document.getElementById('btnSwitchChannel');
    const swMulti = document.getElementById('reqFormSwitcher');
    const rules = document.getElementById('reqRulesBox');
    const genreGroup = document.getElementById('reqGenreGroup');
    const genreLabel = document.getElementById('reqGenreLabel');
    const genreList = document.getElementById('reqGenreList');
    const submitBtn = document.getElementById('btnSubmitRequest');

    if (dialog) dialog.dataset.channel = ch;
    this._applyDialogAccent(dialog, form);
    this._applyBannerEls(bannerImg, bannerFb, form);
    if (title) title.textContent = form.title;

    if (sw && swMulti) {
      if (forms.length === 2) {
        const other = forms.find(f => f.id !== ch) || forms[1];
        sw.textContent = other.title + ' →';
        sw.hidden = false;
        swMulti.hidden = true;
        swMulti.innerHTML = '';
      } else if (forms.length >= 3) {
        sw.hidden = true;
        swMulti.hidden = false;
        swMulti.innerHTML = forms.map(f =>
          `<button type="button" class="req-form-pill${f.id === ch ? ' active' : ''}" onclick="Actions.selectRequestFormTab(${App.js(f.id)})">${App.esc(f.title)}</button>`
        ).join('');
      } else {
        sw.hidden = true;
        swMulti.hidden = true;
        swMulti.innerHTML = '';
      }
    }

    if (rules) {
      const html = this._buildRulesHtml(form);
      rules.innerHTML = html;
      rules.hidden = !html;
    }

    const tags = Array.isArray(form.tags) ? form.tags : [];
    if (genreGroup && genreLabel && genreList) {
      if (tags.length) {
        genreLabel.innerHTML = `${App.esc(form.tagLabel || 'Category')} <span class="req-genre-opt">(Optional)</span>`;
        genreList.innerHTML = tags.map(t =>
          `<button type="button" class="req-genre-pill" data-genre="${App.esc(t)}" onclick="Actions.selectRequestGenre(${App.js(t)})">${App.esc(t)}</button>`
        ).join('');
        genreGroup.hidden = false;
      } else {
        genreList.innerHTML = '';
        genreGroup.hidden = true;
      }
    }
    if (submitBtn) submitBtn.textContent = 'Submit Request';
    return form;
  },

  selectRequestFormTab(id) {
    this.applyRequestChannelTheme(id);
    const onCooldown = this.syncRequestCooldown();
    if (!onCooldown) this.onRequestUrlInput();
  },

  openRequestModal(channel) {
    this.dismissEntryGate();
    const forms = this.getEnabledRequestForms();
    if (!forms.length) {
      Utils.showToast('No Special Request Forms are currently open.', true);
      return;
    }
    const modal = document.getElementById('requestModal');
    if (!modal) return;
    const requested = channel ? this.getEnabledRequestForm(channel) : null;
    if (channel && !requested) {
      Utils.showToast('Requested Special Form is unavailable or closed.', true);
    }
    const ch = (requested && requested.id) || (this.getEnabledRequestForm(Store.runtime.reqChannel) || forms[0]).id;
    const formPane = document.getElementById('requestFormPane');
    const okPane = document.getElementById('requestSuccessBox');
    const nameEl = document.getElementById('reqVerifiedName');
    const inp = document.getElementById('requestUrlInput');
    const hint = document.getElementById('requestUrlHint');

    if (formPane) formPane.hidden = false;
    if (okPane) okPane.hidden = true;
    if (nameEl) nameEl.textContent = Store.config.userName || 'Mapper';
    if (inp) inp.value = '';
    this.applyRequestChannelTheme(ch);
    if (hint) {
      hint.textContent = 'Link only — no extra text. Limit: 1 request per 24 hours.';
      hint.classList.remove('is-error', 'is-ok');
    }
    const onCooldown = this.syncRequestCooldown();
    if (!onCooldown) this.onRequestUrlInput();
    modal.style.display = 'flex';
    if (!onCooldown && inp) {
      setTimeout(() => { try { inp.focus(); } catch (e) {} }, 20);
    }
  },

  switchRequestChannel() {
    const forms = this.getEnabledRequestForms();
    if (forms.length < 2) return;
    const idx = forms.findIndex(f => f.id === Store.runtime.reqChannel);
    const next = forms[(idx + 1) % forms.length];
    if (next) this.selectRequestFormTab(next.id);
  },

  selectRequestGenre(genre) {
    const g = String(genre || '').trim();
    Store.runtime.reqGenre = (Store.runtime.reqGenre === g) ? '' : g;
    document.querySelectorAll('#reqGenreList .req-genre-pill').forEach(b => {
      b.classList.toggle('active', b.dataset.genre === Store.runtime.reqGenre);
    });
  },

  syncRequestCooldown() {
    const nextAt = Number(Store.config.nextRequestAt) || 0;
    const left = !Store.config.isAdmin ? Math.max(0, nextAt - Date.now()) : 0;
    const box = document.getElementById('requestCooldownBox');
    const inp = document.getElementById('requestUrlInput');
    const btn = document.getElementById('btnSubmitRequest');
    const hint = document.getElementById('requestUrlHint');
    const another = document.getElementById('btnSubmitAnother');

    if (left > 0) {
      if (box) {
        box.textContent = `24h limit active: each mapper can submit 1 Special Form link every 24 hours. Next request available in ${this.formatCooldownWait(left)}.`;
        box.hidden = false;
      }
      if (inp) inp.disabled = true;
      if (btn) btn.disabled = true;
      if (hint) {
        hint.textContent = 'Daily limit reached — please wait for the cooldown to expire.';
        hint.classList.remove('is-error', 'is-ok');
      }
      if (another) another.hidden = true;
      return true;
    }
    if (box) box.hidden = true;
    if (inp) inp.disabled = false;
    if (another) another.hidden = false;
    return false;
  },

  onRequestUrlKeydown(e) {
    if (!e) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      const btn = document.getElementById('btnSubmitRequest');
      if (btn && !btn.disabled) this.submitMapperRequest();
      return;
    }
    if (['Backspace', 'Delete', 'Tab', 'Escape', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return;
    if (e.key && e.key.length === 1 && !/^[a-zA-Z0-9:/._?#=&%-]$/.test(e.key)) {
      e.preventDefault();
      const hint = document.getElementById('requestUrlHint');
      if (hint) {
        hint.textContent = 'Link only — spaces, messages and comments are disabled.';
        hint.classList.add('is-error');
        hint.classList.remove('is-ok');
      }
    }
  },

  onRequestUrlInput() {
    if (this.syncRequestCooldown()) return;
    const inp = document.getElementById('requestUrlInput');
    const btn = document.getElementById('btnSubmitRequest');
    const hint = document.getElementById('requestUrlHint');
    if (!inp || !btn) return;
    const raw = String(inp.value || '');
    const cleaned = raw.replace(/\s+/g, '').replace(/[^a-zA-Z0-9:/._?#=&%-]/g, '');
    const hadDisallowed = cleaned !== raw;
    if (hadDisallowed) inp.value = cleaned;

    const valid = this._strictBeatmapUrlRe.test(cleaned);
    btn.disabled = !valid;
    if (!hint) return;
    if (hadDisallowed) {
      hint.textContent = 'Link only — spaces and extra text were removed.';
      hint.classList.add('is-error');
      hint.classList.remove('is-ok');
    } else if (!cleaned) {
      hint.textContent = 'Link only — no extra text. Limit: 1 request per 24 hours.';
      hint.classList.remove('is-error', 'is-ok');
    } else if (valid) {
      hint.textContent = 'Valid osu! beatmapset link ready to submit.';
      hint.classList.remove('is-error');
      hint.classList.add('is-ok');
    } else {
      hint.textContent = 'Enter a valid https://osu.ppy.sh/beatmapsets/... link only.';
      hint.classList.add('is-error');
      hint.classList.remove('is-ok');
    }
  },

  async submitMapperRequest() {
    if (this.syncRequestCooldown()) return;
    const inp = document.getElementById('requestUrlInput');
    const btn = document.getElementById('btnSubmitRequest');
    const raw = String((inp && inp.value) || '').trim();
    const form = this.getEnabledRequestForm(Store.runtime.reqChannel) || this.getEnabledRequestForms()[0];
    if (!form) {
      Utils.showToast('No Special Form is currently available.', true);
      return;
    }
    const ch = form.id;
    const genre = (Array.isArray(form.tags) && form.tags.length) ? (Store.runtime.reqGenre || '') : '';

    if (!this._strictBeatmapUrlRe.test(raw)) {
      Utils.showToast('Paste a valid osu! beatmapset link only', true);
      return;
    }
    if (btn) { btn.disabled = true; btn.textContent = 'Submitting...'; }
    try {
      const res = await App.call('apiSubmitRequest', raw, ch, genre);
      Store.config.nextRequestAt = Number(res && res.nextRequestAt) || 0;
      const cover = document.getElementById('reqSuccessCover');
      const chBadge = document.getElementById('reqSuccessChannel');
      const title = document.getElementById('reqSuccessTitle');
      const host = document.getElementById('reqSuccessHost');
      const formPane = document.getElementById('requestFormPane');
      const okPane = document.getElementById('requestSuccessBox');
      const another = document.getElementById('btnSubmitAnother');

      const lenText = res && res.lengthSec ? View.formatDuration(res.lengthSec) : '';
      const infoBits = [
        'Hosted by ' + ((res && res.host) || 'Unknown'),
        res && res.genre ? res.genre : '',
        lenText
      ].filter(Boolean).join(' · ');

      if (cover) cover.style.backgroundImage = App.cssUrl((res && res.coverUrl) || '');
      if (chBadge) chBadge.textContent = form.title;
      if (title) title.textContent = (res && res.title) || 'Beatmapset #' + (res && res.id);
      if (host) host.textContent = infoBits;
      if (formPane) formPane.hidden = true;
      if (okPane) okPane.hidden = false;
      if (another) another.hidden = !Store.config.isAdmin && Store.config.nextRequestAt > Date.now();
      Utils.showToast('Request submitted for review');
    } catch (e) {
      Utils.fail(e);
      if (e && e.status === 429 && !Store.config.nextRequestAt) {
        try {
          const boot = await App.call('apiBootstrap');
          Store.config.nextRequestAt = Number(boot && boot.perm && boot.perm.nextRequestAt) || 0;
        } catch (_) {}
      }
    } finally {
      if (btn) btn.textContent = 'Submit Request';
      this.onRequestUrlInput();
    }
  },

  resetRequestModal() {
    const formPane = document.getElementById('requestFormPane');
    const okPane = document.getElementById('requestSuccessBox');
    const inp = document.getElementById('requestUrlInput');
    if (formPane) formPane.hidden = false;
    if (okPane) okPane.hidden = true;
    if (inp) inp.value = '';
    const onCooldown = this.syncRequestCooldown();
    this.onRequestUrlInput();
    if (!onCooldown && inp) setTimeout(() => { try { inp.focus(); } catch (e) {} }, 20);
  },

  setRequestFilter(filter) {
    const raw = String(filter || '').trim().toLowerCase();
    Store.runtime.reqFilter = (raw && raw !== 'all' && /^[a-z0-9][a-z0-9_-]{0,31}$/.test(raw)) ? raw : 'all';
    View.renderRequestsBoard();
  },

  // ---- 管理员：管理 Special Request Forms 弹窗 ----
  _slugifyFormId(title, usedIds, fallbackPrefix) {
    const ascii = String(title || '').toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 28);
    let base = (ascii && /^[a-z0-9]/.test(ascii) && ascii !== 'all') ? ascii : (fallbackPrefix || 'form');
    let cand = base;
    let n = 2;
    while (usedIds.has(cand) || cand === 'all') {
      cand = base.slice(0, 27) + '-' + n;
      n++;
    }
    return cand;
  },

  openRequestFormsModal() {
    if (!Store.config.isAdmin) return;
    this.closeAllMenus();
    const src = Array.isArray(Store.requestForms) ? Store.requestForms : [];
    Store.runtime.rfDraft = src.map(f => ({
      id: String(f.id || ''),
      title: String(f.title || ''),
      subtitle: String(f.subtitle || ''),
      banner: String(f.banner || ''),
      accent: String(f.accent || ''),
      rules: String(f.rules || ''),
      refLabel: String(f.refLabel || ''),
      refUrl: String(f.refUrl || ''),
      tagLabel: String(f.tagLabel || ''),
      tags: Array.isArray(f.tags) ? f.tags.slice() : [],
      _tagsText: (Array.isArray(f.tags) ? f.tags : []).join(', '),
      minLengthSec: Number(f.minLengthSec) || 0,
      enabled: f.enabled !== false,
      _autoSlug: false
    }));
    Store.runtime.rfActiveIdx = Store.runtime.rfDraft.length ? 0 : -1;
    this.renderRequestFormsModal();
    const modal = document.getElementById('requestFormsModal');
    if (modal) modal.style.display = 'flex';
  },

  renderRequestFormsModal() {
    this.renderRequestFormsList();
    this.renderRequestFormEditor();
  },

  renderRequestFormsList() {
    const listEl = document.getElementById('rfFormList');
    if (!listEl) return;
    const drafts = Store.runtime.rfDraft || [];
    if (!drafts.length) {
      listEl.innerHTML = '<div class="rf-empty-list">No forms yet. Click <strong>Add Form</strong> below.</div>';
      return;
    }
    if (Store.runtime.rfActiveIdx < 0 || Store.runtime.rfActiveIdx >= drafts.length) {
      Store.runtime.rfActiveIdx = 0;
    }
    const curIdx = Store.runtime.rfActiveIdx;
    listEl.innerHTML = drafts.map((f, idx) => {
      const active = idx === curIdx;
      const accentStyle = f.accent ? ` style="--rf-dot:${App.esc(f.accent)}"` : '';
      return `
        <div class="rf-item${active ? ' active' : ''}${!f.enabled ? ' is-disabled' : ''}" onclick="Actions.selectRequestFormDraft(${idx})">
          <span class="rf-item-dot"${accentStyle} title="${f.enabled ? 'Enabled' : 'Closed / hidden'}"></span>
          <div class="rf-item-meta">
            <strong class="rf-item-title">${App.esc(f.title || 'Untitled Form')}</strong>
            <small class="rf-item-slug">/?request=${App.esc(f.id || '...')}${!f.enabled ? ' · Closed' : ''}</small>
          </div>
          <div class="rf-item-btns" onclick="event.stopPropagation()">
            <button type="button" class="rf-move-btn" title="Move up" onclick="Actions.moveRequestFormDraft(${idx}, -1)" ${idx === 0 ? 'disabled' : ''}>↑</button>
            <button type="button" class="rf-move-btn" title="Move down" onclick="Actions.moveRequestFormDraft(${idx}, 1)" ${idx === drafts.length - 1 ? 'disabled' : ''}>↓</button>
          </div>
        </div>`;
    }).join('');
  },

  renderRequestFormEditor() {
    const pane = document.getElementById('rfEditorPane');
    if (!pane) return;
    const drafts = Store.runtime.rfDraft || [];
    const idx = Store.runtime.rfActiveIdx;
    const f = drafts[idx];
    if (!f) {
      pane.innerHTML = '<div class="rf-empty-editor">No form selected. Add a form on the left to configure its banner, rules, and link-only tags.</div>';
      return;
    }
    const bSrc = App.safeImageSrc(f.banner);
    const shareUrl = `${location.origin}/?request=${encodeURIComponent(f.id || 'form')}`;
    const accentVal = /^#[0-9a-f]{6}$/i.test(f.accent || '') ? f.accent : '#38bdf8';

    pane.innerHTML = `
      <div class="rf-preview-card" id="rfPreviewCard"${f.accent ? ` style="--req-accent:${App.esc(f.accent)}"` : ''}>
        <div class="rf-preview-banner">
          ${bSrc ? `<img src="${App.esc(bSrc)}" alt="">` : '<div class="req-banner-fallback"></div>'}
          <div class="rf-preview-badge">4:1 Banner Preview</div>
        </div>
      </div>

      <div class="rf-row-2">
        <div class="form-group">
          <label for="rfFieldTitle">Form Title</label>
          <input type="text" id="rfFieldTitle" class="form-control" maxlength="60"
                 value="${App.esc(f.title)}" placeholder="e.g. Vocaloid Special"
                 oninput="Actions.updateRequestFormField('title', this.value)">
        </div>
        <div class="form-group">
          <label for="rfFieldId">Slug ID <span class="rf-opt">(/?request=...)</span></label>
          <div class="rf-slug-row">
            <input type="text" id="rfFieldId" class="form-control" maxlength="32"
                   value="${App.esc(f.id)}" placeholder="e.g. vocaloid"
                   oninput="Actions.updateRequestFormField('id', this.value)">
            <button type="button" class="btn-secondary rf-copy-btn" onclick="Actions.copyRequestFormLink()">Copy Link</button>
          </div>
        </div>
      </div>
      <div class="rf-share-url" id="rfCopyPreview">${App.esc(shareUrl)}</div>

      <div class="form-group">
        <label for="rfFieldSubtitle">Subtitle <span class="rf-opt">(shown on picker card)</span></label>
        <input type="text" id="rfFieldSubtitle" class="form-control" maxlength="100"
               value="${App.esc(f.subtitle)}" placeholder="e.g. Open to all difficulties · 1 per 24h"
               oninput="Actions.updateRequestFormField('subtitle', this.value)">
      </div>

      <div class="form-group">
        <label for="rfFieldBanner">Banner Image <span class="rf-opt">(URL, /path, or upload · empty = gradient)</span></label>
        <div class="rf-banner-row">
          <input type="text" id="rfFieldBanner" class="form-control"
                 value="${App.esc(f.banner)}" placeholder="https://... or /banner/custom.png"
                 oninput="Actions.updateRequestFormField('banner', this.value)">
          <button type="button" class="btn-secondary" onclick="document.getElementById('rfBannerFile').click()">Upload</button>
          <button type="button" class="btn-text" onclick="Actions.clearRequestFormBanner()">Clear</button>
          <input type="file" id="rfBannerFile" accept="image/png,image/jpeg,image/webp,image/gif" hidden onchange="Actions.pickRequestFormBanner(this)">
        </div>
      </div>

      <div class="rf-row-2">
        <div class="form-group">
          <label for="rfFieldAccentColor">Accent Color <span class="rf-opt">(optional)</span></label>
          <div class="rf-accent-row">
            <input type="color" id="rfFieldAccentColor" class="rf-color-input" value="${App.esc(accentVal)}"
                   oninput="Actions.updateRequestFormField('accent', this.value)">
            <input type="text" id="rfFieldAccentText" class="form-control rf-hex-input" maxlength="7"
                   value="${App.esc(f.accent)}" placeholder="Default"
                   oninput="Actions.updateRequestFormField('accent', this.value)">
            <button type="button" class="btn-text" onclick="Actions.updateRequestFormField('accent', ''); Actions.renderRequestFormEditor();">Reset</button>
          </div>
        </div>
        <div class="form-group">
          <label for="rfFieldMinLen">Min Length Warning <span class="rf-opt">(seconds, 0 = off)</span></label>
          <input type="number" id="rfFieldMinLen" class="form-control" min="0" max="3600"
                 value="${Number(f.minLengthSec) || 0}" placeholder="0 or 240 (4:00)"
                 oninput="Actions.updateRequestFormField('minLengthSec', this.value)">
        </div>
      </div>

      <div class="form-group">
        <label for="rfFieldRules">Rules / Guidelines <span class="rf-opt">(plain text, line 1 highlighted)</span></label>
        <textarea id="rfFieldRules" class="form-control rf-rules-ta" rows="3" maxlength="600"
                  placeholder="Line 1: Primary rule or requirement&#10;Line 2: Friendly reminder"
                  oninput="Actions.updateRequestFormField('rules', this.value)">${App.esc(f.rules)}</textarea>
      </div>

      <div class="rf-row-2">
        <div class="form-group">
          <label for="rfFieldRefLabel">Reference Link Label <span class="rf-opt">(optional)</span></label>
          <input type="text" id="rfFieldRefLabel" class="form-control" maxlength="48"
                 value="${App.esc(f.refLabel)}" placeholder="e.g. View Artist List"
                 oninput="Actions.updateRequestFormField('refLabel', this.value)">
        </div>
        <div class="form-group">
          <label for="rfFieldRefUrl">Reference URL <span class="rf-opt">(optional)</span></label>
          <input type="url" id="rfFieldRefUrl" class="form-control" maxlength="512"
                 value="${App.esc(f.refUrl)}" placeholder="https://..."
                 oninput="Actions.updateRequestFormField('refUrl', this.value)">
        </div>
      </div>

      <div class="rf-row-2">
        <div class="form-group">
          <label for="rfFieldTagLabel">Preset Tag Group Label <span class="rf-opt">(optional)</span></label>
          <input type="text" id="rfFieldTagLabel" class="form-control" maxlength="40"
                 value="${App.esc(f.tagLabel)}" placeholder="e.g. Genre"
                 oninput="Actions.updateRequestFormField('tagLabel', this.value)">
        </div>
        <div class="form-group">
          <label for="rfFieldTags">Preset Selectable Tags <span class="rf-opt">(comma-separated)</span></label>
          <input type="text" id="rfFieldTags" class="form-control"
                 value="${App.esc(f._tagsText != null ? f._tagsText : (f.tags || []).join(', '))}" placeholder="Leave empty for no tags"
                 oninput="Actions.updateRequestFormField('_tagsText', this.value)">
        </div>
      </div>

      <div class="rf-editor-footer">
        <label class="rf-enable-toggle">
          <input type="checkbox" ${f.enabled ? 'checked' : ''} onchange="Actions.toggleRequestFormDraft(${idx}, this.checked)">
          <span>Enabled (open to verified mappers)</span>
        </label>
        <button type="button" class="btn-danger-ghost" onclick="Actions.deleteRequestFormDraft(${idx})">Delete Form</button>
      </div>`;
  },

  selectRequestFormDraft(idx) {
    Store.runtime.rfActiveIdx = idx;
    this.renderRequestFormsModal();
  },

  addRequestFormDraft() {
    const drafts = Store.runtime.rfDraft || (Store.runtime.rfDraft = []);
    if (drafts.length >= 20) {
      Utils.showToast('Maximum 20 Special Request Forms reached', true);
      return;
    }
    const used = new Set(drafts.map(d => String(d.id || '').toLowerCase()));
    const title = drafts.length === 0 ? 'Special Request' : 'New Request Form';
    const id = this._slugifyFormId(title, used, 'form');
    drafts.push({
      id,
      title,
      subtitle: 'Link-only beatmap request · 1 per 24h',
      banner: '',
      accent: '',
      rules: 'Paste a valid osu! beatmapset link below.\nThis form is strictly link-only with a 24-hour cooldown per mapper.',
      refLabel: '',
      refUrl: '',
      tagLabel: '',
      tags: [],
      _tagsText: '',
      minLengthSec: 0,
      enabled: true,
      _autoSlug: true
    });
    Store.runtime.rfActiveIdx = drafts.length - 1;
    this.renderRequestFormsModal();
    setTimeout(() => {
      const inp = document.getElementById('rfFieldTitle');
      if (inp) { inp.focus(); inp.select(); }
    }, 20);
  },

  moveRequestFormDraft(idx, delta) {
    const drafts = Store.runtime.rfDraft || [];
    const target = idx + delta;
    if (idx < 0 || idx >= drafts.length || target < 0 || target >= drafts.length) return;
    const item = drafts.splice(idx, 1)[0];
    drafts.splice(target, 0, item);
    if (Store.runtime.rfActiveIdx === idx) Store.runtime.rfActiveIdx = target;
    else if (Store.runtime.rfActiveIdx === target) Store.runtime.rfActiveIdx = idx;
    this.renderRequestFormsModal();
  },

  toggleRequestFormDraft(idx, checked) {
    const drafts = Store.runtime.rfDraft || [];
    if (!drafts[idx]) return;
    drafts[idx].enabled = !!checked;
    this.renderRequestFormsList();
  },

  deleteRequestFormDraft(idx) {
    const drafts = Store.runtime.rfDraft || [];
    if (idx < 0 || idx >= drafts.length) return;
    drafts.splice(idx, 1);
    if (Store.runtime.rfActiveIdx >= drafts.length) Store.runtime.rfActiveIdx = drafts.length - 1;
    this.renderRequestFormsModal();
  },

  updateRequestFormField(field, value) {
    const drafts = Store.runtime.rfDraft || [];
    const idx = Store.runtime.rfActiveIdx;
    const f = drafts[idx];
    if (!f) return;

    if (field === 'id') {
      f._autoSlug = false;
      f.id = String(value || '').trim().toLowerCase();
    } else if (field === 'title') {
      f.title = String(value || '');
      if (f._autoSlug) {
        const used = new Set(drafts.filter((_, i) => i !== idx).map(d => String(d.id || '').toLowerCase()));
        f.id = this._slugifyFormId(f.title, used, 'form');
        const idInp = document.getElementById('rfFieldId');
        if (idInp) idInp.value = f.id;
      }
    } else if (field === 'minLengthSec') {
      f.minLengthSec = Math.max(0, Math.min(3600, Math.round(Number(value) || 0)));
    } else if (field === 'accent') {
      f.accent = String(value || '').trim();
      const colorInp = document.getElementById('rfFieldAccentColor');
      const textInp = document.getElementById('rfFieldAccentText');
      if (colorInp && /^#[0-9a-f]{6}$/i.test(f.accent) && colorInp.value.toLowerCase() !== f.accent.toLowerCase()) {
        colorInp.value = f.accent;
      }
      if (textInp && textInp.value !== f.accent) textInp.value = f.accent;
      const pv = document.getElementById('rfPreviewCard');
      if (pv) {
        if (/^#[0-9a-f]{6}$/i.test(f.accent)) pv.style.setProperty('--req-accent', f.accent);
        else pv.style.removeProperty('--req-accent');
      }
    } else if (field === 'banner') {
      f.banner = String(value || '').trim();
      const pv = document.querySelector('#rfPreviewCard .rf-preview-banner');
      if (pv) {
        const bSrc = App.safeImageSrc(f.banner);
        pv.innerHTML = (bSrc ? `<img src="${App.esc(bSrc)}" alt="">` : '<div class="req-banner-fallback"></div>') +
          '<div class="rf-preview-badge">4:1 Banner Preview</div>';
      }
    } else {
      f[field] = value;
    }

    if (field === 'title' || field === 'id') {
      const urlEl = document.getElementById('rfCopyPreview');
      if (urlEl) urlEl.textContent = `${location.origin}/?request=${encodeURIComponent(f.id || 'form')}`;
      this.renderRequestFormsList();
    }
  },

  clearRequestFormBanner() {
    const f = (Store.runtime.rfDraft || [])[Store.runtime.rfActiveIdx];
    if (!f) return;
    f.banner = '';
    const fileInp = document.getElementById('rfBannerFile');
    if (fileInp) fileInp.value = '';
    this.renderRequestFormEditor();
  },

  pickRequestFormBanner(input) {
    const file = input && input.files && input.files[0];
    const drafts = Store.runtime.rfDraft || [];
    const f = drafts[Store.runtime.rfActiveIdx];
    if (!file || !f) return;
    if (!/^image\//.test(file.type)) {
      Utils.showToast('Please choose an image file (PNG, JPG, WebP, GIF)', true);
      input.value = '';
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const raw = String(reader.result || '');
      const img = new Image();
      img.onload = () => {
        try {
          const W = 960;
          const H = 240;
          const cv = document.createElement('canvas');
          cv.width = W;
          cv.height = H;
          const cx = cv.getContext('2d');
          cx.fillStyle = '#141418';
          cx.fillRect(0, 0, W, H);
          const scale = Math.max(W / img.width, H / img.height);
          const dw = img.width * scale;
          const dh = img.height * scale;
          cx.drawImage(img, (W - dw) / 2, (H - dh) / 2, dw, dh);
          let out = cv.toDataURL('image/jpeg', 0.82);
          if (out.length > 190000) out = cv.toDataURL('image/jpeg', 0.65);
          if (out.length > 215000) {
            Utils.showToast('Banner image is too detailed to inline cleanly — try a simpler image or external URL.', true);
            input.value = '';
            return;
          }
          f.banner = out;
          input.value = '';
          this.renderRequestFormEditor();
          Utils.showToast('Banner cropped (4:1) — click Save Changes to apply');
        } catch (e) {
          Utils.showToast('Could not process that image', true);
          input.value = '';
        }
      };
      img.onerror = () => {
        Utils.showToast('Could not decode that image file', true);
        input.value = '';
      };
      img.src = raw;
    };
    reader.onerror = () => Utils.showToast('Could not read that file', true);
    reader.readAsDataURL(file);
  },

  copyRequestFormLink() {
    const f = (Store.runtime.rfDraft || [])[Store.runtime.rfActiveIdx];
    const id = f && f.id ? String(f.id).trim().toLowerCase() : '';
    if (!id || !/^[a-z0-9][a-z0-9_-]{0,31}$/.test(id) || id === 'all') {
      Utils.showToast('Enter a valid slug ID first (lowercase letters, numbers, "-" or "_")', true);
      return;
    }
    const url = `${location.origin}/?request=${encodeURIComponent(id)}`;
    const done = () => Utils.showToast('Copied: ' + url);
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(url).then(done).catch(() => {
        try { window.prompt('Copy form link:', url); } catch (e) {}
      });
    } else {
      try { window.prompt('Copy form link:', url); } catch (e) {}
    }
  },

  async saveRequestForms() {
    if (!Store.config.isAdmin) return;
    const drafts = Store.runtime.rfDraft || [];
    const payload = drafts.map(d => {
      const tagStr = d._tagsText != null ? String(d._tagsText) : (Array.isArray(d.tags) ? d.tags.join(',') : '');
      const tags = [];
      const seen = new Set();
      tagStr.split(/[,，\n]/).forEach(part => {
        const clean = part.replace(/\s+/g, ' ').trim().slice(0, 32);
        if (clean && !seen.has(clean) && tags.length < 24) {
          seen.add(clean);
          tags.push(clean);
        }
      });
      return {
        id: String(d.id || '').trim().toLowerCase(),
        title: String(d.title || '').trim(),
        subtitle: String(d.subtitle || '').trim(),
        banner: String(d.banner || '').trim(),
        accent: String(d.accent || '').trim(),
        rules: String(d.rules || ''),
        refLabel: String(d.refLabel || '').trim(),
        refUrl: String(d.refUrl || '').trim(),
        tagLabel: String(d.tagLabel || '').trim(),
        tags,
        minLengthSec: Math.max(0, Math.min(3600, Math.round(Number(d.minLengthSec) || 0))),
        enabled: d.enabled !== false
      };
    });

    const slugRe = /^[a-z0-9][a-z0-9_-]{0,31}$/;
    const seenIds = new Set();
    for (let i = 0; i < payload.length; i++) {
      const f = payload[i];
      if (!f.title) {
        Store.runtime.rfActiveIdx = i;
        this.renderRequestFormsModal();
        Utils.showToast(`Form #${i + 1} needs a title`, true);
        return;
      }
      if (!f.id || f.id === 'all' || !slugRe.test(f.id)) {
        Store.runtime.rfActiveIdx = i;
        this.renderRequestFormsModal();
        Utils.showToast(`Form "${f.title}" needs a valid ID (1-32 lowercase letters, numbers, "-" or "_")`, true);
        return;
      }
      if (seenIds.has(f.id)) {
        Store.runtime.rfActiveIdx = i;
        this.renderRequestFormsModal();
        Utils.showToast(`Duplicate form ID "${f.id}"`, true);
        return;
      }
      seenIds.add(f.id);
    }

    const btn = document.getElementById('btnSaveRequestForms');
    if (btn) { btn.disabled = true; btn.textContent = 'Saving...'; }
    try {
      const res = await App.call('apiSaveRequestForms', payload);
      Store.requestForms = (res && Array.isArray(res.forms)) ? res.forms : payload;
      if (res && res._t) UiSync._rfSeen = Number(res._t) || UiSync._rfSeen;
      this.syncMapperRequestVisibility();
      this.syncSettingsFormsSummary();
      if (Store.config.view === 'requests') View.renderRequestsBoard();
      this.closeModal('requestFormsModal');
      Utils.showToast(`Saved ${Store.requestForms.length} Special Request Form${Store.requestForms.length === 1 ? '' : 's'}`);
    } catch (e) {
      Utils.fail(e);
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = 'Save Changes'; }
    }
  },

  setInboxGroup(mode) {
    const m = (mode === 'status' || mode === 'bn' || mode === 'star') ? mode : 'newest';
    Store.runtime.inboxGroup = m;
    try { localStorage.setItem('inbox_group', m); } catch (e) {}
    View.renderInboxSidebar();
  },

  toggleInboxGroup(key) {
    const k = String(key || '');
    if (!k) return;
    if (!(Store.runtime.inboxCollapsed instanceof Set)) Store.runtime.inboxCollapsed = new Set();
    if (Store.runtime.inboxCollapsed.has(k)) Store.runtime.inboxCollapsed.delete(k);
    else Store.runtime.inboxCollapsed.add(k);
    View.renderInboxSidebar();
  },

  async loadPendingRequests(manual) {
    if (!Store.config.isAdmin) return;
    try {
      const rows = await App.call('apiListRequests');
      Store.runtime.pendingRequests = Array.isArray(rows) ? rows : [];
      Store.runtime.pendingCount = Store.runtime.pendingRequests.length;
      Store.runtime.pendingLoaded = true;
      View.updatePendingBadge();
      if (Store.config.view === 'requests') View.renderRequestsBoard();
      if (manual) Utils.showToast('Pending requests refreshed');
    } catch (e) {
      Utils.fail(e);
    }
  },

  async acceptRequest(id) {
    if (!Store.config.isAdmin) return;
    const cid = String(id);
    const cardEl = document.querySelector(`.req-card[data-id="${CSS.escape(cid)}"]`);
    if (cardEl) cardEl.querySelectorAll('button').forEach(b => { b.disabled = true; });
    try {
      await App.call('apiAcceptRequest', cid);
      Store.runtime.pendingRequests = (Store.runtime.pendingRequests || []).filter(c => String(c.id) !== cid);
      Store.runtime.pendingCount = Store.runtime.pendingRequests.length;
      View.updatePendingBadge();
      await View.reloadCards();
      if (Store.config.view === 'requests') View.renderRequestsBoard();
      Utils.showToast('Accepted into Inbox');
    } catch (e) {
      Utils.fail(e);
      if (cardEl) cardEl.querySelectorAll('button').forEach(b => { b.disabled = false; });
    }
  },

  async rejectRequest(id) {
    if (!Store.config.isAdmin) return;
    const cid = String(id);
    const cardEl = document.querySelector(`.req-card[data-id="${CSS.escape(cid)}"]`);
    if (cardEl) cardEl.querySelectorAll('button').forEach(b => { b.disabled = true; });
    try {
      await App.call('apiRejectRequest', cid);
      Store.runtime.pendingRequests = (Store.runtime.pendingRequests || []).filter(c => String(c.id) !== cid);
      Store.runtime.pendingCount = Store.runtime.pendingRequests.length;
      View.updatePendingBadge();
      if (Store.config.view === 'requests') View.renderRequestsBoard();
      Utils.showToast('Rejected and moved to Trash');
    } catch (e) {
      Utils.fail(e);
      if (cardEl) cardEl.querySelectorAll('button').forEach(b => { b.disabled = false; });
    }
  }
};

// ---------------------------------------------------------------- 5. DragDrop（纯 Pointer Events + 高亮插入指示）
const DragDrop = {
  _state: null,
  _indicatorEl: null,
  _suppressClickUntil: 0,
  _touchBound: false,
  TOUCH_HOLD_MS: 300,
  TOUCH_SLOP: 8,
  INBOX_EDGE_X: 34,
  INBOX_OPEN_MS: 350,
  FOLD_OPEN_MS: 400,

  ensureTouchGuard() {
    if (this._touchBound) return;
    this._touchBound = true;
    window.addEventListener('touchmove', (ev) => {
      const s = DragDrop._state;
      if (!s || !s.isTouch) return;
      if (s.started) ev.preventDefault();
    }, { passive: false });
  },

  shouldSuppressClick() {
    return Date.now() < this._suppressClickUntil;
  },

  ensureIndicator() {
    if (!this._indicatorEl || !this._indicatorEl.isConnected) {
      let el = document.getElementById('cardDropIndicator');
      if (!el) {
        el = document.createElement('div');
        el.id = 'cardDropIndicator';
        el.className = 'card-drop-indicator';
        el.hidden = true;
        el.setAttribute('aria-hidden', 'true');
        document.body.appendChild(el);
      }
      this._indicatorEl = el;
    }
    return this._indicatorEl;
  },

  hideIndicator() {
    const ind = this._indicatorEl || document.getElementById('cardDropIndicator');
    if (ind) ind.hidden = true;
  },

  clearAllHighlights() {
    document.querySelectorAll('.column-content.drag-over').forEach(c => c.classList.remove('drag-over', 'drag-over-empty'));
    document.querySelectorAll('.column.win.drag-over-win, .inbox-drop-wrap.drag-over-win').forEach(w => w.classList.remove('drag-over-win'));
    this.hideIndicator();
  },

  _copyProps(src, dst, props) {
    const cs = getComputedStyle(src);
    props.forEach(p => { dst.style[p] = cs[p]; });
  },

  _snapshotCardVisuals(srcCard, dstCard) {
    this._copyProps(srcCard, dstCard, [
      'boxSizing', 'background', 'borderColor', 'borderWidth', 'borderStyle',
      'borderRadius', 'display', 'flexDirection', 'gap', 'overflow'
    ]);
    dstCard.style.width = '100%';
    dstCard.style.height = '100%';

    const copyChild = (sel, props) => {
      const a = srcCard.querySelector(sel);
      const b = dstCard.querySelector(sel);
      if (a && b) this._copyProps(a, b, props);
    };
    copyChild('.card-bg-layer', ['height', 'flex', 'border', 'borderRadius', 'backgroundColor', 'backgroundImage', 'overflow']);
    copyChild('.diff-bar-container', ['display', 'top', 'left', 'right', 'height']);
    copyChild('.card-content', ['display', 'position', 'flex', 'padding', 'background', 'gap']);
    copyChild('.card-title', ['fontSize', 'lineHeight', 'color', 'textAlign']);
    copyChild('.card-host', ['display', 'fontSize', 'color']);
    copyChild('.card-footer-actions', ['display', 'gap']);
    copyChild('.bn-pill.second-bn', ['display', 'background', 'borderColor', 'color', 'fontSize', 'padding']);
    copyChild('.bn-pill.status-tag', ['fontSize', 'padding']);
    copyChild('.card-actions', ['display']);
  },

  onPointerDown(e) {
    if (!Store.config.isAdmin || Store.runtime.selectMode) return;
    if (!e) return;
    const isTouch = e.pointerType === 'touch';
    if (isTouch) {
      if (!e.isPrimary) return;
    } else {
      if (e.button !== 0) return;
      if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    }
    if (e.target && e.target.closest('button, a, input, select, textarea, .status-tag, .bn-pill, .card-ctx-menu, .card-actions')) return;

    const cardEl = e.currentTarget;
    if (!cardEl || !cardEl.classList.contains('card')) return;

    if (DragDrop._state) DragDrop.finish(false);

    const originContainer = cardEl.closest('.column-content');
    if (!originContainer) return;
    const cardId = String(cardEl.dataset.id || cardEl.id.replace('card-', ''));
    if (!cardId) return;

    let nextSiblingCard = cardEl.nextElementSibling;
    while (nextSiblingCard && !nextSiblingCard.classList.contains('card')) {
      nextSiblingCard = nextSiblingCard.nextElementSibling;
    }
    const origNextCardId = nextSiblingCard ? String(nextSiblingCard.dataset.id || nextSiblingCard.id.replace('card-', '')) : null;

    const rect = cardEl.getBoundingClientRect();
    const s = {
      cardEl,
      cardId,
      originContainer,
      originColId: String(originContainer.dataset.colid || ''),
      origNextCardId,
      isTouch,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      lastX: e.clientX,
      lastY: e.clientY,
      offsetX: e.clientX - rect.left,
      offsetY: e.clientY - rect.top,
      origW: Math.round(rect.width),
      origH: Math.round(rect.height),
      started: false,
      holdTimer: 0,
      inboxOpenTimer: 0,
      autoOpenedDrawer: false,
      autoClosedDrawer: false,
      drawerTransitionTimer: 0,
      foldHoverWin: null,
      foldHoverTimer: 0,
      tempUnfolded: new Set(),
      ghostWrap: null,
      targetContainer: null,
      nextCardEl: null,
      scrollRaf: 0
    };
    DragDrop._state = s;

    window.addEventListener('pointermove', DragDrop.onPointerMove);
    window.addEventListener('pointerup', DragDrop.onPointerUp);
    window.addEventListener('pointercancel', DragDrop.onPointerCancel);
    window.addEventListener('blur', DragDrop.onWindowBlur);
    window.addEventListener('keydown', DragDrop.onKeyDown, true);

    if (isTouch) {
      DragDrop.ensureTouchGuard();
      window.addEventListener('contextmenu', DragDrop.onContextMenu, true);
      cardEl.classList.add('card-touch-pressing');
      s.holdTimer = setTimeout(() => {
        s.holdTimer = 0;
        if (DragDrop._state !== s || s.started || !s.cardEl.isConnected) return;
        s.cardEl.classList.remove('card-touch-pressing');
        try { window.getSelection().removeAllRanges(); } catch (err) {}
        try { if (navigator.vibrate) navigator.vibrate(10); } catch (err) {}
        DragDrop._startDrag(s, { clientX: s.lastX, clientY: s.lastY });
        DragDrop._handleMobileDrawerEdge(s, s.lastX, s.lastY);
        DragDrop.updateTarget(s.lastX, s.lastY);
      }, DragDrop.TOUCH_HOLD_MS);
    }
  },

  onContextMenu(e) {
    if (DragDrop._state && DragDrop._state.isTouch) {
      e.preventDefault();
      e.stopPropagation();
    }
  },

  _startDrag(s, e) {
    s.started = true;
    if (typeof Actions !== 'undefined') {
      if (typeof Actions.hidePeek === 'function') Actions.hidePeek();
      if (typeof Actions.closeAllMenus === 'function') Actions.closeAllMenus();
    }
    try { window.getSelection().removeAllRanges(); } catch (err) {}

    const wrap = document.createElement('div');
    wrap.className = 'card-drag-ghost-wrap';
    wrap.style.width = s.origW + 'px';
    wrap.style.height = s.origH + 'px';

    const ghost = s.cardEl.cloneNode(true);
    ghost.removeAttribute('id');
    ghost.querySelectorAll('[id]').forEach(node => node.removeAttribute('id'));
    ghost.querySelectorAll('.card-ctx-menu, .card-details-overlay').forEach(node => node.remove());
    this._snapshotCardVisuals(s.cardEl, ghost);
    ghost.className = 'card card-drag-ghost';
    wrap.appendChild(ghost);
    document.body.appendChild(wrap);
    s.ghostWrap = wrap;

    this._positionGhost(s, e.clientX, e.clientY);
    s.cardEl.classList.remove('card-touch-pressing');
    s.cardEl.classList.add('card-drag-origin');
    document.body.classList.add('card-dragging');
    if (s.isTouch && window.matchMedia('(max-width: 520px)').matches) {
      const sb = document.getElementById('sidebar');
      document.body.classList.toggle('mobile-inbox-edge-ready', !!(sb && sb.classList.contains('collapsed')));
    }
    this.ensureIndicator();
    this._startAutoScroll();
  },

  _positionGhost(s, cx, cy) {
    if (!s || !s.ghostWrap) return;
    const liftY = s.isTouch ? 16 : 0;
    const x = Math.round(cx - s.offsetX);
    const y = Math.round(cy - s.offsetY - liftY);
    s.ghostWrap.style.transform = `translate3d(${x}px, ${y}px, 0)`;
  },

  onPointerMove(e) {
    const s = DragDrop._state;
    if (!s) return;
    if (s.isTouch && e.pointerId !== s.pointerId) return;
    s.lastX = e.clientX;
    s.lastY = e.clientY;

    if (!s.started) {
      const dist = Math.hypot(e.clientX - s.startX, e.clientY - s.startY);
      if (s.isTouch) {
        if (dist > DragDrop.TOUCH_SLOP) DragDrop.finish(false);
        return;
      }
      if (dist < 6) return;
      DragDrop._startDrag(s, e);
    } else {
      DragDrop._positionGhost(s, e.clientX, e.clientY);
    }
    DragDrop._handleMobileDrawerEdge(s, e.clientX, e.clientY);
    DragDrop.updateTarget(e.clientX, e.clientY);
  },

  _handleMobileDrawerEdge(s, x, y) {
    if (!s || !s.started || !s.isTouch) return;
    if (!window.matchMedia('(max-width: 520px)').matches) return;
    const sidebar = document.getElementById('sidebar');
    if (!sidebar) return;

    const collapsed = sidebar.classList.contains('collapsed');
    document.body.classList.toggle('mobile-inbox-edge-ready', collapsed);

    if (!collapsed) {
      if (s.inboxOpenTimer) { clearTimeout(s.inboxOpenTimer); s.inboxOpenTimer = 0; }
      document.body.classList.remove('mobile-inbox-edge-armed');
      const sbRect = sidebar.getBoundingClientRect();
      if (!s.drawerTransitionTimer && sbRect.width > 160 && x > sbRect.right + 8) {
        Actions.applySidebar(true, false);
        s.autoClosedDrawer = true;
        document.body.classList.add('mobile-inbox-edge-ready');
        s.drawerTransitionTimer = setTimeout(() => {
          s.drawerTransitionTimer = 0;
          if (DragDrop._state === s && s.started) DragDrop.updateTarget(s.lastX, s.lastY);
        }, 230);
      }
      return;
    }

    const hdr = document.querySelector('.main-content > header');
    const minY = hdr ? hdr.getBoundingClientRect().bottom : 56;
    if (x <= DragDrop.INBOX_EDGE_X && y >= minY) {
      document.body.classList.add('mobile-inbox-edge-armed');
      if (!s.inboxOpenTimer) {
        s.inboxOpenTimer = setTimeout(() => {
          s.inboxOpenTimer = 0;
          if (DragDrop._state !== s || !s.started || !sidebar.classList.contains('collapsed')) return;
          document.body.classList.remove('mobile-inbox-edge-armed', 'mobile-inbox-edge-ready');
          Actions.applySidebar(false, false);
          s.autoOpenedDrawer = true;
          try { if (navigator.vibrate) navigator.vibrate(8); } catch (err) {}
          if (s.drawerTransitionTimer) clearTimeout(s.drawerTransitionTimer);
          s.drawerTransitionTimer = setTimeout(() => {
            s.drawerTransitionTimer = 0;
            if (DragDrop._state === s && s.started) DragDrop.updateTarget(s.lastX, s.lastY);
          }, 230);
        }, DragDrop.INBOX_OPEN_MS);
      }
    } else {
      if (s.inboxOpenTimer) { clearTimeout(s.inboxOpenTimer); s.inboxOpenTimer = 0; }
      document.body.classList.remove('mobile-inbox-edge-armed');
    }
  },

  findDropContainer(x, y) {
    const hits = document.elementsFromPoint(x, y);
    for (let i = 0; i < hits.length; i++) {
      const el = hits[i];
      if (!el || el === document.body || el === document.documentElement) continue;
      if (el.classList && el.classList.contains('column-content')) {
        const win = el.closest('.column');
        if (win && win.classList.contains('folded')) return null;
        return el;
      }
      if (el.classList && el.classList.contains('win-body')) {
        const win = el.closest('.column');
        if (win && win.classList.contains('folded')) return null;
        const content = el.querySelector(':scope > .column-content');
        if (content) return content;
      }
      if (el.classList && el.classList.contains('inbox-drop-wrap')) {
        const content = el.querySelector(':scope > .column-content');
        if (content) return content;
      }
      if (el.classList && el.classList.contains('inbox-container')) {
        const inboxCol = el.querySelector('#col-Inbox');
        if (inboxCol && y >= inboxCol.getBoundingClientRect().top - 8) return inboxCol;
        return null;
      }
      if (
        el.tagName === 'HEADER' ||
        (el.classList && (
          el.classList.contains('column') ||
          el.classList.contains('stats-win') ||
          el.classList.contains('modal-overlay') ||
          el.classList.contains('bulk-bar') ||
          el.classList.contains('popover-menu') ||
          el.classList.contains('sidebar-scrim') ||
          el.classList.contains('sidebar-header') ||
          el.classList.contains('inbox-title') ||
          el.classList.contains('settings-area')
        ))
      ) {
        return null;
      }
    }
    return null;
  },

  _findFoldedWindow(x, y) {
    const hits = document.elementsFromPoint(x, y);
    for (let i = 0; i < hits.length; i++) {
      const el = hits[i];
      if (!el || el === document.body || el === document.documentElement) continue;
      if (el.classList && el.classList.contains('column') && el.classList.contains('win')) {
        return el.classList.contains('folded') ? el : null;
      }
      if (
        el.tagName === 'HEADER' ||
        (el.classList && (
          el.classList.contains('sidebar') ||
          el.classList.contains('sidebar-scrim') ||
          el.classList.contains('modal-overlay') ||
          el.classList.contains('stats-win') ||
          el.classList.contains('bulk-bar') ||
          el.classList.contains('popover-menu')
        ))
      ) {
        return null;
      }
    }
    return null;
  },

  _handleFoldedHover(s, x, y) {
    const foldedWin = this._findFoldedWindow(x, y);
    if (foldedWin === s.foldHoverWin) return;
    if (s.foldHoverTimer) { clearTimeout(s.foldHoverTimer); s.foldHoverTimer = 0; }
    if (s.foldHoverWin) s.foldHoverWin.classList.remove('drag-fold-hover');
    s.foldHoverWin = foldedWin;
    if (!foldedWin) return;

    foldedWin.classList.add('drag-fold-hover');
    s.foldHoverTimer = setTimeout(() => {
      s.foldHoverTimer = 0;
      if (DragDrop._state !== s || !s.started || !foldedWin.isConnected || !foldedWin.classList.contains('folded')) return;
      foldedWin.classList.remove('drag-fold-hover', 'folded');
      const foldBtn = foldedWin.querySelector('.win-fold');
      if (foldBtn) foldBtn.setAttribute('aria-expanded', 'true');
      s.tempUnfolded.add(foldedWin);
      s.foldHoverWin = null;
      try { if (navigator.vibrate) navigator.vibrate(8); } catch (err) {}
      DragDrop.updateTarget(s.lastX, s.lastY);
    }, DragDrop.FOLD_OPEN_MS);
  },

  updateTarget(x, y) {
    const s = this._state;
    if (!s || !s.started) return;

    const target = this.findDropContainer(x, y);
    const targetWin = target ? target.closest('.column.win, .inbox-drop-wrap') : null;
    document.querySelectorAll('.column-content.drag-over').forEach(c => {
      if (c !== target) c.classList.remove('drag-over', 'drag-over-empty');
    });
    document.querySelectorAll('.column.win.drag-over-win, .inbox-drop-wrap.drag-over-win').forEach(w => {
      if (w !== targetWin) w.classList.remove('drag-over-win');
    });

    if (!target) {
      s.targetContainer = null;
      s.nextCardEl = null;
      this.hideIndicator();
      this._handleFoldedHover(s, x, y);
      return;
    }

    if (s.foldHoverTimer) { clearTimeout(s.foldHoverTimer); s.foldHoverTimer = 0; }
    if (s.foldHoverWin) { s.foldHoverWin.classList.remove('drag-fold-hover'); s.foldHoverWin = null; }

    target.classList.add('drag-over');
    if (targetWin) targetWin.classList.add('drag-over-win');

    const slot = this.computeDropSlot(target, x, y);
    target.classList.toggle('drag-over-empty', slot.orient === 'empty');
    s.targetContainer = target;
    s.nextCardEl = slot.nextCardEl;
    if (slot.hidden || slot.orient === 'empty') {
      this.hideIndicator();
      return;
    }

    const ind = this.ensureIndicator();
    ind.dataset.orient = slot.orient;
    ind.dataset.zone = target.id === 'col-Inbox' ? 'inbox' : 'board';
    ind.style.left = Math.round(slot.left) + 'px';
    ind.style.top = Math.round(slot.top) + 'px';
    ind.style.width = Math.max(4, Math.round(slot.width)) + 'px';
    ind.style.height = Math.max(4, Math.round(slot.height)) + 'px';
    ind.hidden = false;
  },

  computeDropSlot(container, x, y) {
    const cRect = container.getBoundingClientRect();
    const cards = [...container.querySelectorAll('.card:not(.card-drag-origin)')]
      .filter(c => !c.hidden && c.offsetParent !== null);

    if (!cards.length) {
      return { nextCardEl: null, orient: 'empty', hidden: true };
    }

    const wb = container.closest('.win-body');
    const idw = !wb ? container.closest('.inbox-drop-wrap') : null;
    let frameInner;
    if (wb) {
      const wbRect = wb.getBoundingClientRect();
      frameInner = {
        left: wbRect.left + 5,
        right: wbRect.right - 5,
        top: wbRect.top + 5,
        bottom: wbRect.bottom - 5
      };
    } else if (idw) {
      const idwRect = idw.getBoundingClientRect();
      frameInner = {
        left: idwRect.left + 3,
        right: idwRect.right - 3,
        top: idwRect.top + 3,
        bottom: idwRect.bottom - 3
      };
    } else {
      frameInner = {
        left: cRect.left + 4,
        right: cRect.right - 4,
        top: cRect.top + 4,
        bottom: cRect.bottom - 4
      };
    }

    const cs = getComputedStyle(container);
    const isGrid = cs.display === 'grid' && cs.gridTemplateColumns.trim().split(/\s+/).length > 1;

    if (!isGrid) {
      const IND_H = 9;
      const OUTSET = 7;
      const boxes = cards.map(el => ({ el, box: el.getBoundingClientRect() }));
      const visItem = boxes.find(b => b.box.bottom > cRect.top && b.box.top < cRect.bottom) || boxes[0];
      const refBox = visItem.box;
      const indLeft = Math.max(frameInner.left, refBox.left - OUTSET);
      const indRight = Math.min(frameInner.right, refBox.right + OUTSET);
      const clampTop = (centerY) => Math.max(frameInner.top, Math.min(frameInner.bottom - IND_H, centerY - IND_H / 2));

      let idx = boxes.findIndex(item => y < item.box.top + item.box.height / 2);
      if (idx === -1) {
        const last = boxes[boxes.length - 1].box;
        return {
          nextCardEl: null,
          orient: 'h',
          left: indLeft,
          top: clampTop(last.bottom + 4.5),
          width: Math.max(24, indRight - indLeft),
          height: IND_H
        };
      }
      const next = boxes[idx];
      const prev = idx > 0 ? boxes[idx - 1].box : null;
      const gapCenterY = prev ? (prev.bottom + next.box.top) / 2 : (next.box.top - 4.5);
      return {
        nextCardEl: next.el,
        orient: 'h',
        left: indLeft,
        top: clampTop(gapCenterY),
        width: Math.max(24, indRight - indLeft),
        height: IND_H
      };
    }

    // 多列网格（size-m / size-s）：按视觉行分组，对齐卡片边与列间空隙
    const IND_W = 5;
    const colWin = container.closest('.column');
    const isSmall = !!(colWin && colWin.classList.contains('size-s'));
    const getVisualBox = (el, fallbackBox) => {
      if (isSmall) {
        const cover = el.querySelector('.card-bg-layer');
        if (cover) {
          const r = cover.getBoundingClientRect();
          if (r.width > 0 && r.height > 0) return r;
        }
      }
      return fallbackBox;
    };
    const spanV = (vBox) => {
      const top = Math.max(frameInner.top, vBox.top - 2);
      const bottom = Math.min(frameInner.bottom, vBox.bottom + 2);
      return { top, height: Math.max(20, bottom - top) };
    };
    const clampLeft = (val) => Math.max(frameInner.left, Math.min(frameInner.right - IND_W, val));

    const rows = [];
    for (const el of cards) {
      const box = el.getBoundingClientRect();
      let row = rows.find(r => Math.abs(box.top - r.top) <= 14);
      if (!row) {
        row = { top: box.top, bottom: box.bottom, items: [] };
        rows.push(row);
      } else {
        row.bottom = Math.max(row.bottom, box.bottom);
      }
      row.items.push({ el, box });
    }
    rows.sort((a, b) => a.top - b.top);
    rows.forEach(r => r.items.sort((a, b) => a.box.left - b.box.left));

    const lastRow = rows[rows.length - 1];
    if (y > lastRow.bottom + 8) {
      const lastItem = lastRow.items[lastRow.items.length - 1];
      const vSpan = spanV(getVisualBox(lastItem.el, lastItem.box));
      return {
        nextCardEl: null,
        orient: 'v',
        left: clampLeft(lastItem.box.right + 0.5),
        top: vSpan.top,
        width: IND_W,
        height: vSpan.height
      };
    }

    let rIdx = rows.findIndex(r => y <= r.bottom + 8);
    if (rIdx === -1) rIdx = rows.length - 1;
    const row = rows[rIdx];
    const colIdx = row.items.findIndex(item => x < item.box.left + item.box.width / 2);

    if (colIdx !== -1) {
      const target = row.items[colIdx];
      const prev = colIdx > 0 ? row.items[colIdx - 1] : null;
      const vSpan = spanV(getVisualBox(target.el, target.box));
      const rawLeft = prev
        ? (prev.box.right + target.box.left) / 2 - IND_W / 2
        : (target.box.left - IND_W - 0.5);
      return {
        nextCardEl: target.el,
        orient: 'v',
        left: clampLeft(rawLeft),
        top: vSpan.top,
        width: IND_W,
        height: vSpan.height
      };
    }

    const lastInRow = row.items[row.items.length - 1];
    const nextRowFirst = rows[rIdx + 1] ? rows[rIdx + 1].items[0].el : null;
    const vSpan = spanV(getVisualBox(lastInRow.el, lastInRow.box));
    return {
      nextCardEl: nextRowFirst,
      orient: 'v',
      left: clampLeft(lastInRow.box.right + 0.5),
      top: vSpan.top,
      width: IND_W,
      height: vSpan.height
    };
  },

  _startAutoScroll() {
    let lastTs = 0;
    const canScroll = (el) => {
      if (!el || el.scrollHeight <= el.clientHeight + 2) return false;
      const oy = getComputedStyle(el).overflowY;
      return oy === 'auto' || oy === 'scroll';
    };
    const pickScroller = (s) => {
      const target = s.targetContainer;
      if (canScroll(target)) return target;
      if (target && target.id === 'col-Inbox') {
        const ib = target.closest('.inbox-container');
        if (canScroll(ib)) return ib;
      }
      const mobileDrawerOpen = window.matchMedia('(max-width: 520px)').matches &&
        !(document.getElementById('sidebar') && document.getElementById('sidebar').classList.contains('collapsed'));
      if (!mobileDrawerOpen) {
        const board = document.getElementById('board');
        if (canScroll(board)) return board;
      }
      return null;
    };
    const tick = (ts) => {
      const s = DragDrop._state;
      if (!s || !s.started) return;
      if (!lastTs) lastTs = ts - 16;
      const dt = Math.min(48, Math.max(8, ts - lastTs));
      lastTs = ts;

      const scroller = pickScroller(s);
      if (scroller) {
        const rect = scroller.getBoundingClientRect();
        const topBound = Math.max(rect.top, 0);
        const botBound = Math.min(rect.bottom, window.innerHeight);
        const zone = s.isTouch ? 64 : 34;
        const maxSpeed = s.isTouch ? 14 : 10;
        let speed = 0;
        if (s.lastY < topBound + zone) {
          speed = -maxSpeed * Math.min(1, (topBound + zone - s.lastY) / zone);
        } else if (s.lastY > botBound - zone) {
          speed = maxSpeed * Math.min(1, (s.lastY - (botBound - zone)) / zone);
        }
        const dy = speed ? Math.round(speed * dt / 16.7) : 0;
        if (dy !== 0) {
          const prev = scroller.scrollTop;
          scroller.scrollTop += dy;
          if (scroller.scrollTop !== prev) {
            DragDrop.updateTarget(s.lastX, s.lastY);
          }
        }
      }
      s.scrollRaf = requestAnimationFrame(tick);
    };
    if (this._state) this._state.scrollRaf = requestAnimationFrame(tick);
  },

  onPointerUp(e) {
    const s = DragDrop._state;
    if (!s) return;
    if (s.isTouch) {
      if (!e || e.pointerId !== s.pointerId) return;
    } else if (!e || e.button !== 0) {
      DragDrop.finish(false);
      return;
    }
    if (s.started) {
      DragDrop._handleMobileDrawerEdge(s, e.clientX, e.clientY);
      DragDrop.updateTarget(e.clientX, e.clientY);
    }
    DragDrop.finish(true);
  },

  onPointerCancel(e) {
    const s = DragDrop._state;
    if (s && (!s.isTouch || !e || e.pointerId === s.pointerId)) {
      DragDrop.finish(false);
    }
  },

  onWindowBlur() {
    DragDrop.finish(false);
  },

  onKeyDown(e) {
    if (e && e.key === 'Escape' && DragDrop._state) {
      e.preventDefault();
      e.stopPropagation();
      DragDrop.finish(false);
    }
  },

  async finish(commit) {
    const s = this._state;
    if (!s) return;
    this._state = null;

    if (s.holdTimer) clearTimeout(s.holdTimer);
    if (s.inboxOpenTimer) clearTimeout(s.inboxOpenTimer);
    if (s.drawerTransitionTimer) clearTimeout(s.drawerTransitionTimer);
    if (s.foldHoverTimer) clearTimeout(s.foldHoverTimer);

    window.removeEventListener('pointermove', DragDrop.onPointerMove);
    window.removeEventListener('pointerup', DragDrop.onPointerUp);
    window.removeEventListener('pointercancel', DragDrop.onPointerCancel);
    window.removeEventListener('blur', DragDrop.onWindowBlur);
    window.removeEventListener('keydown', DragDrop.onKeyDown, true);
    window.removeEventListener('contextmenu', DragDrop.onContextMenu, true);

    if (s.scrollRaf) cancelAnimationFrame(s.scrollRaf);
    if (s.ghostWrap && s.ghostWrap.parentNode) s.ghostWrap.remove();
    if (s.foldHoverWin) s.foldHoverWin.classList.remove('drag-fold-hover');
    document.body.classList.remove('card-dragging', 'mobile-inbox-edge-ready', 'mobile-inbox-edge-armed');
    this.clearAllHighlights();
    if (s.cardEl) s.cardEl.classList.remove('card-drag-origin', 'card-touch-pressing');

    const droppedWin = (commit && s.started && s.targetContainer) ? s.targetContainer.closest('.column.win') : null;
    if (s.tempUnfolded && s.tempUnfolded.size) {
      s.tempUnfolded.forEach(win => {
        if (!win || !win.isConnected) return;
        const foldBtn = win.querySelector('.win-fold');
        if (win === droppedWin) {
          if (foldBtn) {
            foldBtn.setAttribute('aria-expanded', 'true');
            foldBtn.setAttribute('aria-label', 'Collapse window');
            foldBtn.title = 'Collapse window';
          }
          if (Windows.flowMode()) Windows.setFold(win.dataset.colid, false);
          else Windows.setDeskFold(win.dataset.colid, false);
        } else {
          win.classList.add('folded');
          if (foldBtn) {
            foldBtn.setAttribute('aria-expanded', 'false');
            foldBtn.setAttribute('aria-label', 'Expand window');
            foldBtn.title = 'Expand window';
          }
        }
      });
    }

    if (s.autoOpenedDrawer) {
      const targetCol = (commit && s.started && s.targetContainer) ? String(s.targetContainer.dataset.colid || '') : '';
      if (targetCol !== 'Inbox') Actions.applySidebar(true, false);
    }

    if (s.started) {
      this._suppressClickUntil = Date.now() + (s.isTouch ? 360 : 260);
    }

    if (!commit || !s.started || !s.targetContainer) return;

    const targetColId = String(s.targetContainer.dataset.colid || '');
    if (!targetColId) return;

    const isGroupedInbox = (targetColId === 'Inbox' && Store.runtime.inboxGroup !== 'newest');
    if (isGroupedInbox && s.originColId === 'Inbox') return;

    const nextEl = (!isGroupedInbox && s.nextCardEl && s.nextCardEl.parentNode === s.targetContainer)
      ? s.nextCardEl : null;
    const nextCardId = nextEl
      ? String(nextEl.dataset.id || nextEl.id.replace('card-', ''))
      : null;

    if (targetColId === s.originColId && !isGroupedInbox && nextCardId === s.origNextCardId) {
      return;
    }

    if (nextEl) s.targetContainer.insertBefore(s.cardEl, nextEl);
    else s.targetContainer.appendChild(s.cardEl);

    const cardData = Store.cards.find(c => String(c.id) === s.cardId);
    if (cardData) cardData.category = targetColId;

    if (targetColId === 'Inbox' || s.originColId === 'Inbox') {
      View.renderInboxSidebar();
    }

    const flashEl = document.getElementById('card-' + s.cardId);
    if (flashEl) {
      flashEl.classList.remove('just-dropped');
      void flashEl.offsetWidth;
      flashEl.classList.add('just-dropped');
      setTimeout(() => flashEl.classList.remove('just-dropped'), 520);
    }
    View.updateUIStats();

    try {
      const res = await App.call('apiReorderCard', s.cardId, targetColId, nextCardId);
      if (res && res.order) {
        const byId = new Map(Store.cards.map(c => [String(c.id), c]));
        const ordered = res.order.map(id => byId.get(id)).filter(Boolean);
        if (ordered.length === Store.cards.length) Store.cards = ordered;
      }
    } catch (err) {
      Utils.fail(err);
      await View.reloadCards();
    }
  }
};

// ---------------------------------------------------------------- 6. API / Auth
const API = {
  async checkAuthStatus() {
    try {
      const user = await App.call('apiGetLinkedUser');
      View.applyLinkedUser(user);
      // 弹窗登录成功并关闭后：会话已建立，但页面的权限徽章是首屏读的，
      // 这里检测到「刚拿到账号但还不是管理员」就直接刷新一次，省掉手动 F5。
      if (!Store.config.isAdmin && user && user.username) {
        location.reload();
        return;
      }
    } catch (e) {
      Utils.fail(e);
    }
  },

  async handleOsuAuth() {
    try {
      const url = await App.call('apiGetAuthUrl');
      const popup = window.open(url, 'OsuAuth', 'width=600,height=700');
      const timer = setInterval(() => {
        if (!popup || popup.closed) {
          clearInterval(timer);
          API.checkAuthStatus();
        }
      }, 1000);
    } catch (e) {
      Utils.fail(e);
    }
  },

  async handleUnlink() {
    if (!(await Utils.confirmDialog({ title: 'Disconnect', message: 'Disconnect your osu! account from this browser?', confirmText: 'Disconnect' }))) return;
    try {
      await fetch('/api/osu/logout', { method: 'GET', credentials: 'same-origin' });
      location.reload();
    } catch (e) {
      Utils.fail(e);
    }
  },

  async handleHistoryImport() {
    const btn = document.getElementById('btnStartImport');
    const logBox = document.getElementById('importLog');

    btn.disabled = true;
    btn.innerText = 'Scanning & Importing...';
    logBox.style.display = 'block';
    logBox.innerHTML = '<div>Connecting to osu! API & importing…</div>';

    const log = (msg, color) => {
      const d = document.createElement('div');
      d.style.cssText = `color:${color || '#ccc'};margin-top:2px;`;
      d.textContent = msg;
      logBox.appendChild(d);
      logBox.scrollTop = logBox.scrollHeight;
    };

    try {
      const result = await App.call('apiScanAndImport');
      if (result && result.success) {
        log('Found total: ' + result.total, '#12b76a');
        log('Newly imported: ' + result.added, '#12b76a');
        if (result.skipped) log('Skipped existing: ' + result.skipped, '#81858c');
        if (result.added > 0) {
          log('Refreshing board…');
          await View.reloadCards();
          log('Done.', '#12b76a');
        } else {
          log('No new maps to import.', '#81858c');
        }
        btn.innerText = 'Scan Again';
      } else {
        log('Error: ' + ((result && result.message) || 'unknown'), '#d92d20');
        btn.innerText = 'Start Scan';
      }
    } catch (e) {
      log('System error: ' + ((e && (e.message || e)) || 'unknown'), '#d92d20');
      btn.innerText = 'Start Scan';
    } finally {
      btn.disabled = false;
    }
  }
};

// ---------------------------------------------------------------- 7. 启动
window.addEventListener('load', () => View.init());

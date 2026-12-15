// ---------------------------------------------------------------- 3. View
const View = {
  init() {
    Store.config.sidebarCollapsed = localStorage.getItem('sidebar_collapsed') === 'true';
    // 窄屏下侧栏是浮层，默认收起（不写 localStorage，免得影响桌面端）
    const narrow = window.matchMedia('(max-width: 520px)').matches;
    if (narrow) Actions.applySidebar(true, false);
    else if (Store.config.sidebarCollapsed) Actions.applySidebar(true, false);

    const savedView = localStorage.getItem('board_view');
    if (savedView === 'list' || savedView === 'grid') Store.config.view = savedView;

    // 风格 / 主题 / 强调色：head 里的内联脚本已经设过一遍，这里再兜一次底
    Theme.applyStyle(Theme.style());
    document.documentElement.dataset.theme = Theme.resolve();
    document.documentElement.dataset.accent = Theme.accent();

    this.injectStyles();
    this.bindEvents();
    this.bindViewport();
    this.setupReorder();
    this.boot();
  },

  /** 多选模式需要的行为样式（视觉部分在 Styles.html 里） */
  injectStyles() {
    if (document.getElementById('bnlogExtraStyles')) return;
    const st = document.createElement('style');
    st.id = 'bnlogExtraStyles';
    st.textContent = [
      'body.select-mode .card .card-actions { visibility: hidden; }',
      'body.select-mode .card-ctx-menu { display: none !important; }',
      '.bulk-bar { position: fixed; left: 50%; bottom: 18px; transform: translateX(-50%); }'
    ].join('\n');
    document.head.appendChild(st);
  },

  /** 多选按钮注入到 header（index.html 不用改） */
  injectAdminToolbar() {
    if (!Store.config.isAdmin) return;
    if (document.getElementById('selectModeBtn')) return;
    const header = document.querySelector('header');
    if (!header) return;

    const btn = document.createElement('button');
    btn.id = 'selectModeBtn';
    btn.className = 'btn-icon admin-only';
    btn.title = 'Select mode (or Ctrl / Shift + click cards)';
    btn.innerHTML = Ico('checkSquare', 16);
    btn.onclick = () => Actions.setSelectMode(!Store.runtime.selectMode);

    const toggles = header.querySelector('.view-toggles');
    if (toggles) header.insertBefore(btn, toggles);
    else header.appendChild(btn);
  },

  bindEvents() {
    const urlInput = document.getElementById('urlInput');
    if (urlInput) {
      urlInput.addEventListener('keypress', (e) => {
        if (e.key !== 'Enter') return;
        // 管理员：回车 = 粘贴链接加卡；访客：只能用来搜索
        if (Store.config.isAdmin) Actions.addCard();
        else e.preventDefault();
      });
      urlInput.addEventListener('input', () => {
        const v = urlInput.value;
        // 管理员：像是在粘链接/填 ID 时不过滤（回车才是加卡），其余情况一样当搜索用
        const urlLike = /\/|^\s*https?:|^\s*\d{4,}\s*$/.test(v);
        Actions.setQuery(Store.config.isAdmin && urlLike ? '' : v);
      });
      urlInput.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && Store.runtime.query) {
          urlInput.value = '';
          Actions.setQuery('');
        }
      });
    }

    document.addEventListener('click', (e) => {
      if (!e.target.closest('.card-act') &&
          !e.target.closest('.card-ctx-menu') &&
          !e.target.closest('#statusMenu')) {
        Actions.closeAllMenus();
      }
      if (Store.config.view === 'list' && !e.target.closest('.card')) {
        document.querySelectorAll('.card.show-details').forEach(c => {
          c.classList.remove('show-details');
          c.style.zIndex = '';
        });
      }
    });

    // 双击卡片封面（覆盖橱窗 S/M/L 与侧栏 Inbox）直接弹出详情页
    document.addEventListener('dblclick', (e) => {
      if (Store.runtime.selectMode) return;
      const cover = e.target && e.target.closest ? e.target.closest('.card-bg-layer') : null;
      if (!cover) return;
      const cardEl = cover.closest('.card');
      if (!cardEl || !cardEl.dataset.id) return;
      e.preventDefault();
      Actions.hidePeek();
      Actions.openDetailModal(cardEl.dataset.id);
    });

    // 全局快捷键：/ 或 Ctrl+K 聚焦搜索；详情页 Ctrl+S 存 Memo、←/→ 翻卡；Esc 清空搜索/筛选
    document.addEventListener('keydown', (e) => {
      const tag = (e.target && e.target.tagName) || '';
      const inField = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (e.target && e.target.isContentEditable);
      const detailEl = document.getElementById('detailModal');
      const detailOpen = detailEl && detailEl.style.display === 'flex';

      if (detailOpen) {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
          e.preventDefault();
          Actions.saveMemo(false);
          return;
        }
        if (!inField && e.key === 'ArrowLeft') { e.preventDefault(); Actions.stepDetail(-1); return; }
        if (!inField && e.key === 'ArrowRight') { e.preventDefault(); Actions.stepDetail(1); return; }
      }

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        const inp = document.getElementById('urlInput');
        if (inp) { inp.focus(); inp.select(); }
        return;
      }
      if (!inField && !e.ctrlKey && !e.metaKey && !e.altKey && e.key === '/') {
        e.preventDefault();
        const inp = document.getElementById('urlInput');
        if (inp) { inp.focus(); inp.select(); }
        return;
      }
      if (!inField && e.key === 'Escape' && !detailOpen) {
        const anyModal = Array.from(document.querySelectorAll('.modal-overlay')).some(m => m.style.display === 'flex');
        if (!anyModal && (Store.runtime.query || Actions.hasActiveFilters())) {
          const inp = document.getElementById('urlInput');
          if (inp) inp.value = '';
          Store.runtime.query = '';
          document.body.classList.remove('searching');
          Actions.resetListFilters();
        }
      }
    });

    const scrollContainer = document.querySelector('.board-scroll');
    if (scrollContainer) {
      scrollContainer.addEventListener('scroll', Utils.throttle(() => {
        Actions.closeAllMenus();
        Actions.suspendPeek();
      }, 60), { passive: true });
      // 事件委托：取代给 169+ 张卡片逐一挂 mouseenter/mouseleave（网格封面悬停弹难度浮层）
      let peekHoverEl = null;
      scrollContainer.addEventListener('mouseover', (e) => {
        const cover = e.target && e.target.closest ? e.target.closest('.card-bg-layer') : null;
        if (cover === peekHoverEl) return;
        if (peekHoverEl) Actions.scheduleHidePeek();
        peekHoverEl = cover;
        if (cover) {
          const cardEl = cover.closest('.card');
          if (cardEl && cardEl.dataset.id) Actions.schedulePeek(cardEl, cardEl.dataset.id);
        }
      });
      scrollContainer.addEventListener('mouseleave', () => {
        if (peekHoverEl) {
          peekHoverEl = null;
          Actions.scheduleHidePeek();
        }
      });
    }
    // 滚轮/任意滚动时立刻收起浮层并进入冷却，停手后再按「停稳 180ms」重新弹出
    window.addEventListener('wheel', (e) => Actions.suspendPeek(e.clientX, e.clientY), { passive: true, capture: true });
    window.addEventListener('scroll', () => Actions.suspendPeek(), { passive: true, capture: true });
    window.addEventListener('mousemove', (e) => {
      Store.runtime.ptrX = e.clientX;
      Store.runtime.ptrY = e.clientY;
    }, { passive: true });
    window.addEventListener('resize', () => Actions.hidePeek());

    // 主题选 auto 时跟随系统明暗切换
    try {
      const mq = window.matchMedia('(prefers-color-scheme: light)');
      const onScheme = () => {
        if (Theme.pref() === 'auto') document.documentElement.dataset.theme = Theme.resolve('auto');
      };
      if (mq.addEventListener) mq.addEventListener('change', onScheme);
      else if (mq.addListener) mq.addListener(onScheme);
    } catch (e) {}

    // Esc：先关菜单，再关弹窗
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      Actions.closeAllMenus();
      const dm = document.getElementById('detailModal');
      if (dm && dm.style.display === 'flex') { Actions.closeDetailModal(); return; }
      ['bgModal', 'tagEditorModal', 'entryGateModal', 'requestModal', 'requestFormsModal'].forEach((id) => {
        const el = document.getElementById(id);
        if (el && el.style.display === 'flex') el.style.display = 'none';
      });
    });
  },

  /** 首屏：一次调用拿全部数据 */
  async boot() {
    const loader = document.getElementById('loader');
    if (loader) loader.style.display = 'inline-block';

    try {
      const data = await App.call('apiBootstrap');
      Store.config.isAdmin = !!data.perm.isAdmin;
      Store.config.isVerified = !!data.perm.verified;
      Store.config.userRole = data.perm.role || (data.perm.isAdmin ? 'admin' : 'guest');
      Store.config.userName = data.perm.user || '';
      Store.config.nextRequestAt = Number(data.perm.nextRequestAt) || 0;
      Store.runtime.pendingCount = Number(data.pendingCount) || 0;
      Store.tags = data.tags || [];
      Store.columns = data.columns || [];
      Store.cards = data.cards || [];
      Store.requestForms = Array.isArray(data.requestForms) ? data.requestForms : [];
      UiSync._rfSeen = Number(data.requestFormsVer) || 0;
      Store.runtime.booted = true;

      // 服务端偏好覆盖本机缓存：换设备 / 换浏览器就靠这一步（风格、主题、强调色、视图、侧栏、橱窗摆法…）
      UiSync.apply(data.uiConfig || {});
      if (!Store.config.isAdmin && Store.config.view === 'requests') {
        Store.config.view = 'grid';
      }
      Theme.applyStyle(Theme.style());
      document.documentElement.dataset.theme = Theme.resolve();
      document.documentElement.dataset.accent = Theme.accent();
      const savedView = localStorage.getItem('board_view');
      if (savedView === 'list' || savedView === 'grid') Store.config.view = savedView;
      const savedInboxGroup = (() => { try { return localStorage.getItem('inbox_group'); } catch (e) { return ''; } })();
      Store.runtime.inboxGroup = (savedInboxGroup === 'status' || savedInboxGroup === 'bn' || savedInboxGroup === 'star') ? savedInboxGroup : 'newest';
      const inboxSel = document.getElementById('inboxGroupSel');
      if (inboxSel) inboxSel.value = Store.runtime.inboxGroup;
      Store.config.sidebarCollapsed = localStorage.getItem('sidebar_collapsed') === 'true';
      // 窄屏侧栏是浮层，保持收起（不写回 localStorage）
      if (!window.matchMedia('(max-width: 520px)').matches) {
        Actions.applySidebar(Store.config.sidebarCollapsed, false);
      }

      if (data.bgConfig && data.bgConfig.styleDefaults) {
        Theme.setDefaultBgs(data.bgConfig.styleDefaults);
      }
      if (data.bgConfig && Array.isArray(data.bgConfig.extraBgs)) {
        Theme.setExtraBgs(data.bgConfig.extraBgs);
      }
      Store.runtime.savedBg = data.bgConfig || {};
      this.applyBgStyles(data.bgConfig || {});
      this.updateSettingsForm(data.bgConfig || {});
      // 记下外观版本：之后轮询只在服务端更新时才会重新套
      UiSync._bgSeen = Number((data.bgConfig || {})._t) || 0;
      this.applyLinkedUser(data.linkedUser);

      const userInfo = document.getElementById('userInfo');
      if (userInfo) {
        // 桌面版（perm.local）本机即管理员，没有登录概念 —— 不挂点击，否则点了会跳到只回 JSON 的 logout。
        // 网页管理员：徽章是退出入口。网页访客：不显示徽章，也不留登录入口
        // （要登录就用 /?login=1，见 handleAuthQuery）。
        const isLocal = !!data.perm.local;
        if (isLocal) {
          userInfo.innerText = 'Admin';
        } else if (data.perm.isAdmin) {
          userInfo.innerText = 'Admin · Log out';
          userInfo.title = 'Click to log out';
          userInfo.classList.add('user-badge-clickable');
          userInfo.onclick = async () => {
            if (await Utils.confirmDialog({ title: 'Log out', message: 'Stop being admin on this device?', confirmText: 'Log out' })) location.href = '/api/osu/logout';
          };
        } else if (Store.config.isVerified && Store.config.userName) {
          userInfo.innerText = Store.config.userName + ' · Sign out';
          userInfo.title = 'Verified mapper — click to sign out';
          userInfo.classList.add('user-badge-clickable');
          userInfo.onclick = async () => {
            if (await Utils.confirmDialog({ title: 'Sign out', message: 'Sign out your verified osu! account?', confirmText: 'Sign out' })) location.href = '/api/osu/logout';
          };
        } else {
          userInfo.hidden = true;
        }
      }
      const authInfo = this.handleAuthQuery();
      if (!data.perm.isAdmin) {
        document.body.classList.add('view-only');
        document.body.classList.toggle('mapper-verified', !!Store.config.isVerified);
        // 访客没有「粘链接加卡」，搜索框只用来过滤
        const q = document.getElementById('urlInput');
        if (q) { q.placeholder = 'Search by title, host, BN or difficulty...'; q.title = 'Search'; }
      } else {
        document.body.classList.remove('view-only', 'mapper-verified');
      }

      // 先设视图状态（不触发重绘），再一次性渲染
      Actions.switchView(Store.config.view, true);
      this.renderAll();
      this.updatePendingBadge();
      if (Store.config.isAdmin && Store.config.view === 'requests') {
        Actions.loadPendingRequests();
      }
      this.injectAdminToolbar();
      this.syncStyleSwitch();
      this.syncThemeSwitch();
      this.syncAccentSwatches();
      this.applySiteTitle();
      Actions.syncMapperRequestVisibility();
      Actions.syncSettingsFormsSummary();
      // 非管理员首次进入 / 带 ?request= 深链 / 刚完成 osu! 验证后：弹出对应引导或 Special Form 请求窗
      if (!Store.config.isAdmin) {
        const hasForms = Actions.getEnabledRequestForms().length > 0;
        let seenGate = false;
        try { seenGate = sessionStorage.getItem('bnlog_entry_seen') === '1'; } catch (e) {}
        if (authInfo.request) {
          if (Store.config.isVerified) {
            if (Actions.getEnabledRequestForm(authInfo.request)) {
              Actions.openRequestModal(authInfo.request);
            } else {
              Utils.showToast('This Special Form is unavailable or closed.', true);
              if (hasForms) Actions.openEntryGate(true);
            }
          } else {
            Actions.openEntryGate(false, authInfo.request);
          }
        } else if (authInfo.auth === 'mapper') {
          if (hasForms) Actions.openEntryGate(true);
        } else if (!Store.config.isVerified && !seenGate && hasForms) {
          Actions.openEntryGate(false);
        }
      }
      // 访客（以及管理员在别处没登录的浏览器）靠轮询跟上别人的布局改动
      UiSync.startPolling();
    } catch (e) {
      Utils.fail(e);
      const userInfo = document.getElementById('userInfo');
      if (userInfo) userInfo.innerText = 'Load failed';
    } finally {
      if (loader) loader.style.display = 'none';
    }
  },

  /** 处理 ?auth=ok / ?auth=mapper / ?request=... / ?denied=… —— 解析参数并清理 URL */
  handleAuthQuery() {
    let q;
    try { q = new URLSearchParams(location.search); } catch (e) { return { auth: '', request: '' }; }
    // 访客的登录入口已经不在界面上，改成一个地址栏入口：访问 /?login=1 就去 osu! 授权
    if (q.get('login') === '1' && !Store.config.isAdmin) { location.href = '/api/osu/login'; return { auth: '', request: '' }; }
    const denied = q.get('denied');
    const ok = q.get('auth');
    const reqRaw = String(q.get('request') || '').trim().toLowerCase();
    const reqCh = (reqRaw && reqRaw !== 'all' && /^[a-z0-9][a-z0-9_-]{0,31}$/.test(reqRaw)) ? reqRaw : '';
    if (!denied && !ok && !reqCh) return { auth: '', request: '' };

    const reason = {
      state: 'Sign-in state check failed. This usually means the domain changed or the authorize page sat too long — just try again.',
      token: 'osu! refused the token exchange. Check the Client Secret and Callback URL of your Application match this domain.',
      me: 'Got a token but could not read your osu! profile. Try again in a moment.',
      notadmin: 'Signed in, but this osu! account is not in the admin list (ADMIN_OSU_IDS).'
    }[denied] || ('Sign-in incomplete: ' + denied);

    if (ok === 'ok') Utils.showToast('Signed in as admin');
    else if (ok === 'mapper') Utils.showToast('Verified as ' + (Store.config.userName || 'Mapper'));
    else if (denied) Utils.showToast(reason, true);

    try {
      const url = location.pathname + location.hash;
      history.replaceState(null, '', url);
    } catch (e) { /* 忽略 */ }
    return { auth: ok || '', request: reqCh };
  },

  /** 只重拉卡片（批量同步完 / 回滚时用） */
  async reloadCards() {
    const cards = await App.call('apiLoadCards');
    Store.cards = cards || [];
    this.renderAll();
  },

  applyLinkedUser(user) {
    const authBtn = document.getElementById('authBtnGroup');
    const infoGroup = document.getElementById('userInfoGroup');
    const scanBtn = document.getElementById('btnStartImport');
    const nameLabel = document.getElementById('linkedUserName');

    if (user && user.username) {
      if (authBtn) authBtn.style.display = 'none';
      if (infoGroup) infoGroup.style.display = 'flex';
      if (nameLabel) nameLabel.innerText = user.username;
      if (scanBtn) { scanBtn.disabled = false; scanBtn.innerText = 'Start Scan'; }
    } else {
      if (authBtn) authBtn.style.display = 'block';
      if (infoGroup) infoGroup.style.display = 'none';
      if (scanBtn) { scanBtn.disabled = true; scanBtn.innerText = 'Please Connect Account'; }
    }
  },

  /** 渲染回收站列表（Settings → Data → Trash） */
  renderTrashList(items) {
    const box = document.getElementById('trashList');
    const badge = document.getElementById('trashCountBadge');
    const purgeBtn = document.getElementById('btnPurgeTrash');
    const list = Array.isArray(items) ? items : [];
    if (badge) badge.innerText = list.length ? `(${list.length})` : '';
    if (purgeBtn) purgeBtn.hidden = list.length === 0;
    if (!box) return;
    if (!list.length) {
      box.innerHTML = '<div class="trash-empty">Trash is empty.</div>';
      return;
    }
    box.innerHTML = list.map(c => {
      const idJs = App.js(c.id);
      const when = c.deletedAt ? String(c.deletedAt).slice(0, 10) : '';
      return `<div class="trash-row">
        <div class="trash-info">
          <div class="trash-title" title="${App.esc(c.title)}">${App.esc(c.title)}</div>
          <div class="trash-sub">${App.esc(c.host || 'Unknown')}${when ? ' · ' + App.esc(when) : ''}</div>
        </div>
        <div class="trash-acts">
          <button type="button" class="btn-text trash-act" onclick="Actions.restoreTrashCard(${idJs})">Restore</button>
          <button type="button" class="btn-text trash-act danger" onclick="Actions.purgeTrashCard(${idJs})">Delete</button>
        </div>
      </div>`;
    }).join('');
  },

  /** 同步顶栏切换按钮与设置面板的界面风格选中态（Endfield / Classic） */
  syncStyleSwitch() {
    const st = Theme.style();
    const label = st === 'classic' ? 'Classic' : 'Endfield';
    document.querySelectorAll('#styleSwitch button').forEach(b => {
      b.classList.toggle('active', b.dataset.style === st);
    });
    const lbl = document.getElementById('styleToggleLabel');
    if (lbl) lbl.textContent = label;
    const btn = document.getElementById('btnStyleToggle');
    if (btn) {
      btn.dataset.style = st;
      btn.title = st === 'classic'
        ? 'Style: Classic (click for Endfield)'
        : 'Style: Endfield (click for Classic)';
    }
  },

  /** 把设置面板里的主题按钮同步到当前「偏好」（auto 时高亮 Auto） */
  syncThemeSwitch() {
    const pref = Theme.pref();
    document.querySelectorAll('#themeSwitch button').forEach(b => {
      b.classList.toggle('active', b.dataset.theme === pref);
    });
  },

  /** 根据当前风格渲染对应强调色色板并高亮选中项 */
  syncAccentSwatches() {
    const wrap = document.getElementById('accentSwatches');
    if (!wrap) return;
    const list = Theme.accents(Theme.style());
    const cur = Theme.accent(Theme.style());
    document.documentElement.dataset.accent = cur;
    wrap.innerHTML = list.map(a =>
      `<button type="button" class="accent-dot${a.id === cur ? ' active' : ''}" data-accent="${a.id}" style="--c:${a.color}" title="${App.esc(a.name)}" onclick="Actions.setAccent('${a.id}')"></button>`
    ).join('');
  },

  allColumnIds() {
    return Store.columns.map(c => c.id).concat(['Inbox']);
  },

  renderAll() {
    if (Store.config.view === 'requests') {
      if (!Store.config.isAdmin) { Store.config.view = 'grid'; }
      else { this.renderRequestsBoard(); return; }
    }
    if (Store.config.view === 'list') { this.renderListBoard(); return; }
    this.renderColumns();
    this.renderCards();
  },

  /**
   * board 的 class 只从这里出：视图 + 手机端摊平模式。
   * 以前各处在拼 className，随便加点状态就会被覆盖掉。
   */
  applyBoardMode() {
    const board = document.getElementById('board');
    if (!board) return;
    board.className = 'board-scroll'
      + (Store.config.view === 'list' ? ' view-list' : '')
      + (Store.config.view === 'requests' ? ' view-requests' : '')
      + (Windows.flowMode() ? ' flow-mode' : '');
    // 离开列表视图时把抽屉状态收掉，否则 body 会被一直锁着滚动
    if (Store.config.view !== 'list') {
      document.body.classList.remove('stats-sheet-open');
      Stats._sheetOpen = false;
    }
  },

  updatePendingBadge() {
    const badge = document.getElementById('pendingReqBadge');
    const btn = document.getElementById('btnViewRequests');
    const n = Number(Store.runtime.pendingCount) || 0;
    if (badge) {
      badge.textContent = n > 99 ? '99+' : String(n);
      badge.hidden = !(Store.config.isAdmin && n > 0);
    }
    if (btn) {
      btn.setAttribute('aria-label', n > 0 ? `Pending requests (${n})` : 'Pending requests');
      btn.title = n > 0 ? `Pending requests (${n})` : 'Pending requests';
    }
  },

  formatDuration(sec) {
    const total = Math.max(0, Math.round(Number(sec) || 0));
    if (!total) return '';
    const m = Math.floor(total / 60);
    const s = total % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
  },

  renderRequestsBoard() {
    if (!Store.config.isAdmin) return;
    const board = document.getElementById('board');
    if (!board) return;
    this.applyBoardMode();

    const list = Array.isArray(Store.runtime.pendingRequests) ? Store.runtime.pendingRequests : [];
    const forms = Array.isArray(Store.requestForms) ? Store.requestForms : [];
    const formMap = new Map(forms.map(f => [String(f.id), f]));
    const countByCh = new Map();
    list.forEach(c => {
      const cid = String(c.reqChannel || '').trim().toLowerCase();
      if (cid) countByCh.set(cid, (countByCh.get(cid) || 0) + 1);
    });

    const tabItems = forms.map(f => ({
      id: f.id,
      title: f.title + (!f.enabled ? ' (Closed)' : ''),
      accent: f.accent || '',
      count: countByCh.get(f.id) || 0
    }));
    countByCh.forEach((cnt, cid) => {
      if (!formMap.has(cid)) {
        tabItems.push({ id: cid, title: cid, accent: '', count: cnt });
      }
    });

    let chFilter = String(Store.runtime.reqFilter || 'all').trim().toLowerCase();
    if (chFilter !== 'all' && !tabItems.some(t => t.id === chFilter)) {
      chFilter = 'all';
      Store.runtime.reqFilter = 'all';
    }

    const q = (Store.runtime.query || '').trim().toLowerCase();
    const byChannel = list.filter(c => chFilter === 'all' || String(c.reqChannel || '').toLowerCase() === chFilter);
    const filtered = q
      ? byChannel.filter(c => {
        const f = formMap.get(String(c.reqChannel || '').toLowerCase());
        return this.matchesQuery(c, q)
          || String(c.requestedBy || '').toLowerCase().includes(q)
          || String(c.reqChannel || '').toLowerCase().includes(q)
          || String((f && f.title) || '').toLowerCase().includes(q)
          || String(c.reqGenre || '').toLowerCase().includes(q);
      })
      : byChannel;

    let bodyHtml = '';
    if (!Store.runtime.pendingLoaded) {
      bodyHtml = '<div class="req-empty">Loading pending requests...</div>';
    } else if (!filtered.length) {
      bodyHtml = `<div class="req-empty">${q || chFilter !== 'all' ? 'No matching pending requests in this channel.' : 'No pending Special Form requests right now.'}</div>`;
    } else {
      bodyHtml = '<div class="req-grid">' + filtered.map(card => {
        const idJs = App.js(card.id);
        const diffs = Array.isArray(card.diffs) ? card.diffs : [];
        const maxSr = diffs.reduce((m, d) => Math.max(m, Number(d.star) || 0), 0);
        const maxLen = diffs.reduce((m, d) => Math.max(m, Number(d.length) || 0), 0);
        const lenStr = this.formatDuration(maxLen);
        const ch = String(card.reqChannel || '').trim().toLowerCase();
        const form = formMap.get(ch) || null;
        const minLen = Number(form && form.minLengthSec) || 0;
        const isShortLen = minLen > 0 && maxLen > 0 && maxLen < minLen;
        const diffsHtml = diffs.map(d =>
          `<div class="diff-square" style="background:${Utils.getStarColor(d.star)};color:${Utils.getStarColor(d.star)}" title="${App.esc('[' + Number(d.star).toFixed(2) + '] ' + d.version)}"></div>`
        ).join('');
        const coverImg = App.coverImgHtml(card.coverUrl, 'card', 'req-cover-img');
        const reqBy = card.requestedBy || 'Mapper';
        const reqDate = card.requestedAt ? String(card.requestedAt).slice(0, 10) : '';
        const chLabel = (form && form.title) || ch || 'Request';
        const badgeStyle = (form && form.accent) ? ` style="--req-accent:${App.esc(form.accent)}"` : '';
        const metaParts = [
          diffs.length ? `${diffs.length} diffs` : '',
          maxSr > 0 ? `${maxSr.toFixed(2)}★` : '',
          card.genre && card.genre !== 'Unknown' ? card.genre : ''
        ].filter(Boolean).join(' · ');
        const mapUrl = App.safeUrl(card.url) || ('https://osu.ppy.sh/beatmapsets/' + encodeURIComponent(card.id));

        return `
          <article class="req-card" data-id="${App.esc(card.id)}" data-channel="${App.esc(ch)}" onclick="Actions.openDetailModal(${idJs})">
            <div class="req-card-cover">
              ${coverImg}
              <div class="req-requester" title="Submitted by ${App.esc(reqBy)}">
                <span>Req: <strong>${App.esc(reqBy)}</strong>${reqDate ? ' · ' + App.esc(reqDate) : ''}</span>
              </div>
              <div class="diff-bar-container">${diffsHtml}</div>
            </div>
            <div class="req-card-body">
              <div class="req-card-badges">
                <span class="req-ch-badge${form && form.accent ? ' has-accent' : ''}"${badgeStyle}>${App.esc(chLabel)}</span>
                ${card.reqGenre ? `<span class="req-genre-tag">${App.esc(card.reqGenre)}</span>` : ''}
                ${lenStr ? `<span class="req-len-badge${isShortLen ? ' req-len-warn' : ''}" title="${isShortLen ? 'Under ' + App.esc(this.formatDuration(minLen)) + ' form guideline' : 'Drain/total length'}">${App.esc(lenStr)}${isShortLen ? ' (<' + App.esc(this.formatDuration(minLen)) + ')' : ''}</span>` : ''}
              </div>
              <div class="req-card-title" title="${App.esc(card.title)}">${App.esc(card.title || 'Untitled')}</div>
              <div class="req-card-host">Hosted by ${App.esc(card.host || 'Unknown')}</div>
              ${metaParts ? `<div class="req-card-meta">${App.esc(metaParts)}</div>` : ''}
              <div class="req-card-actions" onclick="event.stopPropagation()">
                <button type="button" class="btn-req-accept" onclick="Actions.acceptRequest(${idJs})">${Ico('check', 13)}<span>Accept</span></button>
                <button type="button" class="btn-req-reject" onclick="Actions.rejectRequest(${idJs})">${Ico('close', 13)}<span>Reject</span></button>
                <button type="button" class="btn-req-detail" onclick="Actions.openDetailModal(${idJs})" title="View details">Details</button>
                <a class="btn-req-open" href="${App.esc(mapUrl)}" target="_blank" rel="noopener noreferrer" title="Open on osu!">osu!</a>
              </div>
            </div>
          </article>`;
      }).join('') + '</div>';
    }

    const total = list.length;
    const countLabel = (q || chFilter !== 'all') ? `${filtered.length} / ${total} waiting` : `${total} waiting`;
    const tabsHtml = tabItems.map(t => {
      const style = t.accent ? ` style="--req-accent:${App.esc(t.accent)}"` : '';
      return `<button type="button" class="req-filter-tab${t.accent ? ' has-accent' : ''}${chFilter === t.id ? ' active' : ''}"${style} onclick="Actions.setRequestFilter(${App.js(t.id)})">${App.esc(t.title)} (${t.count})</button>`;
    }).join('');

    board.innerHTML = `
      <section class="req-panel" aria-label="Pending requests review queue">
        <div class="req-head">
          <div class="req-head-left">
            <h2 class="req-title">Pending Requests</h2>
            <span class="req-count">${App.esc(countLabel)}</span>
            <span class="req-priv-badge">Admin Only</span>
          </div>
          <div class="req-head-actions">
            <button type="button" class="btn-secondary req-manage-btn" onclick="Actions.openRequestFormsModal()">
              ${Ico('sliders', 13)}<span>Manage Forms</span>
            </button>
            <button type="button" class="btn-secondary req-refresh-btn" onclick="Actions.loadPendingRequests(true)">
              ${Ico('sync', 13)}<span>Refresh</span>
            </button>
          </div>
        </div>
        <div class="req-filter-tabs" role="tablist" aria-label="Filter pending requests by Special Form">
          <button type="button" class="req-filter-tab${chFilter === 'all' ? ' active' : ''}" onclick="Actions.setRequestFilter('all')">All (${total})</button>
          ${tabsHtml}
        </div>
        ${bodyHtml}
      </section>`;
    this.renderInboxSidebar();
  },

  _inboxTimeKey(s) {
    return String(s || '').replace('T', ' ').slice(0, 19);
  },

  _compareInboxLatest(a, b) {
    const ca = this._inboxTimeKey(a.createdAt);
    const cb = this._inboxTimeKey(b.createdAt);
    if (ca !== cb) return cb.localeCompare(ca);
    const ua = this._inboxTimeKey(a.updatedAt);
    const ub = this._inboxTimeKey(b.updatedAt);
    if (ua !== ub) return ub.localeCompare(ua);
    return (Number(b.id) || 0) - (Number(a.id) || 0);
  },

  _inboxGroupMeta(card, mode) {
    if (mode === 'status') {
      const name = String(card.bnStatus || '').trim() || 'Pending';
      return { key: 'status:' + name, label: name, color: Utils.getTagColor(name) };
    }
    if (mode === 'bn') {
      const raw = String(card.secondBn || '').trim();
      if (!raw || raw === 'Open') return { key: 'bn:__open__', label: 'Open', color: '#f59e0b' };
      if (raw === 'None') return { key: 'bn:__none__', label: 'None', color: '' };
      return { key: 'bn:' + raw.toLowerCase(), label: raw, color: 'var(--accent)' };
    }
    if (mode === 'star') {
      const sr = Utils.maxStar(card);
      if (sr >= 7) return { key: 'star:7', label: '7.0★+', order: 0, color: '#ef4444' };
      if (sr >= 6) return { key: 'star:6', label: '6.0–6.9★', order: 1, color: '#f97316' };
      if (sr >= 5) return { key: 'star:5', label: '5.0–5.9★', order: 2, color: '#eab308' };
      if (sr > 0) return { key: 'star:low', label: '< 5.0★', order: 3, color: '#10b981' };
      return { key: 'star:none', label: 'No SR', order: 4, color: '' };
    }
    return { key: 'newest', label: '', color: '' };
  },

  renderInboxSidebar() {
    const el = document.getElementById('col-Inbox');
    const badge = document.getElementById('count-Inbox');
    const sel = document.getElementById('inboxGroupSel');
    const mode = (Store.runtime.inboxGroup === 'status' || Store.runtime.inboxGroup === 'bn' || Store.runtime.inboxGroup === 'star')
      ? Store.runtime.inboxGroup : 'newest';
    if (sel && sel.value !== mode) sel.value = mode;
    if (!el) return;

    const knownCols = new Set((Store.columns || []).map(c => c.id));
    const q = (Store.runtime.query || '').trim().toLowerCase();
    const inboxCards = (Store.cards || [])
      .filter(c => (c.category === 'Inbox' || !knownCols.has(c.category)) && (!q || this.matchesQuery(c, q)))
      .slice()
      .sort((a, b) => this._compareInboxLatest(a, b));

    el.innerHTML = '';
    const frag = document.createDocumentFragment();

    if (mode === 'newest') {
      inboxCards.forEach(card => frag.appendChild(this.createCardElement(card, 'm')));
    } else {
      const groups = new Map();
      inboxCards.forEach(card => {
        const meta = this._inboxGroupMeta(card, mode);
        if (!groups.has(meta.key)) groups.set(meta.key, { meta, items: [] });
        groups.get(meta.key).items.push(card);
      });

      const list = Array.from(groups.values());
      if (mode === 'status') {
        const rank = new Map((Store.tags || []).map((t, i) => [t.name, i]));
        list.sort((a, b) => {
          const ra = rank.has(a.meta.label) ? rank.get(a.meta.label) : 999;
          const rb = rank.has(b.meta.label) ? rank.get(b.meta.label) : 999;
          return ra !== rb ? ra - rb : a.meta.label.localeCompare(b.meta.label);
        });
      } else if (mode === 'bn') {
        list.sort((a, b) => {
          const special = k => (k === 'bn:__open__' ? 1 : k === 'bn:__none__' ? 2 : 0);
          const sa = special(a.meta.key), sb = special(b.meta.key);
          if (sa !== sb) return sa - sb;
          return a.meta.label.localeCompare(b.meta.label);
        });
      } else if (mode === 'star') {
        list.sort((a, b) => (a.meta.order ?? 99) - (b.meta.order ?? 99));
      }

      const collapsedSet = Store.runtime.inboxCollapsed || new Set();
      list.forEach(g => {
        const collapsed = collapsedSet.has(g.meta.key);
        const head = document.createElement('button');
        head.type = 'button';
        head.className = 'inbox-group-head' + (collapsed ? ' collapsed' : '');
        head.dataset.gkey = g.meta.key;
        head.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
        head.onclick = () => Actions.toggleInboxGroup(g.meta.key);
        head.innerHTML =
          (g.meta.color ? `<span class="inbox-group-dot" style="background:${App.esc(g.meta.color)}"></span>` : '') +
          `<span class="inbox-group-name">${App.esc(g.meta.label)}</span>` +
          `<span class="inbox-group-cnt">${g.items.length}</span>` +
          `<span class="inbox-group-chev" aria-hidden="true"><svg viewBox="0 0 12 12" width="11" height="11"><path d="M4 2.5L7.5 6 4 9.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg></span>`;
        frag.appendChild(head);
        g.items.forEach(card => {
          const cardEl = this.createCardElement(card, 'm');
          if (collapsed) cardEl.hidden = true;
          frag.appendChild(cardEl);
        });
      });
    }

    el.appendChild(frag);
    if (badge) {
      badge.innerText = inboxCards.length;
      badge.style.opacity = inboxCards.length === 0 ? '0.3' : '1';
    }
  },

  /** 断点或画布宽度变了（横竖屏 / 缩放窗口）：流式切换重排，宽屏缩窄时自动把超宽橱窗折回可视区 */
  bindViewport() {
    if (this._vpBound) return;
    this._vpBound = true;
    let wasFlow = Windows.flowMode();
    let timer = 0;
    const onResize = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        const now = Windows.flowMode();
        if (now !== wasFlow) {
          wasFlow = now;
          this.renderAll();
          return;
        }
        if (!now && Store.config.view !== 'list') {
          this.fitWindowsToViewport();
        }
      }, 120);
    };
    window.addEventListener('resize', onResize);
    window.addEventListener('orientationchange', onResize);
  },

  /**
   * 宽屏缩窄保护（不覆写用户保存的宽屏坐标）：
   * - 如果所有保存的橱窗都在当前画布宽度内，按原保存坐标 (x, y) 摆放；
   * - 如果浏览器横向缩窄导致最右橱窗超出画布，按阅读顺序（先上后下、先左后右）临时折行铺进可视宽度，
   *   拉宽浏览器后自动还原用户原来的坐标；同时更新画布边界占位，保证滚动条始终留出右边距。
   */
  fitWindowsToViewport() {
    if (Windows.flowMode() || Store.config.view === 'list') return;
    const board = document.getElementById('board');
    if (!board) return;
    const bw = board.clientWidth;
    if (!bw || bw < 200) return;

    const wins = Array.from(board.querySelectorAll('.column.win'));
    if (!wins.length) return;

    const map = Windows.read();
    const PAD = Windows.PAD;
    const GAP = Windows.GAP;
    const items = wins.map(el => {
      const id = el.dataset.colid;
      const saved = map[id] || { x: PAD, y: PAD, size: el.dataset.size || 'm' };
      const dim = Windows.SIZE[Windows.sizeOf(saved)];
      const h = el.classList.contains('folded') ? 38 : Windows.heightOf(saved);
      return { el, id, sx: saved.x, sy: saved.y, w: dim.w, h };
    });

    const maxRight = Math.max(...items.map(it => it.sx + it.w));
    const overflow = maxRight + PAD > bw + 2;

    let maxX = 0;
    let maxY = 0;
    if (!overflow) {
      // 全部放得下：严格还原用户保存坐标
      items.forEach(it => {
        it.el.style.left = it.sx + 'px';
        it.el.style.top = it.sy + 'px';
        maxX = Math.max(maxX, it.sx + it.w);
        maxY = Math.max(maxY, it.sy + it.h);
      });
    } else {
      // 横向放不下：按视觉阅读顺序临时折行（行带容差 60px），绝不写入 localStorage / UiSync
      const sorted = items.slice().sort((a, b) => (Math.abs(a.sy - b.sy) > 60 ? a.sy - b.sy : a.sx - b.sx));
      const avail = Math.max(260, bw - PAD * 2);
      let x = PAD;
      let y = PAD;
      let rowH = 0;
      sorted.forEach(it => {
        if (x > PAD && x + it.w > PAD + avail) {
          x = PAD;
          y += rowH + GAP;
          rowH = 0;
        }
        it.el.style.left = x + 'px';
        it.el.style.top = y + 'px';
        maxX = Math.max(maxX, x + it.w);
        maxY = Math.max(maxY, y + it.h);
        x += it.w + GAP;
        rowH = Math.max(rowH, it.h);
      });
    }

    const addBtn = board.querySelector('.new-column-btn.win-add');
    if (addBtn) {
      addBtn.style.left = PAD + 'px';
      addBtn.style.top = (maxY ? maxY + GAP : PAD) + 'px';
      maxY = Math.max(maxY, (maxY ? maxY + GAP : PAD) + (addBtn.offsetHeight || 42));
    }

    // 右下边界占位：保证横向/纵向滚动时最右和最底留出 PAD 呼吸空间
    let bounds = board.querySelector('.board-bounds');
    if (!bounds) {
      bounds = document.createElement('div');
      bounds.className = 'board-bounds';
      bounds.setAttribute('aria-hidden', 'true');
      board.appendChild(bounds);
    }
    bounds.style.left = (maxX + PAD - 1) + 'px';
    bounds.style.top = (maxY + PAD - 1) + 'px';
  },

  renderColumns() {
    const board = document.getElementById('board');
    if (!board) return;
    this.applyBoardMode();
    board.innerHTML = '';

    const flow = Windows.flowMode();
    // 手机端用不到坐标：不跑 ensure()，否则第一次在手机上打开会把 720 宽的临时摆法写进桌面布局
    const map = flow ? Windows.read() : Windows.ensure(Store.columns);
    const folded = flow ? Windows.readFold() : Windows.readDeskFold();

    Store.columns.forEach(col => {
      const entry = map[col.id] || { x: Windows.PAD, y: Windows.PAD, size: 'm' };
      const size = Windows.sizeOf(entry);
      const dim = Windows.SIZE[size];
      const colEl = document.createElement('div');
      // 摊平模式下统一用 size-m 的视觉规格（两列小卡）；dataset.size 仍记原来的尺寸，回宽屏照旧
      const isFolded = !!folded[col.id];
      colEl.className = `column win size-${flow ? 'm' : size}${flow ? ' flow' : ''}${isFolded ? ' folded' : ''}`;
      colEl.id = 'column-container-' + col.id;
      colEl.dataset.colid = col.id;
      colEl.dataset.size = size;
      if (!flow) {
        colEl.style.left = entry.x + 'px';
        colEl.style.top = entry.y + 'px';
        colEl.style.width = dim.w + 'px';
        colEl.style.height = Windows.heightOf(entry) + 'px';
      }

      const colId = App.esc(col.id);
      const colIdJs = App.js(col.id);
      const colName = App.esc(col.name);

      colEl.innerHTML = `
        <div class="column-header win-head">
          <div class="header-left">
            <span class="win-grip" aria-hidden="true"></span>
            <span class="win-name ${Store.config.isAdmin ? '' : 'no-edit'}"
                  title="${Store.config.isAdmin ? 'Double-click to rename · drag to move' : colName}"
                  ${Store.config.isAdmin ? `ondblclick="event.stopPropagation(); Actions.inlineRenameColumn(this, ${colIdJs})"` : ''}>${colName}</span>
            <span class="col-count" id="count-${colId}">0</span>
          </div>
          <div class="win-tools" onclick="event.stopPropagation()">
            <button type="button" class="win-tool-btn win-more admin-only"
                    title="Window options (size, sort, select)"
                    aria-haspopup="menu"
                    aria-label="Window options"
                    onclick="Actions.openWinMenu(event, ${colIdJs})">${Ico('more', 12)}</button>
            <button type="button" class="win-fold"
                    aria-expanded="${isFolded ? 'false' : 'true'}"
                    aria-controls="win-body-${colId}"
                    aria-label="${isFolded ? 'Expand window' : 'Collapse window'}"
                    title="${isFolded ? 'Expand window' : 'Collapse window'}">${Ico('chevDown', 12)}</button>
            <button type="button" class="win-tool-btn win-del admin-only"
                    title="Delete this window"
                    aria-label="Delete this window"
                    onclick="Actions.deleteColumn(${colIdJs})">${Ico('close', 11)}</button>
          </div>
        </div>
        <div class="win-body" id="win-body-${colId}">
          <div class="column-content" id="col-${colId}" data-colid="${colId}"></div>
        </div>
        <div class="win-resize-s" role="separator" aria-orientation="horizontal" aria-label="Drag to resize window height" title="Drag vertically to resize · Double-click to reset"></div>
      `;
      const foldBtn = colEl.querySelector('.win-fold');
      if (foldBtn) {
        foldBtn.addEventListener('click', ev => {
          ev.stopPropagation();
          const nowFolded = !colEl.classList.contains('folded');
          colEl.classList.toggle('folded', nowFolded);
          foldBtn.setAttribute('aria-expanded', String(!nowFolded));
          foldBtn.setAttribute('aria-label', nowFolded ? 'Expand window' : 'Collapse window');
          foldBtn.title = nowFolded ? 'Expand window' : 'Collapse window';
          if (Windows.flowMode()) Windows.setFold(col.id, nowFolded);
          else {
            Windows.setDeskFold(col.id, nowFolded);
            View.fitWindowsToViewport();
          }
        });
      }
      if (Store.config.isAdmin) this.bindWindowDrag(colEl);
      this.bindWindowResize(colEl);
      board.appendChild(colEl);
    });

    if (Store.config.isAdmin) {
      const btn = document.createElement('div');
      btn.className = 'new-column-btn win-add admin-only' + (flow ? ' flow' : '');
      if (!flow) {
        const bottom = Store.columns.reduce((m, c) => {
          const e = map[c.id];
          return e ? Math.max(m, e.y + Windows.heightOf(e)) : m;
        }, 0);
        btn.style.left = Windows.PAD + 'px';
        btn.style.top = (bottom ? bottom + Windows.GAP : Windows.PAD) + 'px';
      }
      btn.innerHTML = Ico('plus', 14) + '<span>Add List</span>';
      btn.onclick = Actions.addNewColumn;
      board.appendChild(btn);
    }

    if (!flow) this.fitWindowsToViewport();
  },

  /** 拖住橱窗标题栏 = 搬家；超过 3px 才算拖动，避免误触发 */
  bindWindowDrag(el) {
    if (!Windows.canDrag()) return;
    const head = el.querySelector('.win-head');
    if (!head) return;
    el.addEventListener('pointerdown', () => View.bringToFront(el), true);
    head.addEventListener('pointerdown', ev => {
      if (ev.button !== 0 || ev.target.closest('button')) return;
      const startX = ev.clientX, startY = ev.clientY;
      const origX = parseFloat(el.style.left) || Windows.PAD;
      const origY = parseFloat(el.style.top) || Windows.PAD;
      let moved = false;
      let raf = 0, pending = null;

      // 每帧最多写一次 left/top：pointermove 频率高于刷新率，直接写会不停触发布局
      const apply = () => {
        raf = 0;
        if (!pending) return;
        const { cx, cy } = pending;
        pending = null;
        const dx = cx - startX, dy = cy - startY;
        if (!moved && Math.abs(dx) + Math.abs(dy) < 3) return;
        moved = true;
        el.classList.add('dragging');
        const rawX = Math.max(6, origX + dx);
        const rawY = Math.max(6, origY + dy);
        // 贴边：和画布留白、其他橱窗的边/中线对齐，8px 以内自动吸住（不出参考线）
        const snap = View.snapWindow(el, rawX, rawY);
        el.style.left = snap.x + 'px';
        el.style.top = snap.y + 'px';
      };

      const onMove = e2 => {
        pending = { cx: e2.clientX, cy: e2.clientY };
        if (!raf) raf = requestAnimationFrame(apply);
      };
      const onUp = () => {
        if (raf) { cancelAnimationFrame(raf); raf = 0; apply(); }
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        el.classList.remove('dragging');
        if (moved) {
          Windows.patch(el.dataset.colid, {
            x: parseFloat(el.style.left) || Windows.PAD,
            y: parseFloat(el.style.top) || Windows.PAD,
            size: el.dataset.size
          });
        }
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      ev.preventDefault();
    });
  },

  /** 底部边缘鼠标上下拉伸橱窗高度（双击恢复默认高度） */
  bindWindowResize(el) {
    if (!Windows.canDrag()) return;
    const handle = el.querySelector('.win-resize-s');
    if (!handle) return;

    handle.addEventListener('pointerdown', ev => {
      if (ev.button !== 0 || el.classList.contains('folded') || Windows.flowMode()) return;
      ev.preventDefault();
      ev.stopPropagation();
      View.bringToFront(el);
      Actions.hidePeek();

      const startY = ev.clientY;
      const saved = Windows.read()[el.dataset.colid];
      const origH = Math.round(el.getBoundingClientRect().height) || Windows.heightOf(saved);
      let moved = false;
      let finalH = origH;
      let raf = 0;
      let pendingY = null;

      const apply = () => {
        raf = 0;
        if (pendingY === null) return;
        const cy = pendingY;
        pendingY = null;
        const dy = cy - startY;
        if (!moved && Math.abs(dy) < 2) return;
        if (!moved) {
          moved = true;
          el.classList.add('resizing');
          document.body.classList.add('win-resizing');
        }
        finalH = Math.max(Windows.MIN_H, Math.min(Windows.MAX_H, Math.round(origH + dy)));
        el.style.height = finalH + 'px';
      };

      const onMove = e2 => {
        pendingY = e2.clientY;
        if (!raf) raf = requestAnimationFrame(apply);
      };

      const onUp = () => {
        if (raf) { cancelAnimationFrame(raf); raf = 0; apply(); }
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        el.classList.remove('resizing');
        document.body.classList.remove('win-resizing');
        if (moved) {
          Windows.patch(el.dataset.colid, {
            x: parseFloat(el.style.left) || Windows.PAD,
            y: parseFloat(el.style.top) || Windows.PAD,
            size: el.dataset.size,
            h: finalH
          });
          View.fitWindowsToViewport();
        }
      };

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    });

    handle.addEventListener('dblclick', ev => {
      if (el.classList.contains('folded') || Windows.flowMode()) return;
      ev.stopPropagation();
      const dim = Windows.SIZE[el.dataset.size || 'm'] || Windows.SIZE.m;
      el.style.height = dim.h + 'px';
      Windows.patch(el.dataset.colid, { h: null });
      View.fitWindowsToViewport();
    });
  },

  /**
   * 手机端长按排序：按住标题栏 320ms 起手，上下拖过别的橱窗中线就换位，松手把新顺序写回列。
   * 监听挂在 board 上而不是每个橱窗上 —— renderColumns 会重建 innerHTML，挂里面的监听会跟着没。
   */
  setupReorder() {
    if (this._reorderBound) return;
    const board = document.getElementById('board');
    if (!board) return;
    this._reorderBound = true;

    const HOLD = 320;   // 按住多久才算长按
    const SLOP = 10;    // 先在屏幕上滑了这么多 = 想滚页面，不算长按

    const EDGE = 72;    // 手指进到上下这么近就开始自动滚画布
    const MAX_SPEED = 18; // 每帧最多滚多少像素

    let el = null, head = null, timer = 0, active = false;
    let pointerId = null, startX = 0, startY = 0, fingerY = 0;
    let shift = 0, raf = 0, scrollRaf = 0, lastT = 0;

    const windowsIn = () => Array.prototype.slice.call(board.querySelectorAll('.column.win.flow'));

    const stopPress = () => {
      if (timer) { clearTimeout(timer); timer = 0; }
      if (head) head.classList.remove('pressing');
    };

    const detach = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
      if (scrollRaf) { cancelAnimationFrame(scrollRaf); scrollRaf = 0; }
      lastT = 0;
    };

    /** 拖完把 DOM 顺序写回列顺序（后端按数组下标排 sort）；失败退回原顺序 */
    const commit = () => {
      const order = windowsIn().map(w => w.dataset.colid);
      const ids = Store.columns.map(c => c.id);
      if (!order.length || order.join('|') === ids.join('|')) return;
      const byId = {};
      Store.columns.forEach(c => { byId[c.id] = c; });
      const next = order.map(id => byId[id]).filter(Boolean);
      ids.forEach(id => { if (next.indexOf(byId[id]) < 0) next.push(byId[id]); });
      const before = Store.columns;
      Store.columns = next;
      App.call('apiSaveColumns', Store.columns).catch(e => {
        Store.columns = before;
        View.renderAll();
        Utils.fail(e);
      });
    };

    const finish = () => {
      const wasActive = active;
      active = false;
      detach();
      stopPress();
      document.body.classList.remove('win-reorder');
      if (el) {
        const node = el;
        const moved = node.style.transform;
        node.classList.remove('dragging-flow');
        if (wasActive && moved) {                // 松手让它滑回格位，别瞬间弹回
          node.style.transition = 'transform .18s cubic-bezier(.2,.8,.3,1)';
          node.style.transform = '';
          setTimeout(() => { node.style.transition = ''; }, 240);
        } else {
          node.style.transform = '';
        }
      }
      el = null; head = null; pointerId = null;
      if (wasActive) commit();
    };

    /** 每帧最多动一次：换插入点，其他橱窗用 FLIP 补间滑过去 */
    const layout = () => {
      raf = 0;
      if (!active || !el) return;
      if (!el.isConnected) { finish(); return; }   // 拖动中途重渲染（转屏/数据刷新）就把引用扔掉
      const dy = fingerY - startY;
      el.style.transform = 'translateY(' + (shift + dy) + 'px)';
      const mid = el.offsetTop + shift + dy + el.offsetHeight / 2;
      const others = windowsIn().filter(w => w !== el);
      let ref = null;
      for (let i = 0; i < others.length; i++) {
        const w = others[i];
        if (mid < w.offsetTop + w.offsetHeight / 2) { ref = w; break; }
      }
      const addBtn = board.querySelector('.win-add');
      const target = ref || addBtn;
      const already = el.nextElementSibling === target || (!target && !el.nextElementSibling);
      if (!already) {
        const tops = others.map(w => [w, w.offsetTop]);
        const base = el.offsetTop;
        board.insertBefore(el, target || null);
        shift += base - el.offsetTop;          // 换位后补掉跳变，手指底下的窗不跑
        el.style.transform = 'translateY(' + (shift + dy) + 'px)';
        tops.forEach(pair => {
          const w = pair[0];
          const delta = pair[1] - w.offsetTop;
          if (!delta) return;
          w.style.transition = 'none';
          w.style.transform = 'translateY(' + delta + 'px)';
          requestAnimationFrame(() => {
            w.style.transition = 'transform .18s cubic-bezier(.2,.8,.3,1)';
            w.style.transform = '';
          });
        });
      }
      schedule();                              // 手指停在边缘不动时也要继续滚
    };

    /** 手指离画布上下沿越近滚得越快：手机上要把一个橱窗拖过好几屏，没这个就只能原地换位 */
    function autoScroll(ts) {
      scrollRaf = 0;
      if (!active || !el) return;
      if (!lastT) lastT = ts - 16;
      const dt = Math.min(48, ts - lastT);
      lastT = ts;
      const r = board.getBoundingClientRect();
      const topEdge = r.top + EDGE, botEdge = r.bottom - EDGE;
      let speed = 0;
      if (fingerY < topEdge) speed = -MAX_SPEED * Math.min(1, (topEdge - fingerY) / EDGE);
      else if (fingerY > botEdge) speed = MAX_SPEED * Math.min(1, (fingerY - botEdge) / EDGE);
      if (!speed) return;
      const max = board.scrollHeight - board.clientHeight;
      const before = board.scrollTop;
      board.scrollTop = Math.max(0, Math.min(max, before + speed * dt / 16.7));
      const d = board.scrollTop - before;
      if (!d) return;                          // 已经到头，停手
      shift += d;                              // 画布滚了多少就把窗往回补多少，窗不跟手跑掉
      layout();
    }

    function schedule() {
      if (!scrollRaf && active) scrollRaf = requestAnimationFrame(autoScroll);
    }

    function onMove(ev) {
      if (ev.pointerId !== pointerId) return;
      if (!active) {
        if (Math.abs(ev.clientX - startX) + Math.abs(ev.clientY - startY) > SLOP) stopPress();
        return;
      }
      ev.preventDefault();                      // 已经进入拖动：手指移动不许页面跟着滚
      fingerY = ev.clientY;
      if (!raf) raf = requestAnimationFrame(layout);
    }

    function onUp(ev) {
      if (ev.pointerId !== pointerId) return;
      finish();
    }

    function onCancel(ev) {
      if (ev.pointerId !== pointerId) return;
      active = false;                           // 系统打断（来电、手势返回）：不写回后端
      detach();
      stopPress();
      document.body.classList.remove('win-reorder');
      if (el) { el.classList.remove('dragging-flow'); el.style.transform = ''; }
      el = null; head = null; pointerId = null;
    }

    // pointermove 上的 preventDefault 挡不住滚动，得用非被动的 touchmove
    window.addEventListener('touchmove', ev => { if (active) ev.preventDefault(); }, { passive: false });

    board.addEventListener('pointerdown', ev => {
      if (active || !Windows.flowMode() || Store.config.view === 'list') return;
      if (!Store.config.isAdmin) return;        // 排序要写回列，只有管理员能动
      if (ev.pointerType === 'mouse' && ev.button !== 0) return;
      if (ev.target.closest('button')) return;  // 折叠按钮、列操作按钮不算
      const h = ev.target.closest('.win-head');
      if (!h) return;
      const win = h.parentElement;
      if (!win || !win.classList.contains('flow')) return;
      el = win; head = h; pointerId = ev.pointerId;
      startX = ev.clientX; startY = ev.clientY; fingerY = ev.clientY;
      shift = 0;
      h.classList.add('pressing');
      timer = setTimeout(() => {
        timer = 0;
        if (!el) return;
        active = true;
        head.classList.remove('pressing');
        lastT = 0;
        el.classList.add('dragging-flow');
        document.body.classList.add('win-reorder');
        try { if (navigator.vibrate) navigator.vibrate(10); } catch (e) { /* 不支持就算了 */ }
      }, HOLD);
      window.addEventListener('pointermove', onMove, { passive: false });
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onCancel);
    });
  },

  /**
   * 拖动吸附：把被拖橱窗的左/中/右、上/中/下，和画布留白线、
   * 其他橱窗的三条线比，最近的一条在 SNAP_DIST 以内就贴上去。
   * 只返回落点，不画面参考线（用户要求吸附过程完全安静）。
   */
  snapWindow(el, x, y) {
    return View.snapBox(x, y, el.offsetWidth, el.offsetHeight, el);
  },

  snapBox(x, y, w, h, exclude, gap = 0) {
    const board = document.getElementById('board');
    if (!board) return { x, y };
    const xs = [{ v: Windows.PAD, e: 0 }, { v: board.clientWidth - Windows.PAD - w, e: 1 }];
    const ys = [{ v: Windows.PAD, e: 0 }, { v: board.clientHeight - Windows.PAD - h, e: 1 }];
    board.querySelectorAll('.column.win, .stats-win, .list-panel').forEach(o => {
      if (o === exclude || o.hidden) return;
      const L = o.offsetLeft, T = o.offsetTop, R = L + o.offsetWidth, B = T + o.offsetHeight;
      // 对齐（左对左、右对右、中对中）+ 相邻（隔 gap 贴边，橱窗 gap=0 即紧贴）
      xs.push({ v: L, e: 0 }, { v: R, e: 1 }, { v: L + o.offsetWidth / 2, e: 0.5 },
              { v: R + gap, e: 0 }, { v: L - gap, e: 1 });
      ys.push({ v: T, e: 0 }, { v: B, e: 1 }, { v: T + o.offsetHeight / 2, e: 0.5 },
              { v: B + gap, e: 0 }, { v: T - gap, e: 1 });
    });
    const pick = (pos, size, targets) => {
      let best = null;
      targets.forEach(t => {
        const d = t.v - (pos + size * t.e);
        if (Math.abs(d) <= View.SNAP_DIST && (!best || Math.abs(d) < Math.abs(best.d))) best = { d, v: t.v };
      });
      return best;
    };
    const bx = pick(x, w, xs), by = pick(y, h, ys);
    return {
      x: bx ? x + bx.d : x,
      y: by ? y + by.d : y
    };
  },

  SNAP_DIST: 8,

  bringToFront(el) {
    Store.runtime.zTop = Math.max(Store.runtime.zTop || 10, 10) + 1;
    el.style.zIndex = String(Store.runtime.zTop);
  },

  renderCards() {
    if (Store.config.view === 'list') { this.renderListBoard(); return; }
    // 卡片会被整体重建，先把挂在 body 上的难度浮层收掉
    Actions.hidePeek();
    // 先剔除已经不存在的选中项（删卡/筛掉之后集合会变脏）
    const alive = Object.create(null);
    Store.cards.forEach(c => { alive[String(c.id)] = 1; });
    Array.from(Store.runtime.selected).forEach(id => {
      if (!alive[id]) Store.runtime.selected.delete(id);
    });

    const colMap = new Map();
    this.allColumnIds().forEach(id => {
      if (id === 'Inbox') return;
      const el = document.getElementById('col-' + id);
      if (el) {
        el.innerHTML = '';
        colMap.set(id, document.createDocumentFragment());
      }
    });

    const q = (Store.runtime.query || '').trim().toLowerCase();
    const winMap = Windows.read();
    const flow = Windows.flowMode();
    Store.cards.forEach(card => {
      if (q && !this.matchesQuery(card, q)) return;
      if (!colMap.has(card.category)) return;
      const targetId = card.category;
      const fragment = colMap.get(targetId);
      const sz = flow ? 'm' : Windows.sizeOf(winMap[targetId]);
      if (fragment) fragment.appendChild(this.createCardElement(card, sz));
    });

    colMap.forEach((fragment, id) => {
      const el = document.getElementById('col-' + id);
      if (el) el.appendChild(fragment);
      // B7：搜索时自动淡化命中 0 张的橱窗，让有结果的橱窗一眼跳出来
      const winEl = document.getElementById('column-container-' + id);
      if (winEl) winEl.classList.toggle('win-empty-match', !!q && el && el.children.length === 0);
    });

    this.renderInboxSidebar();
    this.updateUIStats();
    this.updateBulkBar();
  },

  /** 列表视图通用筛选 + 排序（供 renderListBoard、翻卡、全选共享同一份结果） */
  getFilteredListCards() {
    const q = (Store.runtime.query || '').trim().toLowerCase();
    const f = Store.runtime.filters || {};
    const colName = new Map((Store.columns || []).map(c => [c.id, c.name]));
    const matched = (Store.cards || []).filter(c => {
      if (q && !this.matchesQuery(c, q)) return false;
      if (f.col) {
        const cid = (c.category === 'Inbox' || colName.has(c.category)) ? c.category : 'Inbox';
        if (cid !== f.col) return false;
      }
      if (f.status && String(c.bnStatus || 'Pending').toLowerCase() !== String(f.status).toLowerCase()) return false;
      if (f.bn === 'missing') {
        const v = String(c.secondBn || '').trim();
        if (v && v !== 'Open' && v !== 'None') return false;
      } else if (f.bn === 'assigned') {
        const v = String(c.secondBn || '').trim();
        if (!v || v === 'Open' || v === 'None') return false;
      }
      if (f.host && String(c.host || 'Unknown').trim().toLowerCase() !== String(f.host).trim().toLowerCase()) return false;
      if (f.secondBn && String(c.secondBn || '').trim().toLowerCase() !== String(f.secondBn).trim().toLowerCase()) return false;
      return true;
    });

    const sortMode = Store.runtime.listSort || 'window';
    const order = new Map([['Inbox', 0]]);
    (Store.columns || []).forEach((c, i) => order.set(c.id, i + 1));
    const cards = matched.slice();

    if (sortMode === 'newest') {
      cards.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    } else if (sortMode === 'star_desc') {
      cards.sort((a, b) => Utils.maxStar(b) - Utils.maxStar(a));
    } else if (sortMode === 'submitted_asc') {
      cards.sort((a, b) => String(a.submitted || '9999').localeCompare(String(b.submitted || '9999')));
    } else if (sortMode === 'submitted_desc') {
      cards.sort((a, b) => String(b.submitted || '').localeCompare(String(a.submitted || '')));
    } else if (sortMode === 'plays_desc') {
      cards.sort((a, b) => (Number(b.playCount) || 0) - (Number(a.playCount) || 0));
    } else if (sortMode === 'favs_desc') {
      cards.sort((a, b) => (Number(b.favouriteCount) || 0) - (Number(a.favouriteCount) || 0));
    } else if (sortMode === 'title_asc') {
      cards.sort((a, b) => String(a.title || '').localeCompare(String(b.title || '')));
    } else {
      cards.sort((a, b) => (order.get(a.category) ?? 99) - (order.get(b.category) ?? 99));
    }
    return cards;
  },

  renderListChipsHtml() {
    const f = Store.runtime.filters || {};
    const chips = [];
    const colName = new Map((Store.columns || []).map(c => [c.id, c.name]));
    if (f.col) chips.push({ k: 'col', label: 'Window: ' + (f.col === 'Inbox' ? 'Inbox' : (colName.get(f.col) || f.col)) });
    if (f.status) chips.push({ k: 'status', label: 'Status: ' + f.status });
    if (f.bn === 'missing') chips.push({ k: 'bn', label: '2nd BN: Missing' });
    if (f.bn === 'assigned') chips.push({ k: 'bn', label: '2nd BN: Assigned' });
    if (f.host) chips.push({ k: 'host', label: 'Host: ' + f.host });
    if (f.secondBn) chips.push({ k: 'secondBn', label: '2nd BN: ' + f.secondBn });
    if (!chips.length && (Store.runtime.listSort || 'window') === 'window') return '';
    return chips.map(ch =>
      `<span class="filter-chip">${App.esc(ch.label)}<button type="button" onclick="Actions.setListFilter(${App.js(ch.k)}, '')" aria-label="Remove filter">×</button></span>`
    ).join('') + `<button type="button" class="filter-reset" onclick="Actions.resetListFilters()">Reset</button>`;
  },

  /**
   * 列表视图：左侧一条带筛选/排序/多选的总表，右侧可交互统计浮窗。
   */
  renderListBoard(onlyRows) {
    const board = document.getElementById('board');
    if (!board) return;
    if (!onlyRows) this.applyBoardMode();
    this.renderInboxSidebar();
    Actions.hidePeek();

    const q = (Store.runtime.query || '').trim().toLowerCase();
    const f = Store.runtime.filters || {};
    const sortMode = Store.runtime.listSort || 'window';
    const total = Store.cards.length;
    const cards = this.getFilteredListCards();

    const colName = new Map((Store.columns || []).map(c => [c.id, c.name]));
    const colOf = c => (c.category === 'Inbox' ? 'Inbox' : colName.get(c.category) || 'Uncategorized');

    const rows = cards.map(card => {
      const color = Utils.getTagColor(card.bnStatus || 'Pending');
      const hasBn = card.secondBn && card.secondBn !== 'Open' && card.secondBn !== 'None';
      const sub = Utils.highlight(card.host || 'Unknown', q) +
        (hasBn ? ` · 2nd ${Utils.highlight(card.secondBn, q)}` : '');
      const sel = Store.runtime.selected.has(String(card.id));
      const hasMemo = Store.config.isAdmin && card.memo && String(card.memo).trim();
      const id = App.esc(card.id);
      const idJs = App.js(card.id);
      return `<div class="lrow${sel ? ' selected' : ''}" id="lrow-${id}" data-id="${id}" role="button" tabindex="0"
                onclick="Actions.onListRowClick(event, ${idJs})"
                onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();Actions.onListRowClick(event, ${idJs})}">
        <span class="lrow-check" aria-hidden="true">${Ico('check', 11)}</span>
        <span class="lrow-cover">${App.coverImgHtml(card.coverUrl, 'list', 'lrow-cover-img')}</span>
        <span class="lrow-main">
          <span class="lrow-title">${Utils.highlight(card.title, q)}${hasMemo ? `<span class="lrow-memo-ico" title="Has private note">${Ico('note', 12)}</span>` : ''}</span>
          <span class="lrow-sub">${sub}</span>
        </span>
        <span class="lrow-tags">
          <span class="lrow-col">${App.esc(colOf(card))}</span>
          <span class="lrow-status"><i style="background:${color}"></i>${App.esc(card.bnStatus || 'Pending')}</span>
        </span>
      </div>`;
    }).join('');

    const sortLabels = {
      window: 'by window order',
      newest: 'newest request',
      star_desc: 'highest SR',
      submitted_asc: 'earliest upload',
      submitted_desc: 'newest upload',
      plays_desc: 'most played',
      favs_desc: 'most favourited',
      title_asc: 'title A–Z'
    };
    const filtered = q || Actions.hasActiveFilters();
    const metaText = `${cards.length} cards${filtered ? ` / ${total} total` : ''} · ${sortLabels[sortMode] || 'by window order'}`;
    const chipsHtml = this.renderListChipsHtml();

    if (onlyRows) {
      const rowsEl = board.querySelector('.list-rows');
      const metaEl = board.querySelector('.list-meta');
      const chipsEl = board.querySelector('#listChips');
      if (rowsEl && metaEl) {
        rowsEl.innerHTML = rows || '<div class="list-empty">No matching cards</div>';
        metaEl.textContent = metaText;
        if (chipsEl) { chipsEl.innerHTML = chipsHtml; chipsEl.hidden = !chipsHtml; }
        const sCol = document.getElementById('listFilterCol'); if (sCol) sCol.value = f.col || '';
        const sSt = document.getElementById('listFilterStatus'); if (sSt) sSt.value = f.status || '';
        const sBn = document.getElementById('listFilterBn'); if (sBn) sBn.value = f.bn || '';
        const sSort = document.getElementById('listSort'); if (sSort) sSort.value = sortMode;
        Stats.render();
        this.updateBulkBar();
        return;
      }
    }

    const colOpts = '<option value="">All windows</option><option value="Inbox">Inbox</option>' +
      (Store.columns || []).map(c => `<option value="${App.esc(c.id)}"${f.col === c.id ? ' selected' : ''}>${App.esc(c.name)}</option>`).join('');
    const stOpts = '<option value="">All statuses</option>' +
      (Store.tags || []).map(t => `<option value="${App.esc(t.name)}"${f.status === t.name ? ' selected' : ''}>${App.esc(t.name)}</option>`).join('');

    board.innerHTML = `
      <div class="list-panel">
        <div class="list-head">
          <span class="list-title">All cards</span>
          <span class="list-meta">${metaText}</span>
        </div>
        <div class="list-controls">
          <select id="listFilterCol" class="list-ctl" aria-label="Filter by window" onchange="Actions.setListFilter('col', this.value)">${colOpts}</select>
          <select id="listFilterStatus" class="list-ctl" aria-label="Filter by status" onchange="Actions.setListFilter('status', this.value)">${stOpts}</select>
          <select id="listFilterBn" class="list-ctl" aria-label="Filter by 2nd BN" onchange="Actions.setListFilter('bn', this.value)">
            <option value=""${!f.bn ? ' selected' : ''}>All 2nd BN</option>
            <option value="missing"${f.bn === 'missing' ? ' selected' : ''}>Missing 2nd BN</option>
            <option value="assigned"${f.bn === 'assigned' ? ' selected' : ''}>2nd BN assigned</option>
          </select>
          <select id="listSort" class="list-ctl list-ctl-sort" aria-label="Sort cards" onchange="Actions.setListSort(this.value)">
            <option value="window"${sortMode === 'window' ? ' selected' : ''}>Sort: Window order</option>
            <option value="newest"${sortMode === 'newest' ? ' selected' : ''}>Sort: Latest request</option>
            <option value="star_desc"${sortMode === 'star_desc' ? ' selected' : ''}>Sort: Highest SR</option>
            <option value="submitted_asc"${sortMode === 'submitted_asc' ? ' selected' : ''}>Sort: Earliest upload</option>
            <option value="submitted_desc"${sortMode === 'submitted_desc' ? ' selected' : ''}>Sort: Newest upload</option>
            <option value="plays_desc"${sortMode === 'plays_desc' ? ' selected' : ''}>Sort: Most played</option>
            <option value="favs_desc"${sortMode === 'favs_desc' ? ' selected' : ''}>Sort: Most favourited</option>
            <option value="title_asc"${sortMode === 'title_asc' ? ' selected' : ''}>Sort: Title A–Z</option>
          </select>
        </div>
        <div class="list-chips" id="listChips"${chipsHtml ? '' : ' hidden'}>${chipsHtml}</div>
        <div class="list-rows">${rows || '<div class="list-empty">No matching cards</div>'}</div>
      </div>
      ${Stats.windowHTML()}`;
    if (f.col === 'Inbox') {
      const sCol = document.getElementById('listFilterCol');
      if (sCol) sCol.value = 'Inbox';
    }
    Stats.mount();
    this.updateBulkBar();
  },

  /** 顶栏搜索：标题 / 作者 / 2nd BN / 难度名 / 标签 里都能命中；空格分隔的多个词要求全部命中 */
  matchesQuery(card, q) {
    const terms = String(q || '').split(/\s+/).filter(Boolean);
    if (!terms.length) return true;
    const parts = [card.title, card.host, card.secondBn, card.bnStatus, card.category];
    if (Array.isArray(card.diffs)) card.diffs.forEach(d => parts.push(d.version));
    const hay = parts.filter(v => typeof v === 'string').join(' ').toLowerCase();
    return terms.every(t => hay.includes(t));
  },

  // ---- 多选工具栏 ----
  ensureBulkBar() {
    if (document.getElementById('bulkBar')) return;
    const bar = document.createElement('div');
    bar.id = 'bulkBar';
    bar.className = 'bulk-bar';
    bar.innerHTML =
      '<span class="bulk-count" id="bulkCount">0 selected</span>' +
      '<select class="bulk-select" id="bulkStatus" onchange="Actions.bulkSetStatus(this.value)"></select>' +
      '<select class="bulk-select" id="bulkMove" onchange="Actions.bulkMoveTo(this.value)"></select>' +
      '<button class="bulk-btn danger" onclick="Actions.bulkDeleteSelected()">Delete</button>' +
      '<button class="bulk-btn" onclick="Actions.selectAllCards()">Select all</button>' +
      '<button class="bulk-btn" onclick="Actions.clearSelection()">Cancel</button>';
    document.body.appendChild(bar);
  },

  updateBulkBar() {
    if (!Store.config.isAdmin) return;
    this.ensureBulkBar();

    const bar = document.getElementById('bulkBar');
    if (!bar) return;

    const n = Store.runtime.selected.size;
    bar.classList.toggle('visible', Store.runtime.selectMode || n > 0);

    const cnt = document.getElementById('bulkCount');
    if (cnt) cnt.textContent = n ? `${n} selected` : 'Click cards to select';

    const st = document.getElementById('bulkStatus');
    if (st) {
      st.innerHTML = '<option value="">Change status…</option>' + (Store.tags || []).map(t =>
        `<option value="${App.esc(t.name)}">${App.esc(t.name)}</option>`).join('');
      st.disabled = n === 0;
    }

    const mv = document.getElementById('bulkMove');
    if (mv) {
      mv.innerHTML = '<option value="">Move to…</option><option value="Inbox">Inbox</option>' +
        Store.columns.map(c => `<option value="${App.esc(c.id)}">${App.esc(c.name)}</option>`).join('');
      mv.disabled = n === 0;
    }

    const btn = document.getElementById('selectModeBtn');
    if (btn) btn.classList.toggle('active', Store.runtime.selectMode);
  },

  createCardElement(data, winSize) {
    const div = document.createElement('div');
    div.className = 'card';
    div.id = 'card-' + data.id;

    if (Store.config.isAdmin) {
      div.addEventListener('pointerdown', DragDrop.onPointerDown);
      div.addEventListener('dragstart', (e) => e.preventDefault());
    }

    div.dataset.id = String(data.id);
    if (Store.runtime.selected.has(String(data.id))) div.classList.add('selected');

    div.onclick = (e) => {
      if (DragDrop.shouldSuppressClick()) return;
      // 多选模式下（或按着 Ctrl/Cmd/Shift）点击 = 选中，不打开详情
      if (Store.runtime.selectMode || e.ctrlKey || e.metaKey || e.shiftKey) {
        Actions.toggleSelect(data.id, e);
        return;
      }
      Actions.toggleDetails(e, data.id);
    };
    div.onmouseenter = () => Actions.fillCardDetails(data.id);

    const statusConfig = (Store.tags || []).find(t => t.name === data.bnStatus) ||
      { name: data.bnStatus || 'Pending', color: '#555555' };
    const bnName = (data.secondBn && data.secondBn !== 'Open' && data.secondBn !== 'None') ? data.secondBn : 'None';
    const isBnEmpty = bnName === 'None';

    const diffsHtml = (data.diffs || []).map(d =>
      `<div class="diff-square" style="background:${Utils.getStarColor(d.star)};color:${Utils.getStarColor(d.star)}" title="${App.esc('[' + Number(d.star).toFixed(2) + '] ' + d.version)}"></div>`
    ).join('');

    const id = App.esc(data.id);
    const idJs = App.js(data.id);
    const q = (Store.runtime.query || '').trim();
    const coverImg = App.coverImgHtml(data.coverUrl, winSize === 's' ? 'list' : 'card', 'card-cover-img');
    const titleEsc = App.esc(data.title);
    const titleHtml = Utils.highlight(data.title, q);
    const hostHtml = Utils.highlight(data.host || 'Unknown Host', q);
    const tagStyle = Utils.tagVars(statusConfig.color);
    const hasMemo = Store.config.isAdmin && data.memo && String(data.memo).trim();

    div.innerHTML = `
      <div class="card-bg-layer">${coverImg}${hasMemo ? `<span class="card-memo-badge" title="Has private note">${Ico('note', 11)}</span>` : ''}</div>
      <div class="diff-bar-container">${diffsHtml}</div>

      <div class="card-ctx-menu" id="menu-${id}"
           onmouseleave="Actions.scheduleCloseMenu(${idJs})" onmouseenter="Actions.cancelCloseMenu()">
        <div class="ctx-item" onclick="Actions.openDetailModal(${idJs})">
          <span class="ctx-icon">${Ico('search', 13)}</span> Details
        </div>
        <div class="ctx-item admin-only" onclick="Actions.refreshCard(${idJs}, this.closest('.card').querySelector('.card-act.more'))">
          <span class="ctx-icon">${Ico('sync', 13)}</span> Sync
        </div>
        <div class="ctx-item admin-only" onclick="Actions.editSecondBn(${idJs}, ${App.js(bnName)})">
          <span class="ctx-icon">${Ico('user', 13)}</span> Set 2nd BN
        </div>
        <div class="divider"></div>
        <div class="ctx-item danger admin-only" onclick="Actions.deleteCard(${idJs})">
          <span class="ctx-icon">${Ico('close', 13)}</span> Delete
        </div>
      </div>

      <div class="card-content">
        <div class="card-title" title="${titleEsc}">${titleHtml}</div>
        <div class="card-host">${hostHtml}</div>
        <div class="card-footer-actions">
          ${isBnEmpty
            ? `<div class="bn-pill second-bn bn-empty"
                    title="${Store.config.isAdmin ? 'Set 2nd BN' : 'No 2nd BN yet'}"${Store.config.isAdmin
                      ? ` onclick="event.stopPropagation(); Actions.editSecondBn(${idJs}, 'None')"`
                      : ''}>
                 <span class="bn-pill-label">2nd:</span>None
               </div>`
            : `<div class="bn-pill second-bn bn-filled" title="2nd BN: ${App.esc(bnName)}"
                    onclick="event.stopPropagation()">
                 <span class="bn-pill-label"${Store.config.isAdmin
                   ? ` title="Edit 2nd BN" onclick="event.stopPropagation(); Actions.editSecondBn(${idJs}, ${App.js(bnName)})"`
                   : ''}>2nd:</span>
                 <a class="bn-pill-link"
                    href="https://osu.ppy.sh/users/${encodeURIComponent(String(data.secondBn).trim())}"
                    target="_blank" rel="noopener noreferrer"
                    title="Open ${App.esc(bnName)} on osu!"
                    draggable="false"
                    onclick="event.stopPropagation()">${App.esc(bnName)}</a>
               </div>`}
          <div class="bn-pill status-tag"
               style="${tagStyle}; ${Store.config.isAdmin ? 'cursor:pointer' : ''}"
               ${Store.config.isAdmin ? `role="button" tabindex="0" aria-haspopup="menu" title="Change status" onclick="event.stopPropagation(); Actions.openStatusMenu(event, ${idJs})" onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();event.stopPropagation();Actions.openStatusMenu(event, ${idJs});}"` : ''}>
            ${App.esc(statusConfig.name)}
          </div>
          <div class="card-actions admin-only">
            <button class="card-act more" title="More actions"
                    onclick="event.stopPropagation(); Actions.toggleCardMenu(${idJs})"
                    onmouseleave="Actions.scheduleCloseMenu(${idJs})" onmouseenter="Actions.cancelCloseMenu()">${Ico('more', 14)}</button>
          </div>
        </div>
      </div>
      <div class="card-details-overlay" id="details-overlay-${id}"></div>
    `;

    return div;
  },

  getDiffListHtml(data) {
    if (!data || !data.diffs) return '';
    return data.diffs.map(d => `
      <div class="detail-row">
        <div class="detail-dot" style="background:${Utils.getStarColor(d.star)}"></div>
        <div class="detail-star">${Number(d.star || 0).toFixed(2)}</div>
        <div class="detail-ver">${App.esc(d.version)}</div>
      </div>
    `).join('');
  },

  updateUIStats() {    const allCols = Store.columns.concat([{ id: 'Inbox' }]);
    allCols.forEach(col => {
      const container = document.getElementById('col-' + col.id);
      const countBadge = document.getElementById('count-' + col.id);
      if (container && countBadge) {
        const count = container.querySelectorAll(':scope > .card').length;
        countBadge.innerText = count;
        countBadge.style.opacity = count === 0 ? '0.3' : '1';
      }
    });
    this.updateColumnPreviews();
  },

  updateColumnPreviews() {
    this.allColumnIds().forEach(colId => {
      const container = document.getElementById('preview-' + colId);
      if (!container) return;

      const cards = Store.cards.filter(c => c.category === colId);
      if (!cards.length) {
        container.innerHTML = '<div class="preview-empty"></div>';
        return;
      }

      const limit = 8;
      const remaining = cards.length - limit;
      container.innerHTML = cards.slice(0, limit).map((card, idx) => {
        const isLast = (idx === limit - 1) && remaining > 0;
        return `<div class="preview-thumb" style="background-image: ${App.cssUrl(card.coverUrl)};">
          ${isLast ? `<div class="preview-more-overlay">+${remaining + 1}</div>` : ''}
        </div>`;
      }).join('');
    });
  },

  // ---- 背景 ----
  /** 解析背景配置：'none' 无图，'' 跟随当前风格默认（内置动效或环境覆盖），'anim:*' 内置动效，其余校验安全 URL */
  resolveBgUrl(rawUrl, style) {
    const raw = String(rawUrl || '').trim();
    if (raw === 'none') return '';
    if (Theme.isStyleDefaultBg(raw)) return Theme.defaultBg(style);
    if (Theme.animKind(raw)) return raw;
    return App.safeUrl(raw);
  },

  applyBgStyles(c) {
    const cfg = c || {};
    const resolved = this.resolveBgUrl(cfg.url);
    const animKind = Theme.animKind(resolved);
    const url = animKind ? '' : resolved;
    const dim = Math.min(96, Math.max(20, Number(cfg.dim) || 55));
    document.body.style.backgroundImage = url ? App.cssUrl(url) : 'none';
    document.body.style.backgroundPosition = cfg.position || 'center';
    document.body.style.backgroundSize = cfg.size || 'cover';
    document.documentElement.style.setProperty('--bg-blur', (Number(cfg.blur) || 0) + 'px');
    document.documentElement.style.setProperty('--bg-dim', dim + '%');
    const animEl = document.getElementById('bgAnim');
    if (animEl) {
      if (animKind) animEl.dataset.anim = animKind;
      else animEl.removeAttribute('data-anim');
    }
    // 有图片才启用遮罩层；内置纯 CSS 动效则启用 has-anim-bg 让透明画布透出动效
    document.body.classList.toggle('has-bg', !!url);
    document.body.classList.toggle('has-anim-bg', !!animKind);
  },

  /** 设置面板里的背景图网格（Theme Default + None + 2 套纯 CSS 动效 + 内置素材 + 服务端 EXTRA_BG_PRESETS） */
  renderBgGrid(current) {
    const grid = document.getElementById('bgGrid');
    if (!grid) return;
    const cur = String(current || '').trim();
    const isDefault = Theme.isStyleDefaultBg(cur);
    const defBg = Theme.defaultBg();
    const defAnim = Theme.animKind(defBg);
    const extra = Array.isArray(Theme.extraBgs) ? Theme.extraBgs : [];
    const mergedBuiltins = BUILTIN_BG.slice();
    extra.forEach(it => {
      if (!mergedBuiltins.some(b => b.url === it.url)) mergedBuiltins.push(it);
    });
    const items = [
      { url: '', name: 'Theme Default', anim: defAnim, preview: defAnim ? '' : defBg, active: isDefault },
      { url: 'none', name: 'None', none: true, active: cur === 'none' }
    ]
      .concat(ANIM_BG.map(it => ({ ...it, active: cur === it.url })))
      .concat(mergedBuiltins.map(it => ({ ...it, active: cur === it.url })));

    grid.innerHTML = items.map(it => {
      const imgUrl = it.preview || (!it.none && !it.anim && it.url ? it.url : '');
      const animCls = it.anim ? ` bg-tile-anim bg-tile-anim-${App.esc(it.anim)}` : '';
      const style = imgUrl ? ` style="background-image:${App.cssUrl(imgUrl)}"` : '';
      return `<button type="button" class="bg-tile${it.none ? ' bg-tile-none' : ''}${animCls}${it.active ? ' active' : ''}"` +
        `${style} data-url="${App.esc(it.url)}" onclick="Actions.pickBg(this, ${App.js(it.url)})"` +
        ` title="${App.esc(it.name)}"><span class="bg-tile-name">${App.esc(it.name)}</span></button>`;
    }).join('');
  },

  updateSettingsForm(c) {
    const cfg = c || {};
    const set = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
    set('bgUrlInput', cfg.url || '');
    set('bgBlurInput', cfg.blur || 12);
    set('bgDimInput', cfg.dim || 55);
    set('bgPosInput', cfg.position || 'center');
    set('bgSizeInput', cfg.size || 'cover');
    this.renderBgGrid(cfg.url || '');
    this.syncAccentSwatches();
    // 打开面板时以「已保存」的值为准，取消时回滚到这里
    Store.runtime.savedBg = cfg;
    Store.runtime.savedIcon = cfg.icon || '';
    this.applyIcon(cfg.icon || '');
  },

  /** 左上角应用图标：空字符串 = osu! 默认圆环；data URL / 站内路径 / http(s) = 自定义图 */
  applyIcon(icon) {
    const raw = String(icon == null ? '' : icon).trim();
    const ok = /^data:image\//i.test(raw) || /^https?:\/\//i.test(raw) || /^\/[^\/\\\s]/.test(raw);
    const url = ok ? raw : '';
    Store.runtime.icon = url;
    [['logoMark', 'logoCustom'], ['iconPreview', 'iconPreviewImg']].forEach(pair => {
      const mark = document.getElementById(pair[0]);
      const img = document.getElementById(pair[1]);
      if (!mark || !img) return;
      if (url) {
        img.src = url;
        img.hidden = false;
        mark.classList.add('has-image');
      } else {
        img.removeAttribute('src');
        img.hidden = true;
        mark.classList.remove('has-image');
      }
    });
  },

  formatSiteTitleHtml(title) {
    const safe = App.esc(String(title || 'BN log').trim() || 'BN log');
    return safe.replace(/\bBN\b/, '<em>BN</em>');
  },

  applySiteTitle(customTitle, defaultTitle) {
    if (typeof defaultTitle === 'string' && defaultTitle.trim()) {
      Store.runtime.defaultSiteTitle = defaultTitle.trim();
    }
    if (typeof customTitle === 'string') {
      Store.runtime.siteTitle = customTitle.trim();
    }
    const effective = (Store.runtime.siteTitle || Store.runtime.defaultSiteTitle || 'BN log').trim() || 'BN log';
    const el = document.getElementById('siteTitle');
    if (el) {
      el.innerHTML = this.formatSiteTitleHtml(effective);
      el.classList.toggle('editable', !!Store.config.isAdmin);
      el.title = Store.config.isAdmin ? 'Double-click to edit title' : effective;
    }
    const mark = document.getElementById('logoMark');
    if (mark) mark.title = effective;
    document.title = effective;
  },

  /** index.html 的滑杆/下拉框调的就是这个（旧版缺这个函数，调一次报一次错） */
  previewBgSettings() {
    this.syncRangeValues();
    this.syncBgDependentControls();
    this.applyBgStyles({
      url: document.getElementById('bgUrlInput').value,
      blur: document.getElementById('bgBlurInput').value,
      dim: document.getElementById('bgDimInput').value,
      position: document.getElementById('bgPosInput').value,
      size: document.getElementById('bgSizeInput').value
    });
  },

  /** 背景为 None 或纯 CSS 动效时禁用仅对图片生效的模糊/暗化/位置/缩放等参数 */
  syncBgDependentControls() {
    const resolved = this.resolveBgUrl(((document.getElementById('bgUrlInput') || {}).value || '').trim());
    const disabled = !resolved || !!Theme.animKind(resolved);
    document.querySelectorAll('#bgModal .bg-dep').forEach(el => {
      el.classList.toggle('is-disabled', disabled);
      el.querySelectorAll('input, select').forEach(inp => { inp.disabled = disabled; });
    });
  },

  /** 滑杆旁边显示当前值：以前只能靠猜 */
  syncRangeValues() {
    const blur = document.getElementById('bgBlurInput');
    const dim = document.getElementById('bgDimInput');
    const blurOut = document.getElementById('bgBlurValue');
    const dimOut = document.getElementById('bgDimValue');
    if (blur && blurOut) blurOut.textContent = `${blur.value} px`;
    if (dim && dimOut) dimOut.textContent = `${dim.value}%`;
  }
};

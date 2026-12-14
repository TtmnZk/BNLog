// ---------------------------------------------------------------- 1. Store
const Store = {
  cards: [],
  columns: [],
  tags: [],
  requestForms: [],
  config: {
    view: 'grid',
    isAdmin: false,
    isVerified: false,
    userRole: 'guest',
    userName: '',
    nextRequestAt: 0,
    sidebarCollapsed: false
  },
  runtime: {
    activeCardId: null,
    detailId: null,
    diffsData: [],
    menuTimer: null,
    syncing: false,
    syncCancel: false,
    booted: false,
    selectMode: false,          // 多选模式
    selected: new Set(),        // 已选卡片 id（string）
    bulkBusy: false,
    pendingCount: 0,            // 仅管理员：待审核请求数量
    pendingRequests: [],        // 仅管理员：待审核卡片列表
    pendingLoaded: false,
    reqChannel: '',             // Special Form 当前频道 ID
    reqGenre: '',               // 当前表单的预设单选标签（零自由输入）
    reqFilter: 'all',           // 管理员审核队列频道筛选：all | <formId>
    pendingIntent: '',          // 深链（?request=...）待跳转频道
    rfDraft: [],                // Manage Request Forms 编辑草稿
    rfActiveIdx: 0,             // 当前选中的草稿索引
    peekTimer: null,            // 缩略图难度浮层的隐藏计时器
    peekShowTimer: null,        // 「停稳 180ms 才弹」的延迟计时器
    peekResumeTimer: null,      // 滚动冷却结束后的重新检测
    peekCoolUntil: 0,           // 冷却截止时间戳（滚动期间不弹）
    ptrX: 0,
    ptrY: 0,                    // 最后一次鼠标位置（滚动停手后用它找光标下的卡）
    query: '',                  // 顶栏搜索关键词（按标题/作者/BN/难度名过滤）
    queryTimer: null,           // 搜索防抖
    filters: { col: '', status: '', bn: '', host: '', secondBn: '' }, // 列表与统计联动筛选
    listSort: 'window',         // 列表视图排序方式
    inboxGroup: (() => {        // 左侧 Inbox 分组/排序模式：newest | status | bn | star
      try {
        const v = localStorage.getItem('inbox_group');
        return (v === 'status' || v === 'bn' || v === 'star') ? v : 'newest';
      } catch (e) { return 'newest'; }
    })(),
    inboxCollapsed: new Set(),  // 左侧 Inbox 折叠的分组键
    memoDirty: false,           // 详情页 Memo 是否有未保存改动
    memoTimer: 0,               // Memo 自动保存防抖计时器
    siteTitle: '',              // 管理员自定义左上角标题（空 = 跟随 defaultSiteTitle）
    defaultSiteTitle: 'BN log', // 服务端环境（SITE_TITLE）下发的默认标题
    icon: '',                   // 当前生效的图标（data URL / URL），空 = osu! 默认
    savedIcon: '',              // 已保存的图标（取消时回滚用）
    savedBg: null               // 已保存的背景配置（取消时回滚用）
  }
};

// ---------------------------------------------------------------- 2. Utils
const Utils = {
  throttle(func, limit) {
    let inThrottle;
    return function () {
      const args = arguments;
      const context = this;
      if (!inThrottle) {
        func.apply(context, args);
        inThrottle = true;
        setTimeout(() => (inThrottle = false), limit);
      }
    };
  },

  formatTime(seconds) {
    const total = Number(seconds) || 0;
    const m = Math.floor(total / 60);
    const s = Math.round(total % 60);
    return `${m}:${String(s).padStart(2, '0')}`;
  },

  /** 大数字紧凑格式化（1.2M / 45.3K / 820） */
  formatNum(n) {
    const v = Number(n) || 0;
    if (v >= 1000000) return (v / 1000000).toFixed(v >= 10000000 ? 1 : 2).replace(/\.0+$/, '') + 'M';
    if (v >= 10000) return (v / 1000).toFixed(1).replace(/\.0$/, '') + 'K';
    return v.toLocaleString('en-US');
  },

  /** 取卡片最高星级（供列表排序 / 单橱窗排序使用） */
  maxStar(card) {
    if (!card || !Array.isArray(card.diffs) || !card.diffs.length) return 0;
    let m = 0;
    for (let i = 0; i < card.diffs.length; i++) {
      const s = Number(card.diffs[i].star) || 0;
      if (s > m) m = s;
    }
    return m;
  },

  /** 安全高亮搜索命中的关键词（先定位原文再分段 esc，绝不引入 XSS） */
  highlight(text, q) {
    const raw = String(text == null ? '' : text);
    const terms = String(q || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!terms.length) return App.esc(raw);
    const escaped = terms
      .slice()
      .sort((a, b) => b.length - a.length)
      .map(t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    const re = new RegExp('(' + escaped.join('|') + ')', 'ig');
    let out = '';
    let last = 0;
    let m;
    while ((m = re.exec(raw)) !== null) {
      if (m.index > last) out += App.esc(raw.slice(last, m.index));
      out += '<mark class="hl">' + App.esc(m[0]) + '</mark>';
      last = m.index + m[0].length;
      if (!m[0].length) break;
    }
    if (last < raw.length) out += App.esc(raw.slice(last));
    return out;
  },

  /**
   * osu! 官方星级色带（逐点取自官方 spectrum.png，0★ 蓝 → 2★ 薄荷 → 3★ 黄 → 5★ 红 → 6★ 紫 → 8★ 深蓝）
   * 9★ 以上官方是纯黑，深色卡片上会看不见，所以尾巴抬到深藏青。
   */
  getStarColor(star) {
    const s = Math.max(0, Number(star) || 0);
    const stops = [
      [0.0, [67, 146, 255]],
      [0.5, [71, 163, 255]],
      [1.0, [76, 182, 255]],
      [1.5, [79, 213, 241]],
      [2.0, [79, 255, 213]],
      [2.5, [124, 255, 80]],
      [3.0, [200, 246, 87]],
      [3.5, [248, 215, 95]],
      [4.0, [253, 153, 101]],
      [4.5, [255, 107, 107]],
      [5.0, [249, 77, 119]],
      [5.5, [217, 72, 159]],
      [6.0, [177, 76, 192]],
      [6.5, [123, 92, 213]],
      [7.0, [78, 76, 198]],
      [7.5, [52, 48, 178]],
      [8.0, [44, 40, 168]],
      [8.5, [38, 34, 158]],
      [9.0, [34, 30, 148]],
      [10.0, [30, 26, 140]]
    ];
    if (s <= stops[0][0]) return `rgb(${stops[0][1].join(',')})`;
    for (let i = 0; i < stops.length - 1; i++) {
      const a = stops[i], b = stops[i + 1];
      if (s >= a[0] && s < b[0]) {
        const p = (s - a[0]) / (b[0] - a[0]);
        const c = a[1].map((v, k) => Math.round(v + (b[1][k] - v) * p));
        return `rgb(${c.join(',')})`;
      }
    }
    return `rgb(${stops[stops.length - 1][1].join(',')})`;
  },

  getTagColor(name) {
    const t = (Store.tags || []).find(x => x.name === name);
    return t ? t.color : '#888888';
  },

  /**
   * 为状态胶囊计算深/浅主题下的可读前景色：
   * 原色亮度正常时原样使用；极暗色（如 #222）在深色主题下自动提亮，极亮色在浅色主题下自动压暗。
   */
  tagVars(hex) {
    const safe = /^#[0-9a-f]{3,8}$/i.test(hex || '') ? hex : '#555555';
    let h = safe.slice(1);
    if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    if (h.length < 6) return `--tag:${safe}`;
    const r = parseInt(h.slice(0, 2), 16);
    const g = parseInt(h.slice(2, 4), 16);
    const b = parseInt(h.slice(4, 6), 16);
    const lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
    const mix = (c, target, k) => Math.round(c + (target - c) * k);
    let dk = safe;
    let lt = safe;
    if (lum < 0.30) {
      const k = Math.min(0.68, (0.42 - lum) / 0.5);
      dk = `rgb(${mix(r, 232, k)},${mix(g, 236, k)},${mix(b, 244, k)})`;
    }
    if (lum > 0.72) {
      const k = Math.min(0.62, (lum - 0.52) / 0.5);
      lt = `rgb(${mix(r, 42, k)},${mix(g, 48, k)},${mix(b, 60, k)})`;
    }
    return `--tag:${safe};--tag-dk:${dk};--tag-lt:${lt}`;
  },

  /**
   * 全站唯一的反馈出口。所有提示都从这里出：成功、失败、可撤销的操作。
   * @param {string} msg 文案
   * @param {boolean|{error?:boolean,duration?:number,actionLabel?:string,onAction?:Function}} opts
   *        true 表示错误；对象可以带一个右侧按钮（撤销）
   */
  showToast(msg, opts) {
    const o = (typeof opts === 'object' && opts) || {};
    const isError = opts === true || !!o.error;
    let host = document.getElementById('toastHost');
    if (!host) {
      host = document.createElement('div');
      host.id = 'toastHost';
      host.className = 'toast-host';
      host.setAttribute('role', 'status');
      host.setAttribute('aria-live', 'polite');
      document.body.appendChild(host);
    }
    const t = document.createElement('div');
    t.className = 'toast' + (isError ? ' toast-error' : '');
    const text = document.createElement('span');
    text.className = 'toast-text';
    text.textContent = msg;
    t.appendChild(text);

    let timer = null;
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      clearTimeout(timer);
      t.classList.add('toast-out');
      setTimeout(() => t.remove(), 200);
    };
    if (o.actionLabel) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'toast-btn';
      b.textContent = o.actionLabel;
      b.onclick = () => { close(); if (o.onAction) o.onAction(); };
      t.appendChild(b);
    }
    host.appendChild(t);
    while (host.children.length > 3) host.firstElementChild.remove();
    timer = setTimeout(close, o.duration || (isError ? 4000 : 2600));
    return { close };
  },

  /**
   * 小输入浮层（替代 window.prompt）。返回 Promise<string|null>，null = 取消。
   * 单实例防重入 + 顶层 dialog-top（z-index: 5000，确保盖在详情弹窗之上）。
   */
  promptDialog(opts) {
    const o = opts || {};
    const existing = document.querySelector('.modal-overlay.ephemeral-dialog');
    if (existing) {
      const inp = existing.querySelector('.dlg-input');
      if (inp) { inp.focus(); inp.select(); }
      return Promise.resolve(null);
    }
    return new Promise(resolve => {
      const overlay = document.createElement('div');
      overlay.className = 'modal-overlay dialog-top ephemeral-dialog';
      overlay.setAttribute('role', 'dialog');
      overlay.setAttribute('aria-modal', 'true');
      overlay.style.display = 'flex';

      const box = document.createElement('div');
      box.className = 'modal';
      box.style.maxWidth = '380px';

      box.innerHTML = '' +
        '<div class="modal-head"><h2></h2>' +
        '<button class="modal-close" type="button" aria-label="Close">' +
        '<svg class="ico" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/></svg>' +
        '</button></div>' +
        '<div class="form-group"><label class="dlg-label"></label>' +
        '<input class="dlg-input" type="text" autocomplete="off" />' +
        '<div class="dlg-chips"></div></div>' +
        '<div class="modal-actions">' +
        '<button class="btn-text dlg-clear" type="button"></button>' +
        '<span style="flex:1"></span>' +
        '<button class="btn-text dlg-cancel" type="button">Cancel</button>' +
        '<button class="btn-primary dlg-ok" type="button"></button>' +
        '</div>';

      box.querySelector('h2').textContent = o.title || '';
      box.querySelector('.dlg-label').textContent = o.label || '';
      const input = box.querySelector('.dlg-input');
      input.value = o.value || '';
      input.placeholder = o.placeholder || '';
      box.querySelector('.dlg-ok').textContent = o.confirmText || 'Save';
      const clearBtn = box.querySelector('.dlg-clear');
      if (o.clearText) clearBtn.textContent = o.clearText; else clearBtn.remove();

      const chips = box.querySelector('.dlg-chips');
      if (o.suggestions && o.suggestions.length) {
        o.suggestions.forEach(name => {
          const c = document.createElement('button');
          c.type = 'button';
          c.className = 'dlg-chip';
          c.textContent = name;
          c.onclick = () => { input.value = name; input.focus(); };
          chips.appendChild(c);
        });
      } else {
        chips.remove();
      }

      let done = false;
      const finish = val => {
        if (done) return;
        done = true;
        document.removeEventListener('keydown', onKey, true);
        overlay.remove();
        resolve(val);
      };
      const onKey = ev => {
        if (ev.key === 'Escape') { ev.stopPropagation(); finish(null); }
        if (ev.key === 'Enter' && document.activeElement === input) { ev.preventDefault(); finish(input.value); }
      };
      document.addEventListener('keydown', onKey, true);
      box.querySelector('.modal-close').onclick = () => finish(null);
      box.querySelector('.dlg-cancel').onclick = () => finish(null);
      box.querySelector('.dlg-ok').onclick = () => finish(input.value);
      if (o.clearText) clearBtn.onclick = () => finish('');
      overlay.onclick = ev => { if (ev.target === overlay) finish(null); };

      overlay.appendChild(box);
      document.body.appendChild(overlay);
      setTimeout(() => { input.focus(); input.select(); }, 30);
    });
  },

  /** 确认浮层（替代 window.confirm）。返回 Promise<boolean>。 */
  confirmDialog(opts) {
    const o = opts || {};
    const existing = document.querySelector('.modal-overlay.ephemeral-dialog');
    if (existing) return Promise.resolve(false);
    return new Promise(resolve => {
      const overlay = document.createElement('div');
      overlay.className = 'modal-overlay dialog-top ephemeral-dialog';
      overlay.setAttribute('role', 'dialog');
      overlay.setAttribute('aria-modal', 'true');
      overlay.style.display = 'flex';
      const box = document.createElement('div');
      box.className = 'modal';
      box.style.maxWidth = '380px';
      box.innerHTML = '' +
        '<div class="modal-head"><h2></h2></div>' +
        '<div class="form-group"><p class="dlg-text"></p></div>' +
        '<div class="modal-actions"><span style="flex:1"></span>' +
        '<button class="btn-text dlg-cancel" type="button"></button>' +
        '<button class="btn-primary dlg-ok" type="button"></button></div>';
      box.querySelector('h2').textContent = o.title || 'Are you sure?';
      box.querySelector('.dlg-text').textContent = o.message || '';
      box.querySelector('.dlg-cancel').textContent = o.cancelText || 'Cancel';
      const ok = box.querySelector('.dlg-ok');
      ok.textContent = o.confirmText || 'Delete';
      if (o.danger) ok.style.background = 'var(--danger)';

      let done = false;
      const finish = val => {
        if (done) return;
        done = true;
        document.removeEventListener('keydown', onKey, true);
        overlay.remove();
        resolve(val);
      };
      const onKey = ev => { if (ev.key === 'Escape') { ev.stopPropagation(); finish(false); } };
      document.addEventListener('keydown', onKey, true);
      box.querySelector('.dlg-cancel').onclick = () => finish(false);
      ok.onclick = () => finish(true);
      overlay.onclick = ev => { if (ev.target === overlay) finish(false); };

      overlay.appendChild(box);
      document.body.appendChild(overlay);
      setTimeout(() => ok.focus(), 30);
    });
  },

  fail(e) {
    const msg = (e && (e.message || e)) || 'Something went wrong';
    Utils.showToast(msg, true);
    console.error('[BN log]', e);
  }
};

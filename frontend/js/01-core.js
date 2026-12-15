/**
 * ============================================================================
 *  osu! Board Manager — Scripts.html（优化版）
 * ----------------------------------------------------------------------------
 *  与旧版相比：
 *    · 首屏只发 1 次请求（apiBootstrap），原来是 apiGetConfig → apiGetColumns →
 *      apiLoadCards 三次串行，每次都是独立的 Apps Script 调用（1~3 秒）
 *    · 所有 innerHTML 插值都过 esc()，修掉"谱师/曲名里带 HTML 就能执行脚本"的 XSS
 *    · 每个写操作都有 failure 回调 + 乐观更新的回滚，不再静默失败
 *    · 批量 Sync 走服务端 apiSyncBatch 分批，不再一张卡一次往返
 *    · 拖拽后按服务端返回的 order 重排本地数据，保证前后端顺序一致
 *    · 补上 index.html 里被引用但从来没实现的 Actions.closeMenus / View.previewBgSettings
 * ============================================================================
 */

// ---------------------------------------------------------------- 基础工具
const App = {
  /** 调用后端 RPC：POST /api/rpc { fn, args } */
  call(fn) {
    const args = Array.prototype.slice.call(arguments, 1);
    return fetch('/api/rpc', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fn, args })
    }).then(async (res) => {
      let payload = null;
      try { payload = await res.json(); } catch (e) { payload = null; }
      if (!payload) throw new Error('Server returned an invalid response (HTTP ' + res.status + ')');
      if (!res.ok || payload.ok === false) throw new Error(payload.error || ('HTTP ' + res.status));
      return payload.data;
    });
  },

  /** HTML 转义：所有拼进 innerHTML 的文本都必须过这里 */
  esc(s) {
    return String(s === null || s === undefined ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  },

  /** 只允许 http(s) 和站内绝对路径（内置背景图），用于背景图 / 封面 / 链接 */
  safeUrl(u) {
    const s = String(u || '').trim();
    if (/^https?:\/\//i.test(s)) return s;
    if (/^\/[^\/\\\s]/.test(s)) return s;   // /bg/dusk.jpg：随应用一起分发的资源
    return '';
  },

  /** 图片 src 校验：允许 http(s)、站内路径及受限 base64 位图 data URL */
  safeImageSrc(u) {
    const s = String(u || '').trim();
    if (!s) return '';
    if (/^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(s)) return s;
    return App.safeUrl(s);
  },

  /**
   * 为 osu! 封面按展示场景选择更轻量的缩略图变体，大幅降低首屏与列表流量：
   *   'list' → list@2x.jpg（列表行 / S 档图标墙 / 统计缩略图）
   *   'card' → card@2x.jpg（M / L 档卡片封面）
   * 非 osu 封面或其它路径原样返回。
   */
  thumbUrl(u, variant) {
    const s = App.safeUrl(u);
    if (!s || !variant) return s;
    const target = variant === 'list' ? 'list@2x.jpg' : (variant === 'card' ? 'card@2x.jpg' : '');
    if (!target) return s;
    return s.replace(
      /^(https:\/\/assets\.ppy\.sh\/beatmaps\/\d+\/covers\/)cover(?:@2x)?\.jpg(\?.*)?$/i,
      `$1${target}$2`
    );
  },

  /** 懒加载封面 <img>（缩略图 404 时自动回退到原 coverUrl，避免黑框） */
  coverImgHtml(u, variant, cls) {
    const orig = App.safeUrl(u);
    if (!orig) return '';
    const src = App.thumbUrl(orig, variant) || orig;
    const fb = src !== orig ? ` data-fb="${App.esc(orig)}" onerror="if(this.dataset.fb){var s=this.dataset.fb;this.dataset.fb='';this.src=s;}"` : '';
    return `<img class="${cls || 'card-cover-img'}" src="${App.esc(src)}" alt="" loading="lazy" decoding="async" draggable="false"${fb}>`;
  },

  /** CSS url() 里再兜一层 */
  /**
   * 生成可直接放进 HTML 属性（style="..."）或 JS 属性赋值的 CSS url()。
   * 必须用单引号包 URL —— 双引号会和 style="..." 的引号打架，浏览器提前闭合属性，
   * URL 被拆成垃圾属性，背景图整条失效（卡片只剩底色，看起来是黑的）。
   * 同时把可能破坏 HTML 属性 / CSS 字符串 / url() 语法的字符编码掉。
   */
  cssUrl(u) {
    const s = App.safeUrl(u);
    if (!s) return 'none';
    const safe = s.replace(/["'()\\\s]/g, ch =>
      '%' + ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0'));
    return `url('${safe}')`;
  },

  /**
   * 把任意字符串安全地塞进内联事件属性里的 JS 表达式。
   * 先 JSON.stringify（得到带引号的合法 JS 字面量），再 HTML 转义（属性解析后会还原）。
   * 这样 onclick="f(${App.js(name)})" 里的引号、反斜杠、换行都不会破坏语法。
   */
  js(v) {
    return App.esc(JSON.stringify(String(v === null || v === undefined ? '' : v)));
  }
};

// ---------------------------------------------------------------- 图标（全部内联 SVG）
// 统一规则：24 格视区、1.8 描边、圆头圆角、currentColor。index.html 里的静态图标用同一套 path。
const ICONS = {
  chevLeft: '<path d="M14.5 6l-6 6 6 6"/>',
  chevRight: '<path d="M9.5 6l6 6-6 6"/>',
  chevDown: '<path d="M6 9.5l6 6 6-6"/>',
  more: '<circle cx="12" cy="5.2" r="1.7" fill="currentColor" stroke="none"/>' +
        '<circle cx="12" cy="12" r="1.7" fill="currentColor" stroke="none"/>' +
        '<circle cx="12" cy="18.8" r="1.7" fill="currentColor" stroke="none"/>',
  plus: '<path d="M12 5.5v13M5.5 12h13"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="M16.2 16.2l4.3 4.3"/>',
  sync: '<path d="M20.5 5.5v5h-5"/><path d="M3.5 18.5v-5h5"/>' +
        '<path d="M4.9 9.6A8 8 0 0 1 18.3 6.9l2.2 3.6"/><path d="M19.1 14.4A8 8 0 0 1 5.7 17.1l-2.2-3.6"/>',
  checkSquare: '<rect x="3.5" y="3.5" width="17" height="17" rx="3.5"/><path d="M8.5 12.4l2.6 2.6 4.6-5.2"/>',
  sliders: '<path d="M4 7.5h8.5M15 7.5h5M4 16.5h4M10.5 16.5h9.5"/><circle cx="13.8" cy="7.5" r="2"/><circle cx="8.3" cy="16.5" r="2"/>',
  user: '<circle cx="12" cy="8.5" r="3.6"/><path d="M5.5 20c0-3.4 2.9-5.8 6.5-5.8s6.5 2.4 6.5 5.8"/>',
  close: '<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>',
  note: '<path d="M5.5 4.5h13a1.5 1.5 0 0 1 1.5 1.5v9.2L15.2 20H5.5A1.5 1.5 0 0 1 4 18.5V6a1.5 1.5 0 0 1 1.5-1.5z"/><path d="M15 15v4.5M8 9h8M8 12.5h5"/>',
  sort: '<path d="M4.5 7h15M7.5 12h9M10.5 17h3"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>'
};

const Ico = (name, size) =>
  `<svg class="ico" width="${size || 16}" height="${size || 16}" viewBox="0 0 24 24" fill="none"` +
  ` stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"` +
  ` aria-hidden="true">${ICONS[name] || ''}</svg>`;

// ---------------------------------------------------------------- 外观常量
/** 内置背景图：随应用分发（bnlog/assets/bg → public/bg），完全不依赖外链 */
const BUILTIN_BG = [
  { url: '/bg/dusk.jpg', name: 'Dusk' },
  { url: '/bg/aurora.jpg', name: 'Aurora' },
  { url: '/bg/graphite.jpg', name: 'Graphite' },
  { url: '/bg/ember.jpg', name: 'Ember' }
];
/** 两套界面风格各自绑定的默认背景（公开仓默认纯 CSS 动效；可由服务端环境覆盖） */
const STYLE_DEFAULT_BG = {
  endfield: 'anim:endfield',
  classic:  'anim:classic'
};
/** 内置纯 CSS 动态背景预设（零外链、零额外请求） */
const ANIM_BG = [
  { url: 'anim:endfield', name: 'Grid Pulse', anim: 'endfield' },
  { url: 'anim:classic',  name: 'Aurora Flow', anim: 'classic' }
];

/** 强调色：按当前界面风格返回对应的 6 色色板（实际令牌在 styles.css / styles-classic.css） */
const ACCENTS_ENDFIELD = [
  { id: 'yellow',  color: '#fffa00', name: 'Signal Yellow' },
  { id: 'green',   color: '#00ffa2', name: 'Accent Green' },
  { id: 'ice',     color: '#20c0d0', name: 'Ice Cyan' },
  { id: 'fire',    color: '#f86038', name: 'Fire Orange' },
  { id: 'nature',  color: '#c0e050', name: 'Nature Lime' },
  { id: 'magenta', color: '#ff1aac', name: 'Signal Magenta' }
];
const ACCENTS_CLASSIC = [
  { id: 'blue',   color: '#4176e6', name: 'Deep Blue' },
  { id: 'violet', color: '#7c5cf0', name: 'Violet' },
  { id: 'teal',   color: '#0d9488', name: 'Teal' },
  { id: 'green',  color: '#16a34a', name: 'Green' },
  { id: 'amber',  color: '#d97706', name: 'Amber' },
  { id: 'rose',   color: '#e11d48', name: 'Rose' }
];

/** 主题与界面风格偏好：endfield / classic + dark / light / auto */
const Theme = {
  style() {
    try {
      const s = localStorage.getItem('ui_style');
      if (s === 'classic' || s === 'endfield') return s;
    } catch (e) {}
    return 'endfield';
  },
  accents(style) {
    return (style || Theme.style()) === 'classic' ? ACCENTS_CLASSIC : ACCENTS_ENDFIELD;
  },
  pref() {
    try {
      const t = localStorage.getItem('theme');
      if (t === 'light' || t === 'dark' || t === 'auto') return t;
    } catch (e) {}
    return 'dark';
  },
  resolve(pref) {
    const p = pref || Theme.pref();
    if (p === 'light' || p === 'dark') return p;
    try {
      return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
    } catch (e) { return 'dark'; }
  },
  accent(style) {
    const list = Theme.accents(style);
    try {
      const a = localStorage.getItem('accent');
      if (list.some(x => x.id === a)) return a;
    } catch (e) {}
    return (style || Theme.style()) === 'classic' ? 'blue' : 'yellow';
  },
  animKind(url) {
    const m = /^anim:(endfield|classic)$/.exec(String(url || '').trim());
    return m ? m[1] : '';
  },
  setDefaultBgs(map) {
    if (!map || typeof map !== 'object') return;
    const valid = v => {
      const s = String(v == null ? '' : v).trim();
      return s === 'none' || /^anim:(?:endfield|classic)$/.test(s) || /^https?:\/\//i.test(s) || /^\/[^\/\\\s]/.test(s);
    };
    if (map.endfield && valid(map.endfield)) STYLE_DEFAULT_BG.endfield = String(map.endfield).trim();
    if (map.classic && valid(map.classic)) STYLE_DEFAULT_BG.classic = String(map.classic).trim();
  },
  defaultBg(style) {
    return STYLE_DEFAULT_BG[(style || Theme.style()) === 'classic' ? 'classic' : 'endfield'];
  },
  extraBgs: [],
  setExtraBgs(list) {
    if (!Array.isArray(list)) { Theme.extraBgs = []; return; }
    const out = [];
    const seen = new Set();
    list.forEach(item => {
      if (!item || typeof item !== 'object') return;
      const u = App.safeUrl(item.url);
      const name = String(item.name || '').trim();
      if (!u || !name || seen.has(u)) return;
      seen.add(u);
      out.push({ url: u, name });
    });
    Theme.extraBgs = out;
  },
  isStyleDefaultBg(url) {
    return String(url || '').trim() === '';
  },
  applyStyle(style) {
    const st = style === 'classic' ? 'classic' : 'endfield';
    document.documentElement.dataset.style = st;
    document.documentElement.dataset.accent = Theme.accent(st);
    const link = document.getElementById('themeStylesheet');
    if (link) {
      const targetHref = st === 'classic' ? link.dataset.classic : link.dataset.endfield;
      const curHref = link.getAttribute('href');
      // 双缓冲热切换：保留旧样式表直到新样式表加载完毕，防止切页瞬间出现无样式闪烁
      if (targetHref && curHref === targetHref && Theme._pendingLink) {
        Theme._pendingLink.remove();
        Theme._pendingLink = null;
      } else if (targetHref && curHref !== targetHref) {
        const prevPending = Theme._pendingLink;
        if (prevPending && prevPending.dataset && prevPending.dataset.target === targetHref) {
          // 已经在加载目标样式表，等待 onload 即可
        } else {
          if (prevPending) prevPending.remove();
          const nextLink = document.createElement('link');
          nextLink.rel = 'stylesheet';
          nextLink.href = targetHref;
          nextLink.dataset.target = targetHref;
          nextLink.dataset.endfield = link.dataset.endfield || '';
          nextLink.dataset.classic = link.dataset.classic || '';
          Theme._pendingLink = nextLink;
          nextLink.onload = () => {
            if (Theme._pendingLink !== nextLink) { nextLink.remove(); return; }
            Theme._pendingLink = null;
            delete nextLink.dataset.target;
            const cur = document.getElementById('themeStylesheet');
            if (cur && cur !== nextLink) cur.remove();
            if (link !== nextLink && link.parentNode) link.remove();
            nextLink.id = 'themeStylesheet';
            if (typeof View !== 'undefined' && typeof View.fitWindowsToViewport === 'function') View.fitWindowsToViewport();
            if (typeof Stats !== 'undefined' && typeof Stats.reflow === 'function') Stats.reflow();
          };
          nextLink.onerror = () => {
            if (Theme._pendingLink === nextLink) Theme._pendingLink = null;
            nextLink.remove();
          };
          link.insertAdjacentElement('afterend', nextLink);
        }
      }
    }
    if (typeof View !== 'undefined' && typeof View.syncStyleSwitch === 'function') View.syncStyleSwitch();
    if (typeof View !== 'undefined' && typeof View.syncAccentSwatches === 'function') View.syncAccentSwatches();
    if (typeof View !== 'undefined' && typeof View.applyBgStyles === 'function') {
      const modal = document.getElementById('bgModal');
      const editing = modal && modal.style.display === 'flex';
      if (editing) {
        View.renderBgGrid((document.getElementById('bgUrlInput') || {}).value || '');
        View.previewBgSettings();
      } else {
        const saved = (typeof Store !== 'undefined' && Store.runtime && Store.runtime.savedBg) || {};
        View.applyBgStyles(saved);
      }
    }
    return st;
  }
};

/**
 * UI 偏好同步：主题 / 强调色 / 视图 / 侧栏 / 橱窗摆法 / 统计窗 / 手机端折叠
 * 原来只存 localStorage，换台电脑就全丢。现在 localStorage 仍是本机缓存（首帧不闪），
 * 管理员每次改动都防抖推给服务端（settings 的 ui 键），bootstrap 时下发覆盖本机。
 */
const UiSync = {
  _timer: 0,
  _pending: {},
  _cur: {},          // 服务端已知值：用来跳过多余的写请求
  _seen: 0,          // 服务端布局版本（ui._t）：访客轮询时判断有没有更新
  _bgSeen: 0,        // 服务端外观版本（bg._t）：背景图 / 模糊 / 压暗 / 图标
  _rfSeen: 0,        // 服务端 Special Request Forms 版本（requestFormsVer）
  _pollTimer: 0,
  _visBound: false,

  /** 记下服务端下发的值，之后 push 只发真正变了的键 */
  track(ui) { if (ui && typeof ui === 'object') Object.assign(this._cur, ui); },

  push(patch) {
    if (!Store.config.isAdmin) return;
    const dirty = {};
    let changed = false;
    Object.keys(patch || {}).forEach(k => {
      const next = patch[k];
      if (JSON.stringify(next) === JSON.stringify(this._cur[k])) return;
      this._cur[k] = next;
      dirty[k] = next;
      changed = true;
    });
    if (!changed) return;
    Object.assign(this._pending, dirty);
    clearTimeout(this._timer);
    this._timer = setTimeout(() => this.flush(), 600);
  },

  flush() {
    clearTimeout(this._timer);
    this._timer = 0;
    const patch = this._pending;
    this._pending = {};
    if (!Object.keys(patch).length) return;
    App.call('apiSaveUi', patch).catch(() => { /* 离线 / 无权限：本机照旧用 */ });
  },

  /** 服务端 → 本机：先写 localStorage（下次首帧的内联脚本直接命中），再由调用方应用 */
  apply(ui) {
    if (!ui || typeof ui !== 'object') return;
    this.track(ui);
    const put = (k, v) => {
      try { localStorage.setItem(k, typeof v === 'string' ? v : JSON.stringify(v)); } catch (e) {}
    };
    if (ui.style === 'endfield' || ui.style === 'classic') put('ui_style', ui.style);
    if (ui.theme) put('theme', ui.theme);
    if (ui.accent) put('accent', ui.accent);
    if (ui.view) put('board_view', ui.view);
    if (typeof ui.sidebar === 'boolean') put('sidebar_collapsed', String(ui.sidebar));
    if (ui.windows) put(Windows.KEY, ui.windows);
    if (ui.stats) {
      if (ui.stats.pos) put(Stats.KEY_POS, ui.stats.pos);
      // 空数组是合法的（管理员把模块全关了），也要照抄
      if (Array.isArray(ui.stats.mods)) put(Stats.KEY_MODS, ui.stats.mods);
    }
    if (ui.fold) put(Windows.FOLD_KEY, ui.fold);
    if (ui.deskFold) put(Windows.DESK_FOLD_KEY, ui.deskFold);
    if (typeof ui.defaultSiteTitle === 'string' && ui.defaultSiteTitle.trim()) {
      Store.runtime.defaultSiteTitle = ui.defaultSiteTitle.trim();
    }
    if (typeof ui.siteTitle === 'string') {
      Store.runtime.siteTitle = ui.siteTitle.trim();
    }
    const t = Number(ui._t) || 0;
    if (t > this._seen) this._seen = t;
  },

  /** 外观（settings 的 bg 键）：背景图 / 模糊 / 压暗 / 位置 / 尺寸 / 自定义图标 */
  applyBg(bg) {
    if (!bg || typeof bg !== 'object') return;
    if (bg.styleDefaults) Theme.setDefaultBgs(bg.styleDefaults);
    if (Array.isArray(bg.extraBgs)) Theme.setExtraBgs(bg.extraBgs);
    // 管理面板开着时别动：用户可能正在拉滑杆预览，轮询覆盖会让他以为滑杆坏了
    const modal = document.getElementById('bgModal');
    const editing = modal && modal.style.display === 'flex';
    const t = Number(bg._t) || 0;
    if (t > this._bgSeen) this._bgSeen = t;
    if (editing) return;
    Store.runtime.savedBg = bg;
    Store.runtime.savedIcon = bg.icon || '';
    View.applyBgStyles(bg);
    View.applyIcon(bg.icon || '');
    View.updateSettingsForm(bg);
  },

  /**
   * 所有端每 20 秒问一次服务端（管理员也问，但只跟外观；布局以他自己的推送为准）。
   * 切回前台立刻问一次 —— 后台标签不轮询，回来就补上。
   */
  startPolling() {
    clearInterval(this._pollTimer);
    if (!Store.runtime.booted) return;
    this._pollTimer = setInterval(() => this.poll(), 20000);
    if (!this._visBound) {
      this._visBound = true;
      document.addEventListener('visibilitychange', () => { if (!document.hidden) this.poll(); });
    }
  },

  poll() {
    if (document.hidden) return;
    App.call('apiGetPrefs').then(prefs => {
      const ui = prefs && prefs.ui;
      const bg = prefs && prefs.bg;
      const bgT = Number(bg && bg._t) || 0;
      if (bgT > this._bgSeen) this.applyBg(bg);
      if (prefs && Array.isArray(prefs.requestForms)) {
        const rfVer = Number(prefs.requestFormsVer) || 0;
        if (rfVer > this._rfSeen) {
          this._rfSeen = rfVer;
          Store.requestForms = prefs.requestForms;
          if (typeof Actions !== 'undefined' && typeof Actions.syncMapperRequestVisibility === 'function') {
            Actions.syncMapperRequestVisibility();
          }
          if (typeof Actions !== 'undefined' && typeof Actions.syncSettingsFormsSummary === 'function') {
            Actions.syncSettingsFormsSummary();
          }
        }
      }
      // 布局：管理员自己就是写的人，别拿服务端再盖回来
      if (Store.config.isAdmin) return;
      const t = Number(ui && ui._t) || 0;
      if (!t || t <= this._seen) return;
      this._seen = t;
      this.apply(ui);
      this.refresh();
    }).catch(() => { /* 离线：继续用本机缓存 */ });
  },

  /** 把刚同步到的布局铺到已经渲染好的页面上（保住滚动位置，别让正在看的人觉得页面跳了） */
  refresh() {
    Theme.applyStyle(Theme.style());
    document.documentElement.dataset.theme = Theme.resolve();
    document.documentElement.dataset.accent = Theme.accent();
    const board = document.getElementById('board');
    const keepTop = board ? board.scrollTop : 0;
    const saved = localStorage.getItem('board_view');
    const nextView = (saved === 'list' || saved === 'grid') ? saved : Store.config.view;
    if (nextView !== Store.config.view) Actions.switchView(nextView, false);
    else View.renderAll();
    const b2 = document.getElementById('board');
    if (b2) b2.scrollTop = keepTop;
    Store.config.sidebarCollapsed = localStorage.getItem('sidebar_collapsed') === 'true';
    if (!window.matchMedia('(max-width: 520px)').matches) {
      Actions.applySidebar(Store.config.sidebarCollapsed, false);
    }
    View.syncThemeSwitch();
    if (typeof View !== 'undefined' && typeof View.applySiteTitle === 'function') View.applySiteTitle();
  }
};
window.UiSync = UiSync;

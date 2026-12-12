/* ==========================================================================
 * VimLikeHotKey - content script
 * Vim 风格按键：滚动导航 / 提示标签点击元素 / 文本光标选择 / 标签页切换
 * ========================================================================== */
(() => {
  'use strict';

  if (window.__vlhk_injected__) return;
  window.__vlhk_injected__ = true;

  const isFF =
    typeof browser !== 'undefined' &&
    !!browser.runtime &&
    typeof browser.runtime.getBrowserInfo === 'function';

  const api = isFF ? browser : typeof chrome !== 'undefined' ? chrome : null;
  if (!api || !api.runtime) return;

  /* ---------------------------------------------------------------- 设置 */

  const DEFAULTS = {
    enabled: true,
    excludedHosts: '',
    hintChars: 'sadfjklewcmpgh',
    scrollStep: 70,
    smoothScroll: true,
    showHud: true,
    searchTemplate: 'https://www.google.com/search?q=%s'
  };

  let S = Object.assign({}, DEFAULTS);

  function loadSettings() {
    return new Promise((resolve) => {
      try {
        const area = api.storage.sync || api.storage.local;
        const ret = area.get(DEFAULTS);
        if (ret && typeof ret.then === 'function') {
          ret.then(
            (v) => resolve(Object.assign({}, DEFAULTS, v || {})),
            () => resolve(Object.assign({}, DEFAULTS))
          );
        } else {
          area.get(DEFAULTS, (v) => resolve(Object.assign({}, DEFAULTS, v || {})));
        }
      } catch (e) {
        resolve(Object.assign({}, DEFAULTS));
      }
    });
  }

  function onSettingsChanged(changes) {
    if (!changes) return;
    for (const k in changes) {
      if (k in DEFAULTS) S[k] = changes[k].newValue;
    }
  }

  try {
    api.storage.onChanged.addListener((changes, area) => {
      if (area === 'sync' || area === 'local') onSettingsChanged(changes);
    });
  } catch (e) {
    /* ignore */
  }

  function isExcluded() {
    const host = location.hostname;
    if (!host) return false;
    const list = String(S.excludedHosts || '')
      .split(/[\s,;]+/)
      .map((s) => s.trim().replace(/^https?:\/\//, '').replace(/\/.*$/, '').toLowerCase())
      .filter(Boolean);
    return list.some((h) => host === h || host.endsWith('.' + h));
  }

  function isActive() {
    return !!S.enabled && !isExcluded();
  }

  function send(msg) {
    return new Promise((resolve) => {
      try {
        if (isFF) {
          const r = api.runtime.sendMessage(msg);
          if (r && typeof r.then === 'function') r.then((v) => resolve(v || null), () => resolve(null));
          else resolve(null);
        } else {
          api.runtime.sendMessage(msg, (res) => {
            void api.runtime.lastError;
            resolve(res || null);
          });
        }
      } catch (e) {
        resolve(null);
      }
    });
  }

  /* ------------------------------------------------------------ 基础工具 */

  function h(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function deepActiveElement() {
    let el = document.activeElement;
    while (el && el.shadowRoot && el.shadowRoot.activeElement) el = el.shadowRoot.activeElement;
    return el;
  }

  const NON_TEXT_INPUT = new Set([
    'checkbox', 'radio', 'button', 'submit', 'reset', 'file', 'image',
    'range', 'color', 'hidden'
  ]);

  function isEditable(el) {
    if (!el || el.nodeType !== 1) return false;
    const tag = el.tagName;
    if (tag === 'INPUT') return !NON_TEXT_INPUT.has((el.type || 'text').toLowerCase());
    if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
    if (el.isContentEditable) return true;
    if (el.getAttribute && el.getAttribute('role') === 'textbox') return true;
    return false;
  }

  function isVisible(el, r) {
    if (!r || r.width < 1 || r.height < 1) return false;
    if (r.bottom <= 0 || r.right <= 0 || r.top >= innerHeight || r.left >= innerWidth) return false;
    let cs;
    try {
      cs = getComputedStyle(el);
    } catch (e) {
      return true;
    }
    if (cs.visibility === 'hidden' || cs.display === 'none') return false;
    if (parseFloat(cs.opacity || '1') === 0) return false;
    return true;
  }

  function inViewport(r) {
    return !!r && r.width > 1 && r.height > 1 && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth;
  }

  /* ------------------------------------------------------------ 界面外壳 */

  const CSS = `
:host { all: initial; }
* { box-sizing: border-box; }
.hints { position: absolute; inset: 0; pointer-events: none; overflow: hidden; }
.hint {
  position: absolute; pointer-events: none;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px; font-weight: 700; line-height: 1; letter-spacing: .02em;
  padding: 2px 4px; border-radius: 3px;
  background: #ffd23f; color: #12151b;
  box-shadow: 0 0 0 1px rgba(0,0,0,.45), 0 1px 4px rgba(0,0,0,.4);
  white-space: nowrap; z-index: 2;
}
.hint.wrong { background: #ff5a5f; color: #fff; }
.hint.gone { display: none; }
.focusbox {
  position: absolute; pointer-events: none; z-index: 3;
  border: 2px solid #58b6ff; border-radius: 4px;
  box-shadow: 0 0 0 2px rgba(88,182,255,.28), 0 0 12px rgba(88,182,255,.4);
  background: rgba(88,182,255,.08);
}
.hud {
  position: fixed; right: 12px; bottom: 12px; z-index: 4;
  display: flex; align-items: center; gap: 8px;
  padding: 5px 9px; border-radius: 7px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px; line-height: 1; letter-spacing: .04em;
  color: #cfd7e3; background: rgba(18,21,27,.9);
  border: 1px solid rgba(255,255,255,.13);
  box-shadow: 0 6px 18px rgba(0,0,0,.45);
  opacity: 0; transform: translateY(4px);
  transition: opacity .12s ease, transform .12s ease;
  pointer-events: none;
}
.hud.on { opacity: 1; transform: none; }
.hud .m { color: #7cc7ff; font-weight: 700; }
.hud .b { color: #ffd23f; font-weight: 700; }
.hud .s { color: #8d97a6; }
.modal { position: fixed; inset: 0; display: none; align-items: flex-start; justify-content: center; padding-top: 10vh; z-index: 5; }
.modal.on { display: flex; pointer-events: auto; background: rgba(8,10,14,.34); }
.panel {
  pointer-events: auto;
  background: #14161c; color: #d8dee9;
  border: 1px solid rgba(255,255,255,.13);
  border-radius: 10px;
  box-shadow: 0 26px 64px rgba(0,0,0,.6);
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
  font-size: 13px; overflow: hidden;
}
.panel.bar { display: flex; align-items: center; gap: 8px; padding: 10px 14px; width: min(620px, 90vw); }
.panel.bar .pre { color: #7cc7ff; font-family: ui-monospace, monospace; font-weight: 700; font-size: 15px; }
.panel.bar input {
  flex: 1; min-width: 0;
  background: transparent; border: 0; outline: 0;
  color: #eef3fa; font-size: 15px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}
.panel.bar input::placeholder { color: #5f6b7d; }
.panel.help { width: min(760px, 92vw); max-height: 76vh; overflow: auto; padding: 18px 22px 22px; }
.panel.help h2 {
  margin: 0 0 4px; font-size: 15px; font-weight: 700; color: #eef3fa;
  font-family: ui-monospace, monospace; letter-spacing: .02em;
}
.panel.help .sub { color: #7d8798; font-size: 11.5px; margin-bottom: 14px; }
.panel.help h3 {
  margin: 16px 0 8px; font-size: 11px; font-weight: 700; letter-spacing: .1em;
  text-transform: uppercase; color: #7cc7ff;
}
.kv { display: grid; grid-template-columns: 132px 1fr; gap: 6px 14px; align-items: baseline; }
.kv .k { text-align: right; }
.kv .d { color: #aab4c3; }
kbd {
  display: inline-block; padding: 1px 6px; margin-left: 3px;
  font-family: ui-monospace, monospace; font-size: 11px; color: #e8eef7;
  background: #232833; border: 1px solid rgba(255,255,255,.14);
  border-bottom-width: 2px; border-radius: 4px;
}
kbd:first-child { margin-left: 0; }
.panel.tabs { width: min(720px, 92vw); max-height: 70vh; display: flex; flex-direction: column; }
.panel.tabs .hd { padding: 11px 16px; border-bottom: 1px solid rgba(255,255,255,.09); color: #8d97a6; font-size: 11.5px; display: flex; justify-content: space-between; gap: 12px; }
.panel.tabs .list { overflow: auto; padding: 6px; }
.trow { display: grid; grid-template-columns: 40px 1fr; gap: 10px; align-items: center; padding: 7px 10px; border-radius: 6px; }
.trow .lb {
  font-family: ui-monospace, monospace; font-size: 11px; font-weight: 700;
  color: #12151b; background: #ffd23f; border-radius: 3px; text-align: center; padding: 2px 0;
}
.trow .tt { min-width: 0; }
.trow .title { color: #dde4ee; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.trow .host { color: #6e7a8c; font-size: 11px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.trow.sel { background: rgba(88,182,255,.14); }
.trow.cur .title { color: #7cc7ff; font-weight: 600; }
.trow.cur .lb { background: #7cc7ff; }
.empty { padding: 18px; text-align: center; color: #6e7a8c; }
.toast {
  position: fixed; left: 50%; bottom: 26px; transform: translate(-50%, 8px); z-index: 6;
  padding: 7px 14px; border-radius: 20px;
  background: rgba(20,23,30,.96); color: #e6ecf5;
  border: 1px solid rgba(255,255,255,.14);
  font-family: -apple-system, system-ui, sans-serif; font-size: 12.5px;
  box-shadow: 0 10px 30px rgba(0,0,0,.5);
  opacity: 0; transition: opacity .15s ease, transform .15s ease;
  pointer-events: none; max-width: 80vw;
}
.toast.on { opacity: 1; transform: translate(-50%, 0); }
`;

  let ui = null;

  function ensureUI() {
    if (ui && ui.host.isConnected) return ui;

    const host = document.createElement('div');
    host.id = '__vlhk_ui__';
    host.setAttribute('aria-hidden', 'true');
    host.style.cssText =
      'all:initial;display:block;position:fixed;top:0;left:0;width:100%;height:100%;' +
      'z-index:2147483647;pointer-events:none;';

    const root = host.attachShadow ? host.attachShadow({ mode: 'open' }) : host;

    root.innerHTML =
      '<style>' + CSS + '</style>' +
      '<div class="hints"></div>' +
      '<div class="hud"><span class="m"></span><span class="b"></span><span class="s"></span></div>' +
      '<div class="modal"></div>' +
      '<div class="toast"></div>';

    (document.documentElement || document.body).appendChild(host);

    ui = {
      host,
      root,
      hints: root.querySelector('.hints'),
      hud: root.querySelector('.hud'),
      hudMode: root.querySelector('.hud .m'),
      hudBuf: root.querySelector('.hud .b'),
      hudSub: root.querySelector('.hud .s'),
      modal: root.querySelector('.modal'),
      toast: root.querySelector('.toast')
    };

    ui.modal.addEventListener(
      'mousedown',
      (e) => {
        if (e.target === ui.modal) {
          e.preventDefault();
          exitToNormal();
        }
      },
      true
    );

    return ui;
  }

  function setHud() {
    if (!ui || !ui.host.isConnected) {
      if (mode === 'normal' && !pending.length && !count) return;
      ensureUI();
    }
    let m = '';
    let sub = '';
    if (mode === 'hint') {
      m = hintState && hintState.newTab ? 'HINT→TAB' : 'HINT';
      sub = hintState ? hintState.input : '';
    } else if (mode === 'element') {
      m = 'ELEMENT';
      sub = elemState ? elemState.idx + 1 + '/' + elemState.list.length : '';
    } else if (mode === 'visual') {
      m = visState && visState.line ? 'V-LINE' : visState && visState.extend ? 'VISUAL' : 'CARET';
      const sel = window.getSelection();
      sub = sel ? String(sel.toString().length) + 'c' : '';
    } else if (mode === 'find') {
      m = 'FIND';
    } else if (mode === 'prompt') {
      m = 'OPEN';
    } else if (mode === 'tabs') {
      m = 'TABS';
      sub = tabState ? tabState.input : '';
    } else if (mode === 'help') {
      m = 'HELP';
    }

    const buf = (count ? count : '') + pending.join('');
    ui.hudMode.textContent = m;
    ui.hudBuf.textContent = buf;
    ui.hudSub.textContent = sub;
    const on = !!S.showHud && (!!m || !!buf);
    ui.hud.classList.toggle('on', on);
  }

  function toast(msg, ms) {
    ensureUI();
    ui.toast.textContent = msg;
    ui.toast.classList.add('on');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => ui.toast.classList.remove('on'), ms || 1600);
  }

  function hideModal() {
    if (!ui) return;
    ui.modal.classList.remove('on');
    ui.modal.textContent = '';
    const ae = ui.root.activeElement;
    if (ae && ae.blur) ae.blur();
  }

  /* 输入弹层的焦点护栏
   * Firefox 的 window.find() 会把焦点从我们的 input 抢回文档，
   * 导致后续输入全部落到页面上。这里在失焦时把它抢回来。
   * 用户主动点击页面时由 onPointerDownPassive 先退出模式，所以不会被抢。 */
  function keepFocusIn(u, input, expectMode) {
    if (!ui || mode !== expectMode) return;
    if (!u.modal.classList.contains('on')) return;
    if (u.root.activeElement !== input) {
      try {
        input.focus();
      } catch (e) {
        /* ignore */
      }
    }
  }

  function guardFocus(u, input, expectMode) {
    input.addEventListener('blur', () => {
      setTimeout(() => keepFocusIn(u, input, expectMode), 0);
    });
    return () => {
      keepFocusIn(u, input, expectMode);
      requestAnimationFrame(() => keepFocusIn(u, input, expectMode));
    };
  }

  /* -------------------------------------------------------------- 滚动 */

  function isScrollableEl(el) {
    if (!el || el.nodeType !== 1) return false;
    let cs;
    try {
      cs = getComputedStyle(el);
    } catch (e) {
      return false;
    }
    if (!/(auto|scroll|overlay)/.test(cs.overflowY)) return false;
    return el.scrollHeight - el.clientHeight > 8;
  }

  function scrollTarget() {
    const de = document.scrollingElement || document.documentElement;
    if (de && de.scrollHeight - de.clientHeight > 8) return de;
    let el = null;
    try {
      el = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
    } catch (e) {
      el = null;
    }
    while (el && el !== document.body && el !== document.documentElement) {
      if (isScrollableEl(el)) return el;
      el = el.parentElement;
    }
    return de;
  }

  function doScroll(dx, dy) {
    const t = scrollTarget();
    const behavior = S.smoothScroll ? 'smooth' : 'auto';
    try {
      if (t === document.scrollingElement || t === document.documentElement || t === document.body) {
        window.scrollBy({ left: dx, top: dy, behavior });
      } else {
        t.scrollBy({ left: dx, top: dy, behavior });
      }
    } catch (e) {
      window.scrollBy(dx, dy);
    }
  }

  function scrollEdge(which) {
    const t = scrollTarget();
    const isDoc = t === document.scrollingElement || t === document.documentElement || t === document.body;
    try {
      if (which === 'left') isDoc ? window.scrollTo({ left: 0, behavior: 'smooth' }) : (t.scrollLeft = 0);
      else if (which === 'right')
        isDoc
          ? window.scrollTo({ left: t.scrollWidth, behavior: 'smooth' })
          : (t.scrollLeft = t.scrollWidth);
      else if (which === 'top') isDoc ? window.scrollTo({ top: 0, behavior: 'smooth' }) : (t.scrollTop = 0);
      else if (which === 'bottom')
        isDoc
          ? window.scrollTo({ top: t.scrollHeight, behavior: 'smooth' })
          : (t.scrollTop = t.scrollHeight);
    } catch (e) {
      /* ignore */
    }
  }

  /* ------------------------------------------------------ 可点击元素收集 */

  const CLICK_SEL = [
    'a[href]',
    'area[href]',
    'button',
    'input:not([type="hidden"])',
    'select',
    'textarea',
    'summary',
    'label',
    '[onclick]',
    '[role="button"]',
    '[role="link"]',
    '[role="checkbox"]',
    '[role="radio"]',
    '[role="menuitem"]',
    '[role="menuitemcheckbox"]',
    '[role="menuitemradio"]',
    '[role="tab"]',
    '[role="option"]',
    '[role="switch"]',
    '[role="treeitem"]',
    '[tabindex]:not([tabindex="-1"])',
    '[contenteditable="true"]',
    'audio[controls]',
    'video[controls]'
  ].join(',');

  const CURSOR_SEL =
    'div,span,li,td,th,p,img,svg,section,article,header,footer,aside,main,nav,h1,h2,h3,h4,h5,h6,i,b,strong,em,figure,cite,time,small,code,pre';

  function collectClickables(limit) {
    const max = limit || 4000;
    const set = new Set();
    const list = [];

    const push = (el) => {
      if (!el || set.has(el)) return;
      if (el.id === '__vlhk_ui__') return;
      const r = el.getBoundingClientRect();
      if (!inViewport(r)) return;
      if (!isVisible(el, r)) return;
      set.add(el);
      list.push({ el, r });
    };

    let nodes;
    try {
      nodes = document.querySelectorAll(CLICK_SEL);
    } catch (e) {
      nodes = [];
    }
    let budget = max;
    for (let i = 0; i < nodes.length && budget > 0; i++, budget--) push(nodes[i]);

    // 指针光标（自定义 div 按钮之类）
    try {
      const cands = document.querySelectorAll(CURSOR_SEL);
      for (let i = 0; i < cands.length && budget > 0; i++) {
        const el = cands[i];
        budget--;
        if (set.has(el)) continue;
        const r = el.getBoundingClientRect();
        if (!inViewport(r)) continue;
        if (r.width * r.height < 40) continue;
        let cur = '';
        try {
          cur = getComputedStyle(el).cursor;
        } catch (e) {
          continue;
        }
        if (cur === 'pointer') push(el);
      }
    } catch (e) {
      /* ignore */
    }

    // 去掉被可点击祖先包含的子元素
    const filtered = list.filter((item) => {
      let p = item.el.parentElement;
      while (p && p !== document.body) {
        if (set.has(p)) return false;
        p = p.parentElement;
      }
      return true;
    });

    // 阅读顺序排序
    filtered.sort((a, b) => {
      if (Math.abs(a.r.top - b.r.top) > 8) return a.r.top - b.r.top;
      return a.r.left - b.r.left;
    });

    return filtered;
  }

  function realClick(el, opts) {
    const o = opts || {};

    // target=_blank 的链接：合成点击无法被浏览器允许开新窗口，改走后台接口
    if (!o.ctrl && !o.meta) {
      const a = anchorOf(el);
      if (a && (a.target === '_blank' || a.target === '_new')) {
        send({ type: 'openUrl', url: a.href, background: false });
        return;
      }
    }

    const isCheckable = el.tagName === 'INPUT' && /^(checkbox|radio)$/i.test(el.type || '');
    const wasChecked = isCheckable ? el.checked : null;

    const r = el.getBoundingClientRect();
    const x = Math.round(r.left + Math.min(r.width / 2, Math.max(1, r.width - 2)));
    const y = Math.round(r.top + Math.min(r.height / 2, Math.max(1, r.height - 2)));
    let target = el;
    try {
      const at = document.elementFromPoint(x, y);
      if (at && el.contains(at)) target = at;
    } catch (e) {
      /* ignore */
    }

    const base = {
      bubbles: true,
      cancelable: true,
      composed: true,
      view: window,
      clientX: x,
      clientY: y,
      screenX: x + (window.screenX || 0),
      screenY: y + (window.screenY || 0),
      button: 0,
      buttons: 0,
      ctrlKey: !!o.ctrl,
      metaKey: !!o.meta,
      shiftKey: !!o.shift,
      altKey: !!o.alt
    };

    const fire = (type, extra) => {
      const Ctor =
        type.indexOf('pointer') === 0 && typeof PointerEvent === 'function' ? PointerEvent : MouseEvent;
      const ev = new Ctor(type, Object.assign({}, base, { pointerId: 1, isPrimary: true }, extra));
      try {
        target.dispatchEvent(ev);
      } catch (e) {
        /* ignore */
      }
    };

    if (typeof PointerEvent === 'function') {
      fire('pointerover');
      fire('pointerdown', { buttons: 1 });
    }
    fire('mouseover');
    fire('mousedown', { buttons: 1 });
    if (typeof PointerEvent === 'function') fire('pointerup');
    fire('mouseup');
    fire('click', { buttons: 0 });

    // 复选框 / 单选框若未被合成事件切换，再补一次原生 click
    if (isCheckable && el.checked === wasChecked) {
      try {
        el.click();
      } catch (e) {
        /* ignore */
      }
    }
  }

  function anchorOf(el) {
    if (!el) return null;
    if (el.closest) {
      const a = el.closest('a[href], area[href]');
      if (a) return a;
    }
    return null;
  }

  function openInNewTab(el) {
    const a = anchorOf(el);
    const url = a ? a.href : el.href || null;
    if (url) {
      send({ type: 'openUrl', url, background: false }).then((r) => {
        if (!r || !r.ok) toast('无法打开：' + url);
      });
      return;
    }
    realClick(el, { ctrl: true, meta: true });
  }

  /* --------------------------------------------------------- 提示标签模式 */

  function makeLabels(n, chars) {
    const k = chars.length;
    let len = 1;
    while (Math.pow(k, len) < n) len++;
    const out = [];
    const total = Math.pow(k, len);

    for (let i = 0; i < total; i++) {
      let idx = i;
      let s = '';
      for (let p = 0; p < len; p++) {
        s = chars[idx % k] + s;
        idx = Math.floor(idx / k);
      }
      out.push(s);
    }
    // 阅读顺序上更均匀：首字符位权最高（已由上面构造保证）
    return out.slice(0, n);
  }

  let hintState = null;
  let hintScrollHandler = null;

  function startHints(newTab) {
    const list = collectClickables();
    if (!list.length) {
      toast('没有找到可点击的元素');
      return;
    }

    let chars = String(S.hintChars || DEFAULTS.hintChars).replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
    chars = Array.from(new Set(chars.split(''))).join('');
    if (chars.length < 2) chars = 'asdfghjkl';

    const labels = makeLabels(list.length, chars);

    const u = ensureUI();
    u.hints.textContent = '';

    const nodes = list.map((item, i) => {
      const span = document.createElement('span');
      span.className = 'hint';
      span.textContent = labels[i];
      const x = Math.min(Math.max(item.r.left - 1, 0), Math.max(0, innerWidth - 32));
      const y = Math.min(Math.max(item.r.top - 1, 0), Math.max(0, innerHeight - 16));
      span.style.left = x + 'px';
      span.style.top = y + 'px';
      u.hints.appendChild(span);
      return span;
    });

    hintState = { list, labels, nodes, input: '', newTab: !!newTab };
    mode = 'hint';
    setHud();

    hintScrollHandler = () => repositionHints();
    window.addEventListener('scroll', hintScrollHandler, { capture: true, passive: true });
  }

  function repositionHints() {
    if (!hintState) return;
    hintState.list.forEach((item, i) => {
      const node = hintState.nodes[i];
      if (!node) return;
      const r = item.el.getBoundingClientRect();
      if (!inViewport(r)) {
        node.classList.add('gone');
        return;
      }
      node.classList.remove('gone');
      node.style.left = Math.min(Math.max(r.left - 1, 0), Math.max(0, innerWidth - 32)) + 'px';
      node.style.top = Math.min(Math.max(r.top - 1, 0), Math.max(0, innerHeight - 16)) + 'px';
    });
  }

  function endHints() {
    if (hintScrollHandler) {
      window.removeEventListener('scroll', hintScrollHandler, true);
      hintScrollHandler = null;
    }
    if (ui) ui.hints.textContent = '';
    hintState = null;
  }

  function hintKey(key, e) {
    const st = hintState;
    if (!st) {
      exitToNormal();
      return true;
    }
    if (key === 'Escape') {
      endHints();
      mode = 'normal';
      setHud();
      return true;
    }
    if (key.length !== 1) return true;

    const ch = key.toLowerCase();
    const next = st.input + ch;
    const matches = st.labels.filter((l) => l.indexOf(next) === 0);

    if (!matches.length) {
      st.input = '';
      st.nodes.forEach((n) => {
        n.classList.remove('wrong');
      });
      st.nodes.forEach((n, i) => {
        n.textContent = st.labels[i];
      });
      toast('无匹配标签', 700);
      setHud();
      return true;
    }

    st.input = next;

    const exact = matches.length === 1 ? st.labels.indexOf(matches[0]) : -1;
    st.nodes.forEach((n, i) => {
      const ok = st.labels[i].indexOf(next) === 0;
      n.classList.toggle('gone', !ok);
      if (ok) n.textContent = st.labels[i].slice(next.length);
    });

    if (exact >= 0) {
      const target = st.list[exact];
      const nt = st.newTab;
      endHints();
      mode = 'normal';
      setHud();
      if (target) {
        if (nt) openInNewTab(target.el);
        else realClick(target.el);
      }
      return true;
    }

    setHud();
    return true;
  }

  /* -------------------------------------------------- 元素循环选择模式 */

  let elemState = null;

  function startElementMode() {
    const list = collectClickables();
    if (!list.length) {
      toast('没有找到可点击的元素');
      return;
    }
    const u = ensureUI();
    u.hints.textContent = '';
    const box = document.createElement('div');
    box.className = 'focusbox';
    u.hints.appendChild(box);

    elemState = { list, idx: -1, box };
    mode = 'element';
    moveElement(1);
  }

  function moveElement(delta) {
    const st = elemState;
    if (!st) return;
    st.idx = (st.idx + delta + st.list.length) % st.list.length;
    const item = st.list[st.idx];
    if (!item) return;
    const r = item.el.getBoundingClientRect();
    st.box.style.left = r.left - 2 + 'px';
    st.box.style.top = r.top - 2 + 'px';
    st.box.style.width = r.width + 4 + 'px';
    st.box.style.height = r.height + 4 + 'px';
    st.box.classList.remove('gone');
    setHud();
  }

  function endElementMode() {
    if (elemState && elemState.box && elemState.box.parentNode) elemState.box.remove();
    elemState = null;
  }

  function elementKey(key, e) {
    const st = elemState;
    if (!st) {
      exitToNormal();
      return true;
    }
    switch (key) {
      case 'Escape':
        exitToNormal();
        return true;
      case 's':
      case 'j':
      case 'Tab':
        moveElement(1);
        return true;
      case 'S':
      case 'k':
        moveElement(-1);
        return true;
      case 'Enter':
      case ' ':
      case 'l': {
        const item = st.list[st.idx];
        exitToNormal();
        if (item) realClick(item.el);
        return true;
      }
      case 'F': {
        const item = st.list[st.idx];
        exitToNormal();
        if (item) openInNewTab(item.el);
        return true;
      }
      default:
        return true;
    }
  }

  /* ------------------------------------------------------- 光标 / 选择 */

  let visState = null;

  function caretRangeAt(x, y) {
    if (document.caretRangeFromPoint) {
      const r = document.caretRangeFromPoint(x, y);
      if (r) return r;
    }
    if (document.caretPositionFromPoint) {
      const p = document.caretPositionFromPoint(x, y);
      if (p && p.offsetNode) {
        const r = document.createRange();
        try {
          r.setStart(p.offsetNode, p.offset);
          r.collapse(true);
          return r;
        } catch (e) {
          return null;
        }
      }
    }
    return null;
  }

  function startVisual(linewise) {
    const sel = window.getSelection();
    if (!sel) {
      toast('无法启用光标模式');
      return;
    }
    const r = caretRangeAt(Math.floor(innerWidth / 2), Math.floor(innerHeight / 2));
    if (!r) {
      toast('当前区域无法放置光标');
      return;
    }
    try {
      sel.removeAllRanges();
      const caret = document.createRange();
      caret.setStart(r.startContainer, r.startOffset);
      caret.collapse(true);
      sel.addRange(caret);
    } catch (e) {
      toast('无法启用光标模式');
      return;
    }

    visState = { sel, line: !!linewise, extend: !!linewise };
    if (linewise) {
      modifySel(sel, 'extend', 'backward', 'lineboundary');
      modifySel(sel, 'extend', 'forward', 'lineboundary');
    }
    mode = 'visual';
    setHud();
  }

  function modifySel(sel, alter, dir, gran) {
    try {
      sel.modify(alter, dir, gran);
    } catch (e) {
      /* Selection.modify 不可用 */
    }
  }

  function copyText(text) {
    const done = (ok) => ok;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).then(
        () => true,
        () => fallbackCopy(text)
      );
    }
    return Promise.resolve(fallbackCopy(text));
  }

  function fallbackCopy(text) {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.cssText = 'position:fixed;top:-2000px;left:0;opacity:0;';
      (document.body || document.documentElement).appendChild(ta);
      ta.select();
      ta.setSelectionRange(0, ta.value.length);
      const ok = document.execCommand('copy');
      ta.remove();
      return !!ok;
    } catch (e) {
      return false;
    }
  }

  function readClipboard() {
    if (navigator.clipboard && navigator.clipboard.readText) {
      return navigator.clipboard.readText().catch(() => '');
    }
    return Promise.resolve('');
  }

  function visualKey(key) {
    const st = visState;
    if (!st) {
      exitToNormal();
      return true;
    }
    const sel = st.sel;
    const alter = st.extend ? 'extend' : 'move';

    switch (key) {
      case 'Escape':
        exitToNormal();
        return true;
      case 'h':
        modifySel(sel, alter, 'left', 'character');
        break;
      case 'l':
        modifySel(sel, alter, 'right', 'character');
        break;
      case 'j':
        modifySel(sel, alter, 'forward', 'line');
        break;
      case 'k':
        modifySel(sel, alter, 'backward', 'line');
        break;
      case 'w':
        modifySel(sel, alter, 'forward', 'word');
        break;
      case 'b':
        modifySel(sel, alter, 'backward', 'word');
        break;
      case 'e':
        modifySel(sel, alter, 'forward', 'word');
        modifySel(sel, alter, 'backward', 'character');
        break;
      case '0':
        modifySel(sel, alter, 'backward', 'lineboundary');
        break;
      case '$':
        modifySel(sel, alter, 'forward', 'lineboundary');
        break;
      case 'g':
        modifySel(sel, alter, 'backward', 'document');
        break;
      case 'G':
        modifySel(sel, alter, 'forward', 'document');
        break;
      case 'v':
        if (st.extend) {
          st.extend = false;
          st.line = false;
          try {
            const t = sel.getRangeAt(0);
            sel.removeAllRanges();
            const c = document.createRange();
            c.setStart(t.startContainer, t.startOffset);
            c.collapse(true);
            sel.addRange(c);
          } catch (e) {
            /* ignore */
          }
        } else {
          st.extend = true;
        }
        break;
      case 'V':
        st.line = true;
        st.extend = true;
        modifySel(sel, 'extend', 'backward', 'lineboundary');
        modifySel(sel, 'extend', 'forward', 'lineboundary');
        break;
      case 'y': {
        const text = sel ? sel.toString() : '';
        if (!text) {
          toast('没有选中内容', 900);
          return true;
        }
        copyText(text).then((ok) => {
          toast(ok ? '已复制 ' + text.length + ' 个字符' : '复制失败');
        });
        exitToNormal();
        return true;
      }
      default:
        return true;
    }
    setHud();
    return true;
  }

  /* ------------------------------------------------------------ 查找 */

  let lastQuery = '';

  function startFind() {
    const u = ensureUI();
    u.modal.innerHTML =
      '<div class="panel bar"><span class="pre">/</span>' +
      '<input type="text" spellcheck="false" placeholder="页内查找…" value="' + h(lastQuery) + '"></div>';
    u.modal.classList.add('on');
    mode = 'find';

    const input = u.modal.querySelector('input');
    //const refocus = guardFocus(u, input, 'find');
    let composing = false;

    const search = () => {
      //if (!lastQuery) return;
      //refocus(); // window.find 会把焦点抢回文档，立刻夺回
    };

    input.addEventListener('compositionstart', () => {
      composing = true;
    });
    input.addEventListener('compositionend', () => {
      composing = false;
      lastQuery = input.value;
      search();
    });
    input.addEventListener('input', (e) => {
      // 中文等输入法组词过程中不搜索，否则会打断输入
      if (composing || (e && e.isComposing)) return;
      lastQuery = input.value;
      search();
    });
    input.addEventListener('keydown', (e) => {
      if (e.isComposing) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        windowFind(lastQuery, true);
        finishFind();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        exitToNormal();
      }
    });
    try {
      input.focus();
      input.select();
    } catch (e) {
      /* ignore */
    }
    setTimeout(() => {
      try {
        input.focus();
      } catch (e) {
        /* ignore */
      }
    }, 0);
    setHud();
  }

  function finishFind() {
    if (ui && ui.modal) {
      const input = ui.modal.querySelector('input');
      if (input) lastQuery = input.value;
    }
    mode = 'normal'; // 先退出模式，避免焦点护栏把 input 抢回来
    hideModal();
    setHud();
  }

  function windowFind(q, forward) {
    if (!q) return false;
    try {
      if (typeof window.find === 'function') {
        return window.find(q, false, !forward, true, false, true, false);
      }
    } catch (e) {
      /* ignore */
    }
    return fallbackFind(q, forward);
  }

  function fallbackFind(q, forward) {
    try {
      const root = document.body || document.documentElement;
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
      let node;
      const lower = q.toLowerCase();
      const hits = [];
      while ((node = walker.nextNode())) {
        const idx = node.nodeValue.toLowerCase().indexOf(lower);
        if (idx >= 0) hits.push([node, idx]);
      }
      if (!hits.length) return false;
      const pick = hits[0];
      const range = document.createRange();
      range.setStart(pick[0], pick[1]);
      range.setEnd(pick[0], pick[1] + q.length);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      const el = pick[0].parentElement;
      if (el && el.scrollIntoView) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      return true;
    } catch (e) {
      return false;
    }
  }

  function findNext(forward) {
    if (!lastQuery) {
      startFind();
      return;
    }
    if (!windowFind(lastQuery, forward)) toast('未找到：' + lastQuery, 1100);
  }

  /* -------------------------------------------------------- 打开网址 */

  function normalizeUrl(raw) {
    let s = String(raw || '').trim();
    if (!s) return null;
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) return s;
    if (/^(about|chrome|view-source|file|data|moz-extension|chrome-extension):/i.test(s)) return s;

    const first = s.split('/')[0];
    const looksHost =
      /^[\w-]+(\.[\w-]+)+(:\d+)?$/.test(first) ||
      /^localhost(:\d+)?$/i.test(first) ||
      /^\d{1,3}(\.\d{1,3}){3}(:\d+)?$/.test(first);

    if (looksHost) return 'https://' + s;

    const tpl = S.searchTemplate || DEFAULTS.searchTemplate;
    return tpl.replace('%s', encodeURIComponent(s));
  }

  function startPrompt(newTab) {
    const u = ensureUI();
    u.modal.innerHTML =
      '<div class="panel bar"><span class="pre">&gt;</span>' +
      '<input type="text" spellcheck="false" placeholder="输入网址或搜索词，回车打开"></div>';
    u.modal.classList.add('on');
    mode = 'prompt';
    promptState = { newTab: !!newTab };

    const input = u.modal.querySelector('input');
    guardFocus(u, input, 'prompt');
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        const url = normalizeUrl(input.value);
        const nt = promptState ? promptState.newTab : false;
        exitToNormal();
        if (!url) return;
        if (nt) {
          send({ type: 'openUrl', url, background: false });
        } else {
          location.href = url;
        }
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        exitToNormal();
      }
    });
    try {
      input.focus();
    } catch (e) {
      /* ignore */
    }
    setTimeout(() => {
      try {
        input.focus();
      } catch (e) {
        /* ignore */
      }
    }, 0);
    setHud();
  }

  let promptState = null;

  /* -------------------------------------------------------- 标签页切换 */

  let tabState = null;

  async function startTabSwitcher() {
    const res = await send({ type: 'getTabs' });
    if (!res || !res.ok || !res.tabs || !res.tabs.length) {
      toast('无法获取标签页列表');
      return;
    }
    const tabs = res.tabs;
    let chars = String(S.hintChars || DEFAULTS.hintChars).replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
    chars = Array.from(new Set(chars.split(''))).join('');
    if (chars.length < 2) chars = 'asdfghjkl';
    const labels = makeLabels(tabs.length, chars);

    const u = ensureUI();
    u.modal.innerHTML =
      '<div class="panel tabs">' +
      '<div class="hd"><span>标签页切换</span><span>' +
      tabs.length +
      ' 个 · 输入标签字母 / j k 选择 / Enter 打开</span></div>' +
      '<div class="list"></div></div>';
    u.modal.classList.add('on');

    tabState = { tabs, labels, input: '', sel: Math.max(0, tabs.findIndex((t) => t.active)) };
    renderTabs();
    bindTabListOnce(u.modal.querySelector('.list'));
    mode = 'tabs';
    setHud();
  }

  function renderTabs() {
    if (!tabState || !ui) return;
    const st = tabState;
    const list = ui.modal.querySelector('.list');
    if (!list) return;

    const q = st.input;
    let html = '';
    for (let i = 0; i < st.tabs.length; i++) {
      const t = st.tabs[i];
      const lb = st.labels[i] || '';
      if (q && lb.indexOf(q) !== 0) continue;
      let host = '';
      try {
        host = t.url ? new URL(t.url).hostname || t.url : '';
      } catch (e) {
        host = t.url || '';
      }
      html +=
        '<div class="trow' +
        (i === st.sel ? ' sel' : '') +
        (t.active ? ' cur' : '') +
        '" data-i="' +
        i +
        '"><span class="lb">' +
        h(q ? lb.slice(q.length) : lb) +
        '</span><div class="tt"><div class="title">' +
        h(t.title || '(无标题)') +
        '</div><div class="host">' +
        h(host) +
        '</div></div></div>';
    }
    list.innerHTML = html || '<div class="empty">没有匹配的标签页</div>';

    const cur = list.querySelector('.trow.sel');
    if (cur && cur.scrollIntoView) cur.scrollIntoView({ block: 'nearest' });
  }

  function bindTabListOnce(list) {
    if (!list || list.__vlhkBound) return;
    list.__vlhkBound = true;
    list.addEventListener(
      'mousedown',
      (e) => {
        const row = e.target.closest ? e.target.closest('.trow') : null;
        if (!row) return;
        e.preventDefault();
        const i = parseInt(row.getAttribute('data-i'), 10);
        activateTabIndex(i);
      },
      true
    );
    list.addEventListener(
      'mousemove',
      (e) => {
        const row = e.target.closest ? e.target.closest('.trow') : null;
        if (!row || !tabState) return;
        const i = parseInt(row.getAttribute('data-i'), 10);
        if (!isNaN(i) && i !== tabState.sel) {
          tabState.sel = i;
          renderTabs();
        }
      },
      true
    );
  }

  function activateTabIndex(i) {
    if (!tabState) return;
    const t = tabState.tabs[i];
    if (!t) return;
    exitToNormal();
    send({ type: 'activateTab', tabId: t.id });
  }

  function tabsKey(key, e) {
    const st = tabState;
    if (!st) {
      exitToNormal();
      return true;
    }
    if (key === 'Escape') {
      exitToNormal();
      return true;
    }
    if (key === 'Enter') {
      activateTabIndex(st.sel);
      return true;
    }
    if (key === 'j' || key === 'Down') {
      st.sel = Math.min(st.tabs.length - 1, st.sel + 1);
      renderTabs();
      return true;
    }
    if (key === 'k' || key === 'Up') {
      st.sel = Math.max(0, st.sel - 1);
      renderTabs();
      return true;
    }
    if (key === 'Backspace') {
      st.input = st.input.slice(0, -1);
      renderTabs();
      setHud();
      return true;
    }
    if (key.length === 1) {
      const ch = key.toLowerCase();
      const next = st.input + ch;
      const hits = st.labels.filter((l) => l.indexOf(next) === 0);
      if (hits.length) {
        st.input = next;
        if (hits.length === 1) {
          const idx = st.labels.indexOf(hits[0]);
          st.sel = idx;
          if (hits[0].length === next.length) {
            activateTabIndex(idx);
            return true;
          }
        }
        // 选中第一个匹配项
        const fi = st.labels.indexOf(hits[0]);
        if (fi >= 0) st.sel = fi;
        renderTabs();
        setHud();
      }
      return true;
    }
    return true;
  }

  /* ------------------------------------------------------------ 帮助 */

  const HELP = [
    [
      '滚动 / 导航',
      [
        ['j / k', '向下 / 向上滚动'],
        ['h / l', '向左 / 向右滚动'],
        ['d / u', '半页下 / 半页上'],
        ['gg / G', '回到顶部 / 到底部'],
        ['0 / $', '滚动到最左 / 最右'],
        ['H / L', '浏览器后退 / 前进'],
        ['r', '重新加载页面'],
        ['gu / gU', '上一级路径 / 站点根目录'],
        ['gi / i', '聚焦第一个输入框']
      ]
    ],
    [
      '点击与选择',
      [
        ['f', '显示提示标签，按键点击元素'],
        ['F', '提示标签，在新标签页打开'],
        ['s / S', '循环选中可点击元素，Enter 点击'],
        ['v', '光标模式（再按 v 开始选字）'],
        ['V', '行选择模式'],
        ['y', '复制选中的文字'],
        ['yy', '复制当前网址']
      ]
    ],
    [
      '标签页',
      [
        ['J / K', '下一个 / 上一个标签页'],
        ['gt / gT', '同上'],
        ['g0 / g$', '第一个 / 最后一个标签页'],
        ['T', '标签页搜索切换面板'],
        ['x / X', '关闭当前标签 / 恢复关闭的标签'],
        ['o / O', '打开网址（当前 / 新标签页）'],
        ['p / P', '打开剪贴板中的网址（当前 / 新标签）']
      ]
    ],
    [
      '查找 / 其它',
      [
        ['/', '页内查找'],
        ['n / N', '下一个 / 上一个匹配'],
        ['?', '显示本帮助'],
        ['Esc', '取消当前模式 / 让输入框失焦']
      ]
    ]
  ];

  function showHelp() {
    const u = ensureUI();
    let body = '';
    for (const [title, rows] of HELP) {
      body += '<h3>' + h(title) + '</h3><div class="kv">';
      for (const [keys, desc] of rows) {
        const kb = keys
          .split(' / ')
          .map((k) => '<kbd>' + h(k) + '</kbd>')
          .join(' / ');
        body += '<div class="k">' + kb + '</div><div class="d">' + h(desc) + '</div>';
      }
      body += '</div>';
    }
    u.modal.innerHTML =
      '<div class="panel help"><h2>VimLikeHotKey</h2>' +
      '<div class="sub">按 Esc 关闭。</div>' +
      body +
      '</div>';
    u.modal.classList.add('on');
    mode = 'help';
    setHud();
  }

  /* ------------------------------------------------------------ 动作表 */

  const A = {
    scrollDown: (c) => doScroll(0, S.scrollStep * c),
    scrollUp: (c) => doScroll(0, -S.scrollStep * c),
    scrollLeft: (c) => doScroll(-S.scrollStep * c, 0),
    scrollRight: (c) => doScroll(S.scrollStep * c, 0),
    pageDown: (c) => doScroll(0, (innerHeight / 2) * c),
    pageUp: (c) => doScroll(0, -(innerHeight / 2) * c),
    toTop: () => scrollEdge('top'),
    toBottom: () => scrollEdge('bottom'),
    toLeft: () => scrollEdge('left'),
    toRight: () => scrollEdge('right'),

    histBack: () => {
      try {
        history.back();
      } catch (e) {
        /* ignore */
      }
    },
    histForward: () => {
      try {
        history.forward();
      } catch (e) {
        /* ignore */
      }
    },
    reload: () => location.reload(),

    goUp: () => {
      const u = new URL(location.href);
      const parts = u.pathname.split('/').filter(Boolean);
      if (!parts.length) {
        toast('已经是站点根目录');
        return;
      }
      parts.pop();
      u.pathname = '/' + parts.join('/');
      location.href = u.toString();
    },
    goRoot: () => {
      location.href = location.origin + '/';
    },

    focusInput: () => {
      const els = Array.from(
        document.querySelectorAll(
          'input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"]), textarea, select, [contenteditable="true"]'
        )
      ).filter((el) => {
        const r = el.getBoundingClientRect();
        return inViewport(r) && isVisible(el, r) && !el.disabled && !el.readOnly;
      });
      if (!els.length) {
        toast('没有可输入的框');
        return;
      }
      els[0].focus();
      if (els[0].select && isEditable(els[0])) {
        try {
          els[0].select();
        } catch (e) {
          /* ignore */
        }
      }
    },

    hint: () => startHints(false),
    hintNew: () => startHints(true),
    elemNext: () => {
      if (mode === 'element') moveElement(1);
      else startElementMode();
    },
    elemPrev: () => {
      if (mode === 'element') moveElement(-1);
      else startElementMode();
    },

    caret: () => startVisual(false),
    visualLine: () => startVisual(true),

    yankUrl: () => {
      copyText(location.href).then((ok) => toast(ok ? '已复制网址' : '复制失败'));
    },

    openClipboard: () => {
      readClipboard().then((text) => {
        const url = normalizeUrl(text);
        if (!url) {
          toast('剪贴板为空或无法读取');
          return;
        }
        location.href = url;
      });
    },
    openClipboardNew: () => {
      readClipboard().then((text) => {
        const url = normalizeUrl(text);
        if (!url) {
          toast('剪贴板为空或无法读取');
          return;
        }
        send({ type: 'openUrl', url, background: false });
      });
    },

    prompt: () => startPrompt(false),
    promptNew: () => startPrompt(true),

    tabNext: () => send({ type: 'nextTab', delta: 1 }),
    tabPrev: () => send({ type: 'nextTab', delta: -1 }),
    tabFirst: () => send({ type: 'edgeTab', which: 'first' }),
    tabLast: () => send({ type: 'edgeTab', which: 'last' }),
    tabSwitcher: () => startTabSwitcher(),

    closeTab: async () => {
      const r = await send({ type: 'closeTab' });
      if (r && r.ok === false && r.reason === 'last') toast('这是最后一个标签页');
    },
    reopenTab: () => send({ type: 'reopenTab' }),

    find: () => startFind(),
    findNext: () => findNext(true),
    findPrev: () => findNext(false),

    help: () => showHelp(),

    escape: () => {
      const ae = deepActiveElement();
      if (isEditable(ae)) {
        ae.blur();
        return;
      }
      exitToNormal();
    }
  };

  const act = (name) => ({ run: (c) => A[name](c) });

  const NORMAL_MAP = {
    j: act('scrollDown'),
    k: act('scrollUp'),
    h: act('scrollLeft'),
    l: act('scrollRight'),
    d: act('pageDown'),
    u: act('pageUp'),
    '0': act('toLeft'),
    $: act('toRight'),
    G: act('toBottom'),

    g: {
      g: act('toTop'),
      '0': act('tabFirst'),
      $: act('tabLast'),
      t: act('tabNext'),
      T: act('tabPrev'),
      u: act('goUp'),
      U: act('goRoot'),
      i: act('focusInput')
    },

    f: act('hint'),
    F: act('hintNew'),
    s: act('elemNext'),
    S: act('elemPrev'),
    v: act('caret'),
    V: act('visualLine'),

    H: act('histBack'),
    L: act('histForward'),
    r: act('reload'),
    i: act('focusInput'),

    y: { y: act('yankUrl') },
    p: act('openClipboard'),
    P: act('openClipboardNew'),

    o: act('prompt'),
    O: act('promptNew'),

    J: act('tabNext'),
    K: act('tabPrev'),
    x: act('closeTab'),
    X: act('reopenTab'),
    T: act('tabSwitcher'),

    '/': act('find'),
    n: act('findNext'),
    N: act('findPrev'),

    '?': act('help'),
    Escape: act('escape')
  };

  /* -------------------------------------------------------- 模式与调度 */

  let mode = 'normal';
  let pending = [];
  let count = '';
  let seqTimer = 0;

  function childCount(node) {
    if (!node || typeof node !== 'object') return 0;
    return Object.keys(node).filter((k) => k !== 'run').length;
  }

  function lookup(node, keys) {
    for (const k of keys) {
      if (!node || typeof node !== 'object') return null;
      if (!Object.prototype.hasOwnProperty.call(node, k)) return null;
      node = node[k];
    }
    return node;
  }

  function clearSeqTimer() {
    if (seqTimer) {
      clearTimeout(seqTimer);
      seqTimer = 0;
    }
  }

  function startSeqTimer() {
    clearSeqTimer();
    seqTimer = setTimeout(() => {
      seqTimer = 0;
      pending = [];
      count = '';
      setHud();
    }, 900);
  }

  function exitToNormal() {
    endHints();
    endElementMode();
    visState = null;
    promptState = null;
    tabState = null;
    mode = 'normal'; // 先改状态，再隐藏面板，避免焦点护栏干扰
    if (ui && ui.modal.classList.contains('on')) hideModal();
    pending = [];
    count = '';
    clearSeqTimer();
    setHud();
  }

  function consume(e) {
    e.preventDefault();
    e.stopPropagation();
    if (e.stopImmediatePropagation) e.stopImmediatePropagation();
  }

  function handleNormalKey(key, e) {
    const single = key.length === 1;

    if (single && /[0-9]/.test(key)) {
      const fresh = !pending.length && !count;
      if (!(fresh && key === '0')) {
        count = (count + key).replace(/^0+(?=\d)/, '');
        consume(e);
        setHud();
        return;
      }
    }

    const next = pending.concat(key);
    const node = lookup(NORMAL_MAP, next);

    if (!node) {
      if (pending.length) {
        pending = [];
        count = '';
        clearSeqTimer();
        setHud();
      }
      return;
    }

    const kids = childCount(node);

    if (typeof node.run === 'function' && kids === 0) {
      const c = count ? Math.max(1, parseInt(count, 10) || 1) : 1;
      pending = [];
      count = '';
      clearSeqTimer();
      consume(e);
      setHud();
      try {
        node.run(c);
      } catch (err) {
        console.error('[VimLikeHotKey]', err);
      }
      return;
    }

    pending = next;
    consume(e);
    startSeqTimer();
    setHud();
  }

  /* -------------------------------------------------------- 按键入口 */

  function normalizeKey(e) {
    if (e.ctrlKey || e.metaKey || e.altKey) return null;
    const k = e.key;
    if (!k) return null;
    if (k === 'Shift' || k === 'Control' || k === 'Alt' || k === 'Meta' || k === 'CapsLock') return null;
    return k;
  }

  function onKeyDown(e) {
    if (e.defaultPrevented) return;
    if (e.isComposing || e.keyCode === 229) return;
    if (e.repeat && (mode === 'prompt' || mode === 'find' || mode === 'tabs' || mode === 'help')) return;
    if (!isActive()) return;

    const key = normalizeKey(e);
    if (key === null) return;

    /* 我们的输入弹层内部自己处理 */
    if (mode === 'find' || mode === 'prompt') {
      if (key === 'Escape') {
        exitToNormal();
        consume(e);
      }
      return;
    }

    if (mode === 'hint') {
      if (hintKey(key, e)) consume(e);
      return;
    }
    if (mode === 'element') {
      if (elementKey(key, e)) consume(e);
      return;
    }
    if (mode === 'visual') {
      if (visualKey(key)) consume(e);
      return;
    }
    if (mode === 'tabs') {
      if (tabsKey(key, e)) consume(e);
      return;
    }
    if (mode === 'help') {
      if (key === 'Escape' || key === '?' || key === 'q') {
        exitToNormal();
        consume(e);
      } else if (key === 'j' || key === 'k' || key === 'ArrowDown' || key === 'ArrowUp') {
        const p = ui && ui.modal.querySelector('.panel');
        if (p) p.scrollTop += key === 'j' || key === 'ArrowDown' ? 60 : -60;
        consume(e);
      }
      return;
    }

    /* normal */
    const ae = deepActiveElement();
    if (isEditable(ae)) {
      if (key === 'Escape') {
        ae.blur();
        consume(e);
      }
      return;
    }

    handleNormalKey(key, e);
  }

  /* ------------------------------------------------------------ 初始化 */

  /* 鼠标：只做「收起浮层 / 结束当前模式」，绝不阻止默认行为 */
  function onPointerDownPassive(e) {
    if (mode === 'normal' || mode === 'visual') return;
    if (!ui) return;

    let insideUI = false;
    try {
      const path = e && e.composedPath ? e.composedPath() : null;
      insideUI = path ? path.indexOf(ui.host) !== -1 : e.target === ui.host;
    } catch (err) {
      insideUI = false;
    }
    if (insideUI) return; // 点的是我们自己的面板，不动

    exitToNormal(); // 点在页面上：结束搜索 / 收起提示层
  }

  function init() {
    loadSettings().then((s) => {
      S = s;
      setHud();
    });

    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('mousedown', onPointerDownPassive, true);
    window.addEventListener('pointerdown', onPointerDownPassive, true);
  }

  init();
})();

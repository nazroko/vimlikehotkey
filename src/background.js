/* VimLikeHotKey - background (MV3 service worker / event page) */
'use strict';

const isFF =
  typeof browser !== 'undefined' &&
  !!browser.runtime &&
  typeof browser.runtime.getBrowserInfo === 'function';

const api = isFF ? browser : chrome;

/* ---------------- 兼容层：Firefox 用 Promise，Chrome 用回调 ---------------- */

function tabs(method, ...args) {
  if (isFF) return api.tabs[method](...args);
  return new Promise((resolve, reject) => {
    api.tabs[method](...args, (res) => {
      const err = api.runtime.lastError;
      if (err) reject(new Error(err.message));
      else resolve(res);
    });
  });
}

function windows(method, ...args) {
  if (isFF) return api.windows[method](...args);
  return new Promise((resolve, reject) => {
    api.windows[method](...args, (res) => {
      const err = api.runtime.lastError;
      if (err) reject(new Error(err.message));
      else resolve(res);
    });
  });
}

function sessionsRestore() {
  if (!api.sessions || !api.sessions.restore) return Promise.resolve(null);
  if (isFF) return api.sessions.restore().catch(() => null);
  return new Promise((resolve) => {
    api.sessions.restore(() => {
      void api.runtime.lastError;
      resolve(true);
    });
  });
}

/* ---------------- 标签页操作 ---------------- */

async function tabsOfWindow(tabId) {
  const query = {};
  if (typeof tabId === 'number') {
    const self = await tabs('get', tabId).catch(() => null);
    if (self && typeof self.windowId === 'number') query.windowId = self.windowId;
  }
  if (query.windowId === undefined) query.currentWindow = true;
  return tabs('query', query);
}

async function activate(tab) {
  await tabs('update', tab.id, { active: true });
  if (typeof tab.windowId === 'number') {
    await windows('update', tab.windowId, { focused: true }).catch(() => null);
  }
}

async function nextTab(tabId, delta) {
  const list = await tabsOfWindow(tabId);
  if (!list || list.length < 2) return { ok: false };
  let i = list.findIndex((t) => t.id === tabId);
  if (i < 0) i = list.findIndex((t) => t.active);
  const n = (i + delta + list.length) % list.length;
  await activate(list[n]);
  return { ok: true };
}

async function edgeTab(tabId, which) {
  const list = await tabsOfWindow(tabId);
  if (!list || !list.length) return { ok: false };
  const tab = which === 'first' ? list[0] : list[list.length - 1];
  await activate(tab);
  return { ok: true };
}

async function closeTab(tabId) {
  const list = await tabsOfWindow(tabId);
  if (list && list.length <= 1) return { ok: false, reason: 'last' };
  await tabs('remove', tabId);
  return { ok: true };
}

async function listTabs(tabId) {
  const list = await tabsOfWindow(tabId);
  return {
    ok: true,
    tabs: (list || []).map((t) => ({
      id: t.id,
      index: t.index,
      title: t.title || '',
      url: t.url || '',
      active: !!t.active,
      pinned: !!t.pinned,
      audible: !!t.audible
    }))
  };
}

/* ---------------- 消息分发 ---------------- */

async function handle(msg, sender) {
  const tabId = sender && sender.tab ? sender.tab.id : undefined;

  switch (msg && msg.type) {
    case 'nextTab':
      return nextTab(tabId, msg.delta || 1);

    case 'edgeTab':
      return edgeTab(tabId, msg.which);

    case 'closeTab':
      return closeTab(tabId);

    case 'reopenTab':
      await sessionsRestore();
      return { ok: true };

    case 'getTabs':
      return listTabs(tabId);

    case 'activateTab': {
      const t = await tabs('get', msg.tabId).catch(() => null);
      if (!t) return { ok: false };
      await activate(t);
      return { ok: true };
    }

    case 'openUrl': {
      const url = String(msg.url || '');
      if (!/^(https?|file|ftp|chrome|about|view-source|data):/i.test(url)) {
        return { ok: false, reason: 'bad-url' };
      }
      await tabs('create', {
        url,
        active: msg.background ? false : true,
        openerTabId: typeof tabId === 'number' ? tabId : undefined
      });
      return { ok: true };
    }

    case 'duplicateTab': {
      if (typeof tabId !== 'number') return { ok: false };
      await tabs('duplicate', tabId);
      return { ok: true };
    }

    default:
      return { ok: false, reason: 'unknown' };
  }
}

api.runtime.onMessage.addListener((msg, sender, respond) => {
  handle(msg, sender)
    .then((r) => respond(r || { ok: false }))
    .catch((e) => respond({ ok: false, reason: String(e && e.message) }));
  return true;
});

/* 点击工具栏图标 → 打开设置页 */
if (api.action && api.action.onClicked) {
  api.action.onClicked.addListener(() => {
    api.runtime.openOptionsPage();
  });
}

/* 安装时给出一个默认设置 */
api.runtime.onInstalled.addListener(async () => {
  try {
    const cur = await api.storage.sync.get('installed');
    if (!cur || !cur.installed) {
      await api.storage.sync.set({ installed: true, enabled: true });
    }
  } catch (e) {
    /* ignore */
  }
});

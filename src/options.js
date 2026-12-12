/* VimLikeHotKey - options */
'use strict';

const isFF =
  typeof browser !== 'undefined' &&
  !!browser.runtime &&
  typeof browser.runtime.getBrowserInfo === 'function';

const api = isFF ? browser : chrome;

const DEFAULTS = {
  enabled: true,
  excludedHosts: '',
  hintChars: 'sadfjklewcmpgh',
  scrollStep: 70,
  smoothScroll: true,
  showHud: true,
  searchTemplate: 'https://www.bing.com/search?q=%s'
};

const FIELDS = [
  ['enabled', 'checkbox'],
  ['excludedHosts', 'text'],
  ['hintChars', 'text'],
  ['scrollStep', 'number'],
  ['smoothScroll', 'checkbox'],
  ['showHud', 'checkbox'],
  ['searchTemplate', 'text']
];

function getStored() {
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

function setStored(obj) {
  return new Promise((resolve) => {
    try {
      const area = api.storage.sync || api.storage.local;
      const ret = area.set(obj);
      if (ret && typeof ret.then === 'function') ret.then(() => resolve(true), () => resolve(false));
      else area.set(obj, () => resolve(true));
    } catch (e) {
      resolve(false);
    }
  });
}

function fill(settings) {
  for (const [id, kind] of FIELDS) {
    const el = document.getElementById(id);
    if (!el) continue;
    if (kind === 'checkbox') el.checked = !!settings[id];
    else el.value = settings[id] == null ? '' : settings[id];
  }
}

function collect() {
  const out = {};
  for (const [id, kind] of FIELDS) {
    const el = document.getElementById(id);
    if (!el) continue;
    if (kind === 'checkbox') out[id] = el.checked;
    else if (kind === 'number') out[id] = Math.min(400, Math.max(10, parseInt(el.value, 10) || DEFAULTS.scrollStep));
    else out[id] = el.value.trim();
  }
  return out;
}

function flash(msg) {
  const s = document.getElementById('status');
  s.textContent = msg;
  s.classList.add('on');
  clearTimeout(flash._t);
  flash._t = setTimeout(() => s.classList.remove('on'), 1400);
}

document.addEventListener('DOMContentLoaded', async () => {
  fill(await getStored());

  document.getElementById('save').addEventListener('click', async () => {
    const values = collect();
    if (!values.hintChars || values.hintChars.length < 2) {
      values.hintChars = DEFAULTS.hintChars;
      document.getElementById('hintChars').value = DEFAULTS.hintChars;
    }
    values.hintChars = values.hintChars.replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
    document.getElementById('hintChars').value = values.hintChars;

    const ok = await setStored(values);
    flash(ok ? '已保存' : '保存失败');
  });

  document.getElementById('reset').addEventListener('click', async () => {
    fill(DEFAULTS);
    await setStored(DEFAULTS);
    flash('已恢复默认');
  });
});

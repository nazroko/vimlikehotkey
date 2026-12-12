/**
 * VimLikeHotKey content script 冒烟测试
 *
 *   npm install        # 安装 jsdom
 *   npm test
 *
 * jsdom 没有布局引擎，所以这里伪造了 getBoundingClientRect，
 * 让「可视区域内可点击元素」的判定能跑起来。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';

const here = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.resolve(here, '..', 'src', 'content.js');

const html = `<!DOCTYPE html><html><body>
  <h1>Test page</h1>
  <p id="para">Hello world, this is some selectable text for testing purposes only.</p>
  <a id="l1" href="https://example.com/one">one</a>
  <a id="l2" href="https://example.com/two">two</a>
  <a id="l3" href="https://example.com/three" target="_blank">three</a>
  <button id="b1">click me</button>
  <input id="i1" type="text">
  <div id="d1" onclick="void 0">fake button</div>
  <div id="e1">not clickable</div>
</body></html>`;

function makeEnv() {
  const dom = new JSDOM(html, {
    url: 'https://test.local/page/sub',
    runScripts: 'outside-only',
    pretendToBeVisual: true
  });
  const { window } = dom;

  // ---- 伪造布局 ----
  const rects = new WeakMap();
  let counter = 0;
  window.Element.prototype.getBoundingClientRect = function () {
    if (!rects.has(this)) {
      counter += 1;
      const x = 20 + ((counter - 1) % 5) * 150;
      const y = 20 + Math.floor((counter - 1) / 5) * 40;
      rects.set(this, {
        left: x, top: y, width: 100, height: 24,
        right: x + 100, bottom: y + 24, x, y
      });
    }
    return rects.get(this);
  };
  window.document.elementFromPoint = () => null;

  // ---- 记录滚动 ----
  const scrolled = [];
  window.scrollBy = (...args) => scrolled.push(args[0]);
  window.scrollTo = (...args) => scrolled.push(args[0]);

  // ---- 消息通道 ----
  const messages = [];
  window.browser = {
    runtime: {
      getBrowserInfo: () => Promise.resolve({ name: 'Firefox' }),
      sendMessage: (msg) => {
        messages.push(msg);
        if (msg.type === 'getTabs') {
          return Promise.resolve({
            ok: true,
            tabs: [
              { id: 1, index: 0, title: 'A', url: 'https://a.example/', active: false },
              { id: 2, index: 1, title: 'B', url: 'https://b.example/', active: true },
              { id: 3, index: 2, title: 'C', url: 'https://c.example/', active: false }
            ]
          });
        }
        if (msg.type === 'closeTab') return Promise.resolve({ ok: false, reason: 'last' });
        return Promise.resolve({ ok: true });
      },
      onMessage: { addListener() {} }
    },
    storage: {
      sync: {
        get: (d) => Promise.resolve({ ...d }),
        set: () => Promise.resolve()
      },
      onChanged: { addListener() {} }
    }
  };

  window.eval(fs.readFileSync(SRC, 'utf8'));

  return { window, scrolled, messages };
}

function press(window, key, opts = {}) {
  const ev = new window.KeyboardEvent('keydown', {
    key,
    bubbles: true,
    cancelable: true,
    ...opts
  });
  const ae = window.document.activeElement;
  const target = ae && ae !== window.document.body ? ae : window;
  target.dispatchEvent(ev);
  return ev;
}

const shadow = (window) => window.document.getElementById('__vlhk_ui__').shadowRoot;
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));

let pass = 0;
let fail = 0;
function check(name, cond, extra) {
  if (cond) {
    pass++;
    console.log('  \u2713 ' + name);
  } else {
    fail++;
    console.log('  \u2717 ' + name + (extra ? '  \u2192 ' + extra : ''));
  }
}

const { window, scrolled, messages } = makeEnv();
const doc = window.document;

await tick(60);

console.log('\n[1] 滚动 / 计数前缀');
press(window, 'j');
check('j 触发滚动', scrolled.length === 1, JSON.stringify(scrolled));
press(window, '3');
press(window, 'j');
check('3j 滚动 3 倍步长', scrolled.at(-1).top === 70 * 3, JSON.stringify(scrolled.at(-1)));
press(window, 'g');
press(window, 'g');
check('gg 回顶部', scrolled.at(-1).top === 0);

console.log('\n[2] 可编辑区域不抢键');
doc.getElementById('i1').focus();
const before = scrolled.length;
press(window, 'j');
check('输入框内 j 不滚动', scrolled.length === before);
press(window, 'Escape');
check('Esc 让输入框失焦', doc.activeElement === doc.body);

console.log('\n[3] 提示标签 (f)');
press(window, 'f');
let hints = shadow(window).querySelectorAll('.hint');
check('生成提示标签', hints.length >= 5, 'count=' + hints.length);
const firstLabel = hints[0] && hints[0].textContent;
let clicked = false;
doc.getElementById('l1').addEventListener('click', (e) => {
  clicked = true;
  e.preventDefault();
});
for (const ch of firstLabel) press(window, ch);
check('输入标签后点击了对应元素', clicked);
check('f 之后提示层清空', shadow(window).querySelectorAll('.hint').length === 0);

console.log('\n[4] F 新标签打开');
press(window, 'F');
const h2 = shadow(window).querySelectorAll('.hint');
check('F 也生成标签', h2.length >= 5);
for (const ch of h2[0].textContent) press(window, ch);
const opened = messages.find((m) => m.type === 'openUrl');
check('F 走后台开新标签', !!opened && /example\.com/.test(opened.url), JSON.stringify(opened));

console.log('\n[5] 元素循环 (s)');
press(window, 's');
check('s 进入元素模式', shadow(window).querySelector('.focusbox') != null);
press(window, 's');
press(window, 'Escape');
check('Esc 退出元素模式', shadow(window).querySelector('.focusbox') == null);

console.log('\n[6] 帮助面板 (?)');
press(window, '?');
const help = shadow(window).querySelector('.panel.help');
check('? 显示帮助面板', !!help && shadow(window).querySelector('.modal').classList.contains('on'));
check('帮助包含滚动条目', !!help && help.textContent.includes('向下 / 向上滚动'));
press(window, 'Escape');
check('Esc 关闭帮助', !shadow(window).querySelector('.modal').classList.contains('on'));

console.log('\n[7] 标签页 (J / x / T)');
press(window, 'J');
check('J 发送 nextTab', messages.some((m) => m.type === 'nextTab' && m.delta === 1));
press(window, 'x');
await tick(10);
check('x 发送 closeTab', messages.some((m) => m.type === 'closeTab'));

press(window, 'T');
await tick(30);
const rows = shadow(window).querySelectorAll('.trow');
check('T 显示标签页列表', rows.length === 3, 'rows=' + rows.length);
const lab = rows[2].querySelector('.lb').textContent;
for (const ch of lab) press(window, ch);
await tick(20);
check('输入标签字母切换标签页', messages.filter((m) => m.type === 'activateTab').length === 1);

console.log('\n[8] 打开网址 (o)');
press(window, 'o');
const input = shadow(window).querySelector('.panel.bar input');
check('o 打开输入框', !!input);
check('输入框获得焦点', shadow(window).activeElement === input);
press(window, 'Escape');
check('Esc 关闭输入框', !shadow(window).querySelector('.modal').classList.contains('on'));

console.log('\n[9] 页内查找 (/)');
press(window, '/');
check('/ 打开查找框', !!shadow(window).querySelector('.panel.bar input'));
press(window, 'Escape');

console.log('\n[10] 状态角标 HUD');
press(window, 'g');
const hud = shadow(window).querySelector('.hud');
check('多键序列时 HUD 显示缓冲', hud.classList.contains('on') && hud.textContent.includes('g'));
press(window, 'g');
check('完成后 HUD 隐藏', !shadow(window).querySelector('.hud').classList.contains('on'));

console.log('\n[11] 光标 / 选择模式 (v / V)');
doc.caretPositionFromPoint = () => ({
  offsetNode: doc.getElementById('para').firstChild,
  offset: 5
});
press(window, 'v');
check('v 进入光标模式', shadow(window).querySelector('.hud').textContent.includes('CARET'));
const scrollBefore = scrolled.length;
press(window, 'j');
press(window, 'l');
press(window, 'w');
check('光标模式下 j 不滚动页面', scrolled.length === scrollBefore);
press(window, 'v');
check('再按 v 转为选择模式', shadow(window).querySelector('.hud').textContent.includes('VISUAL'));
press(window, 'V');
check('V 切换行选择', shadow(window).querySelector('.hud').textContent.includes('V-LINE'));
press(window, 'Escape');
check('Esc 退出选择模式', !shadow(window).querySelector('.hud').classList.contains('on'));

console.log('\n[12] 查找时输入框保持焦点');
// 模拟 Firefox：window.find() 会把焦点抢回文档
window.find = () => {
  const i = shadow(window).querySelector('.panel.bar input');
  if (i) i.blur();
  return true;
};
press(window, '/');
const finput = shadow(window).querySelector('.panel.bar input');
check('/ 后焦点在输入框', shadow(window).activeElement === finput);
finput.value = 'hello';
finput.dispatchEvent(new window.Event('input', { bubbles: true }));
await tick(20);
check('window.find 抢走焦点后自动夺回', shadow(window).activeElement === finput);
finput.value = 'hello world';
finput.dispatchEvent(new window.Event('input', { bubbles: true }));
await tick(20);
check('连续输入仍保持焦点', shadow(window).activeElement === finput);
press(window, 'Escape');
check('Esc 仍能关闭查找框', !shadow(window).querySelector('.modal').classList.contains('on'));

console.log('\n结果: ' + pass + ' 通过, ' + fail + ' 失败');
process.exit(fail ? 1 : 0);

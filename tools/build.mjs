/**
 * 打包脚本：生成 dist/chrome 与 dist/firefox 两个可直接加载的目录。
 *
 *   node tools/build.mjs
 *
 * 原因：Manifest V3 的后台字段两个浏览器无法共用
 *   - Chromium 系：background.service_worker
 *   - Firefox：background.scripts（Firefox 至今不支持 service_worker）
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.dirname(here);
const dist = path.join(root, 'dist');

const SHARED = ['src', 'icons'];

function copyDir(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDir(s, d);
    else fs.copyFileSync(s, d);
  }
}

function build(target, manifestFile) {
  const out = path.join(dist, target);
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });

  for (const dir of SHARED) copyDir(path.join(root, dir), path.join(out, dir));
  fs.copyFileSync(path.join(root, manifestFile), path.join(out, 'manifest.json'));

  //verify(out, manifestFile);
  console.log('✓ dist/' + target);
}

/** 检查 manifest 里声明的图标是否都打进了包里 */
function verify(out, manifestFile) {
  const manifest = JSON.parse(fs.readFileSync(path.join(out, 'manifest.json'), 'utf8'));
  const icons = new Set();
  for (const v of Object.values(manifest.icons || {})) icons.add(v);
  for (const v of Object.values((manifest.action || {}).default_icon || {})) icons.add(v);

  const missing = [...icons].filter((p) => !fs.existsSync(path.join(out, p)));
  if (missing.length) {
    throw new Error(
      '缺少图标文件：' + missing.join(', ') + '\n请先运行：python3 tools/make_icons.py'
    );
  }
}

build('chrome', 'manifest.json');
build('firefox', 'manifest.firefox.json');
console.log('\n加载方式：');
console.log('  Chromium：设置 → 扩展程序 → 开发者模式 → 加载已解压的扩展程序 → dist/chrome');
console.log('  Firefox ：about:debugging → 本临时扩展 → 临时载入 → dist/firefox/manifest.json');

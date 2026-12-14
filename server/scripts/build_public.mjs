/**
 * 纯网页版前端构建：
 *   frontend/index.html  → server/public/index.html（注入 ?v=<BUILD> 防缓存）
 *   frontend/styles.css  → server/public/styles.css
 *   frontend/js/*.js     → 按文件名顺序合并到 server/public/app.js
 *   server/assets/{bg,icon} → server/public/{bg,icon}
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync, copyFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');          // <项目根>/server
const SRC = path.resolve(ROOT, '..', 'frontend');
const OUT = path.resolve(ROOT, 'public');

if (!existsSync(SRC)) {
  console.error(`!! 找不到前端源码目录：${SRC}`);
  process.exit(1);
}
mkdirSync(OUT, { recursive: true });

// 读取 wrangler.toml 中的 BUILD 作为静态资源版本号（防浏览器旧缓存）
let buildVer = 'dev';
const wranglerPath = path.join(ROOT, 'wrangler.toml');
if (existsSync(wranglerPath)) {
  const m = readFileSync(wranglerPath, 'utf8').match(/BUILD\s*=\s*"([^"]+)"/);
  if (m) buildVer = m[1];
}

// ---------- index.html
let html = readFileSync(path.join(SRC, 'index.html'), 'utf8');
html = html.replace(/__BUILD__/g, encodeURIComponent(buildVer));
writeFileSync(path.join(OUT, 'index.html'), html, 'utf8');

// ---------- styles.css & styles-classic.css
const css = readFileSync(path.join(SRC, 'styles.css'), 'utf8');
writeFileSync(path.join(OUT, 'styles.css'), css, 'utf8');
const classicCssPath = path.join(SRC, 'styles-classic.css');
if (existsSync(classicCssPath)) {
  writeFileSync(path.join(OUT, 'styles-classic.css'), readFileSync(classicCssPath, 'utf8'), 'utf8');
  console.log('public/styles-classic.css 已同步');
}

// ---------- js/*.js → app.js
const jsDir = path.join(SRC, 'js');
const jsFiles = readdirSync(jsDir)
  .filter(f => f.endsWith('.js'))
  .sort();
if (!jsFiles.length) {
  console.error(`!! ${jsDir} 里没有 .js 文件`);
  process.exit(1);
}
const bundle = jsFiles
  .map(f => `// ======== ${f} ========\n` + readFileSync(path.join(jsDir, f), 'utf8').replace(/\r\n/g, '\n'))
  .join('\n');
writeFileSync(path.join(OUT, 'app.js'), bundle, 'utf8');

// ---------- 内置背景图、站点图标与本地叠加资源（先清旧目标目录，避免残留已删除资产）
function syncDir(srcDirs, dstDir, pattern, label) {
  const dirs = (Array.isArray(srcDirs) ? srcDirs : [srcDirs]).filter(d => existsSync(d));
  rmSync(dstDir, { recursive: true, force: true });
  if (!dirs.length) return;
  let copied = 0;
  for (const srcDir of dirs) {
    for (const f of readdirSync(srcDir)) {
      if (!pattern.test(f)) continue;
      if (copied === 0) mkdirSync(dstDir, { recursive: true });
      copyFileSync(path.join(srcDir, f), path.join(dstDir, f));
      copied++;
    }
  }
  if (copied > 0) console.log(`public/${label} 已同步 ${copied} 个文件`);
}

syncDir([path.join(ROOT, 'assets', 'bg'), path.join(ROOT, 'assets', 'local', 'bg')], path.join(OUT, 'bg'), /\.(jpe?g|png|webp)$/i, 'bg');
syncDir([path.join(ROOT, 'assets', 'icon'), path.join(ROOT, 'assets', 'local', 'icon')], path.join(OUT, 'icon'), /\.(svg|png|ico|webp)$/i, 'icon');
syncDir([path.join(ROOT, 'assets', 'banner'), path.join(ROOT, 'assets', 'local', 'banner')], path.join(OUT, 'banner'), /\.(jpe?g|png|webp)$/i, 'banner');

console.log(`public/{index.html,styles.css,app.js} 已生成（v=${buildVer}，合并 ${jsFiles.length} 个模块）`);

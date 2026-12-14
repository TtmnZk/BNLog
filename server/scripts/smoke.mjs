/**
 * 端到端冒烟测试：直接打本地 dev server 的 /api/rpc 与 /api/status。
 *   node scripts/smoke.mjs
 * 会改动数据，跑完记得 `npm run reseed`（或通过 `npm run verify` 跑在临时库上）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { signSession, READ_FNS } from '../src/index.js';
import { _testHelpers } from '../src/handlers.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SEED_FILE = path.resolve(HERE, '..', 'seed.sql');
const BASE = process.env.BASE || 'http://127.0.0.1:8787';
const SECRET = process.env.COOKIE_SECRET || 'local-dev-secret';

// 动态从 seed.sql 推断预期卡数，不再写死 166（线上同步新备份后不会误挂）
function expectedSeedCounts() {
  const txt = fs.existsSync(SEED_FILE) ? fs.readFileSync(SEED_FILE, 'utf8') : '';
  const m = txt.match(/--\s*cards:\s*(\d+),\s*columns:\s*(\d+),\s*tags:\s*(\d+)/);
  if (m) return { cards: Number(m[1]), columns: Number(m[2]), tags: Number(m[3]) };
  return { cards: null, columns: null, tags: null };
}
const SEED_EXPECT = expectedSeedCounts();

const admin = await signSession({ COOKIE_SECRET: SECRET }, {
  uid: '100001', name: 'DevAdmin', role: 'admin', exp: Date.now() + 3600 * 1000
});
const mapper1 = await signSession({ COOKIE_SECRET: SECRET }, {
  uid: '88001', name: 'MapperOne', role: 'mapper', exp: Date.now() + 3600 * 1000
});
const mapper2 = await signSession({ COOKIE_SECRET: SECRET }, {
  uid: '88002', name: 'MapperTwo', role: 'mapper', exp: Date.now() + 3600 * 1000
});

let pass = 0, fail = 0;
const fails = [];

function ok(cond, name, extra) {
  if (cond) { pass++; console.log('  PASS  ' + name); }
  else { fail++; fails.push(name); console.log('  FAIL  ' + name + (extra ? '  -> ' + JSON.stringify(extra) : '')); }
}

async function rpc(fn, args = [], auth = false) {
  const token = auth === true ? admin : (typeof auth === 'string' ? auth : '');
  const res = await fetch(BASE + '/api/rpc', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Cookie: 'bnlog_admin=' + token } : {})
    },
    body: JSON.stringify({ fn, args })
  });
  const j = await res.json().catch(() => ({ ok: false, error: 'bad json' }));
  return { status: res.status, ok: j.ok, data: j.data, error: j.error };
}

// ---------------------------------------------------------------- 0. 状态与路由
console.log('\n== 0. 状态、限流分类与桌面路由清理');
{
  const stRes = await fetch(BASE + '/api/status');
  const st = await stRes.json();
  ok(stRes.status === 200 && st.ok === true && st.db === 'ok', '/api/status 正常', st);
  ok(typeof st.trashed === 'number' && st.trashed === 0, '/api/status 返回 trashed=0', st.trashed);

  ok(READ_FNS.has('apiGetPrefs') && READ_FNS.has('apiGetUi') && READ_FNS.has('apiGetRequestForms'),
    'READ_FNS 包含 apiGetPrefs、apiGetUi 与 apiGetRequestForms');

  const oldSync = await fetch(BASE + '/api/sync/pull');
  ok(oldSync.status === 404, '已移除桌面端 /api/sync/pull (404)', oldSync.status);
}

// ---------------------------------------------------------------- 1. 匿名只读
console.log('\n== 1. 匿名只读');
let initialCards = 0;
let firstColId = '';
let sampleId = '';
{
  const b = await rpc('apiBootstrap');
  ok(b.ok === true, 'apiBootstrap 返回 ok', b);
  ok(b.data.perm.isAdmin === false, '匿名 isAdmin=false');
  initialCards = b.data.cards.length;
  ok(SEED_EXPECT.cards ? initialCards === SEED_EXPECT.cards : initialCards > 0,
    `卡片数匹配 seed（${initialCards}）`, { got: initialCards, expect: SEED_EXPECT.cards });
  ok(SEED_EXPECT.columns ? b.data.columns.length === SEED_EXPECT.columns : b.data.columns.length > 0,
    `列数匹配 seed（${b.data.columns.length}）`);
  ok(SEED_EXPECT.tags ? b.data.tags.length === SEED_EXPECT.tags : b.data.tags.length > 0,
    `标签数匹配 seed（${b.data.tags.length}）`);
  ok(b.data.cards.every(c => c.memo === ''), '匿名拿不到 memo');
  ok(b.data.linkedUser.username === '', '匿名看不到绑定的 osu 账号');

  const c0 = b.data.cards[0];
  sampleId = c0.id;
  firstColId = b.data.columns[0].id;
  ok(!!c0.title, '首卡有标题', c0.title);
  ok(Array.isArray(c0.diffs) && typeof c0.diffs[0].star === 'number', 'diffs 解析成数组且 star 是数字');

  ok(Array.isArray(b.data.bgConfig && b.data.bgConfig.extraBgs) && b.data.bgConfig.extraBgs.length === 0,
    '开源默认 bgConfig.extraBgs 为空数组', b.data.bgConfig && b.data.bgConfig.extraBgs);
  ok(Array.isArray(b.data.requestForms) && b.data.requestForms.length === 1 && b.data.requestForms[0].id === 'general',
    '开源默认包含 1 个通用 Special Request 表单', b.data.requestForms);

  const prefs = await rpc('apiGetPrefs');
  ok(prefs.ok === true && prefs.data && typeof prefs.data.ui === 'object' && typeof prefs.data.bg === 'object' && Array.isArray(prefs.data.requestForms),
    '匿名可调用 apiGetPrefs（含 requestForms）', prefs);

  const w = await rpc('apiUpdateField', [sampleId, 'status', 'DQ']);
  ok(w.ok === false && w.status === 401, '匿名写操作被拒绝 (401)', { status: w.status, error: w.error });

  const tr = await rpc('apiListTrash');
  ok(tr.ok === false && tr.status === 401, '匿名不能读回收站 (401)', tr.status);
}

// ---------------------------------------------------------------- 2. 管理员读
console.log('\n== 2. 管理员读');
{
  const b = await rpc('apiBootstrap', [], true);
  ok(b.ok === true && b.data.perm.isAdmin === true, '管理员 isAdmin=true');
  ok(b.data.cards.filter(c => c.memo).length > 0, '管理员能拿到 memo',
    b.data.cards.filter(c => c.memo).length);
  ok(b.data.linkedUser.username === 'DevAdmin', 'linkedUser 来自会话', b.data.linkedUser);
}

// ---------------------------------------------------------------- 3. 单卡字段
console.log('\n== 3. 单卡字段');
{
  const before = (await rpc('apiLoadCards', [], true)).data.find(c => c.id === sampleId);
  ok(!!before, '找到测试卡片');

  const r1 = await rpc('apiUpdateField', [sampleId, 'status', 'DQ'], true);
  ok(r1.ok === true && r1.data === true, '改状态成功', r1);
  let after = (await rpc('apiLoadCards', [], true)).data.find(c => c.id === sampleId);
  ok(after.bnStatus === 'DQ', '状态已落库', after.bnStatus);

  await rpc('apiUpdateField', [sampleId, 'memo', 'hello from smoke'], true);
  after = (await rpc('apiLoadCards', [], true)).data.find(c => c.id === sampleId);
  ok(after.memo === 'hello from smoke', 'memo 已落库', after.memo);

  const bad = await rpc('apiUpdateField', [sampleId, 'nope', 'x'], true);
  ok(bad.ok === false, '未知字段被拒绝', bad.error);

  await rpc('apiUpdateField', [sampleId, 'status', before.bnStatus], true);
  await rpc('apiUpdateField', [sampleId, 'memo', before.memo], true);
}

// ---------------------------------------------------------------- 4. 拖拽排序
console.log('\n== 4. 拖拽排序');
{
  const all = (await rpc('apiLoadCards', [], true)).data;
  const card = all.find(c => c.category !== 'Inbox') || all[0];
  const target = 'Inbox';

  const r = await rpc('apiReorderCard', [card.id, target, null], true);
  ok(r.ok === true && r.data.ok === true, '拖拽返回 ok', r);
  ok(r.data.columnId === target, '返回目标列');
  ok(Array.isArray(r.data.order) && r.data.order.length === all.length, '返回完整有序 order 列表');

  const after = (await rpc('apiLoadCards', [], true)).data.find(c => c.id === card.id);
  ok(after.category === target, '卡片已移动到目标列', after.category);

  const inbox = (await rpc('apiLoadCards', [], true)).data.filter(c => c.category === 'Inbox');
  ok(inbox[inbox.length - 1].id === card.id, '无锚点时落在列尾', inbox.map(c => c.id).slice(-2));

  await rpc('apiReorderCard', [card.id, card.category, null], true);

  // 单列原子重排（apiReorderColumn）
  const colCards = (await rpc('apiLoadCards', [], true)).data.filter(c => c.category === firstColId);
  if (colCards.length >= 2) {
    const reversed = colCards.map(c => c.id).reverse();
    const rc = await rpc('apiReorderColumn', [firstColId, reversed], true);
    ok(rc.ok === true && rc.data.ok === true && rc.data.updated === reversed.length, 'apiReorderColumn 单列重排成功', rc);
    const afterCol = (await rpc('apiLoadCards', [], true)).data.filter(c => c.category === firstColId).map(c => c.id);
    ok(afterCol[0] === reversed[0] && afterCol[afterCol.length - 1] === reversed[reversed.length - 1], '单列顺序已按新排序落库');
  }
}

// ---------------------------------------------------------------- 5. 批量与软删除 / 回收站
console.log('\n== 5. 批量、分片与软删除/回收站');
{
  const all = (await rpc('apiLoadCards', [], true)).data;
  const ids = all.slice(0, 3).map(c => c.id);

  const u = await rpc('apiBulkUpdate', [ids, 'status', 'Queue'], true);
  ok(u.ok === true && u.data.updated === 3, '批量改状态 3 张', u.data);
  const after = (await rpc('apiLoadCards', [], true)).data.filter(c => ids.includes(c.id));
  ok(after.every(c => c.bnStatus === 'Queue'), '3 张状态都是 Queue');

  // 超过 100 条 ID 的分片更新（验证 D1 绑定参数上限分片）
  const chunkIds = [...ids, ...Array.from({ length: 115 }, (_, i) => 'ghost_' + i)];
  const chunkRes = await rpc('apiBulkUpdate', [chunkIds, 'status', 'Queue'], true);
  ok(chunkRes.ok === true && chunkRes.data.updated === 3, '118 条 ID 分片批量更新正常', chunkRes);

  const m = await rpc('apiBulkMove', [ids, firstColId], true);
  ok(m.ok === true && m.data.moved === 3, '批量移动 3 张', m.data);
  const moved = (await rpc('apiLoadCards', [], true)).data.filter(c => ids.includes(c.id));
  ok(moved.every(c => c.category === firstColId), '3 张都到了目标列');

  const bad = await rpc('apiBulkMove', [ids, 'col_nope'], true);
  ok(bad.ok === false, '移动到不存在的列被拒绝', bad.error);

  // 软删除 → 回收站可见 → 恢复 → 再次软删 → 彻底清空
  const delId = ids[0];
  const beforeDel = (await rpc('apiLoadCards', [], true)).data.length;
  const d = await rpc('apiBulkDelete', [[delId]], true);
  ok(d.ok === true && d.data.deleted === 1, '批量软删除 1 张', d.data);
  const afterDel = (await rpc('apiLoadCards', [], true)).data.length;
  ok(afterDel === beforeDel - 1, `软删后活跃卡少 1 张（${beforeDel} → ${afterDel}）`, afterDel);

  const trash1 = await rpc('apiListTrash', [], true);
  ok(trash1.ok === true && trash1.data.some(c => c.id === delId), '回收站里能查到被删卡片', trash1.data.length);

  const rest = await rpc('apiRestoreCards', [[delId]], true);
  ok(rest.ok === true && rest.data.restored === 1, '从回收站恢复卡片成功', rest.data);
  const afterRestore = (await rpc('apiLoadCards', [], true)).data.length;
  ok(afterRestore === beforeDel, `恢复后活跃卡还原（${afterRestore}）`);

  await rpc('apiDeleteCard', [delId], true);
  const purge = await rpc('apiPurgeTrash', [[delId]], true);
  ok(purge.ok === true && purge.data.purged === 1, '彻底清理回收站单卡成功', purge.data);
  const trash2 = await rpc('apiListTrash', [], true);
  ok(trash2.ok === true && !trash2.data.some(c => c.id === delId), '彻底清理后回收站不再有该卡');

  const over = await rpc('apiBulkUpdate', [Array.from({ length: 501 }, (_, i) => 'id' + i), 'status', 'DQ'], true);
  ok(over.ok === false, '超过 500 张被拒绝', over.error);
}

// ---------------------------------------------------------------- 6. 列、标签与偏好同步
console.log('\n== 6. 列、标签改名级联与 UI/BG 偏好');
{
  const cols = (await rpc('apiGetColumns', [], true)).data;
  const r = await rpc('apiSaveColumns', [[...cols, { id: 'col_test', name: 'Test' }]], true);
  ok(r.ok === true, '原子保存列成功');
  ok((await rpc('apiGetColumns', [], true)).data.length === cols.length + 1, '列数 +1');

  const d = await rpc('apiDeleteColumn', ['col_test'], true);
  ok(d.ok === true, '删除列成功', d);
  ok((await rpc('apiGetColumns', [], true)).data.length === cols.length, '列数回到原值');

  const empty = await rpc('apiSaveColumns', [[]], true);
  ok(empty.ok === false, '空列数组被拒绝', empty.error);

  // 标签改名级联测试
  const tags = (await rpc('apiGetTags', [], true)).data;
  const targetTag = tags.find(t => t.name === 'Queue') || tags[0];
  const renamed = targetTag.name + '_SmokeRename';
  const renamedTags = tags.map(t => t.name === targetTag.name ? { name: renamed, color: t.color, oldName: t.name } : t);
  const st1 = await rpc('apiSaveTags', [renamedTags], true);
  ok(st1.ok === true, '标签改名保存成功');
  const cardsAfterRename = (await rpc('apiLoadCards', [], true)).data;
  ok(cardsAfterRename.some(c => c.bnStatus === renamed) && !cardsAfterRename.some(c => c.bnStatus === targetTag.name),
    '卡片 status 已随标签改名级联更新');
  // 改回去
  const revertTags = renamedTags.map(t => t.name === renamed ? { name: targetTag.name, color: t.color, oldName: renamed } : t);
  await rpc('apiSaveTags', [revertTags], true);

  // UI & BG 偏好时间戳（含 deskFold）
  const uiRes = await rpc('apiSaveUi', [{ accent: 'teal', deskFold: { [firstColId]: 1 } }], true);
  ok(uiRes.ok === true && uiRes.data.accent === 'teal' && uiRes.data.deskFold && uiRes.data.deskFold[firstColId] === 1 && typeof uiRes.data._t === 'number',
    'apiSaveUi 写入 accent + deskFold 并返回 _t', uiRes.data);
  const titleRes = await rpc('apiSaveUi', [{ siteTitle: 'Custom Board' }], true);
  ok(titleRes.ok === true && titleRes.data.siteTitle === 'Custom Board' && titleRes.data.defaultSiteTitle === 'BN log',
    'apiSaveUi 支持 siteTitle 并返回默认 defaultSiteTitle', titleRes.data);
  const titleReset = await rpc('apiSaveUi', [{ siteTitle: '' }], true);
  ok(titleReset.ok === true && titleReset.data.siteTitle === '', 'apiSaveUi 支持清空 siteTitle 恢复默认');
  const bgRes = await rpc('apiSaveBg', [{ url: '/bg/dusk.jpg', blur: 12, dim: 60, size: 'cover', position: 'center', icon: '' }], true);
  ok(bgRes.ok === true && bgRes.data.blur === 12 && typeof bgRes.data._t === 'number', 'apiSaveBg 写入并返回 _t', bgRes.data);
  const animBgRes = await rpc('apiSaveBg', [{ url: 'anim:endfield', blur: 0, dim: 55, size: 'cover', position: 'center', icon: '' }], true);
  ok(animBgRes.ok === true && animBgRes.data.url === 'anim:endfield'
    && animBgRes.data.styleDefaults && animBgRes.data.styleDefaults.endfield === 'anim:endfield'
    && animBgRes.data.styleDefaults.classic === 'anim:classic',
    'apiSaveBg 支持 anim:endfield 并返回默认 styleDefaults', animBgRes.data);
}

// ---------------------------------------------------------------- 7. osu! 集成
console.log('\n== 7. osu! 集成');
{
  const url = await rpc('apiGetAuthUrl');
  ok(url.ok === true && url.data === '/api/osu/login', '登录地址正确', url.data);

  const add = await rpc('apiAddCardEx', ['https://osu.ppy.sh/beatmapsets/1234567'], true);
  ok(add.ok === false, '没有 client secret 时新增卡片给出错误', add.error);
  ok(!/undefined/.test(String(add.error)), '错误信息不是 undefined', add.error);
}

// ---------------------------------------------------------------- 8. 动态 Special Form 配置、严格纯链接 + 24h 冷却 + 管理员审核队列
console.log('\n== 8. 动态 Special Form、严格纯链接 + 24h 冷却 + 管理员审核');
{
  const preStatus = await (await fetch(BASE + '/api/status')).json();
  const reqId1 = '9911001';
  const reqId2 = '9911002';
  const reqId3 = '9911003';

  const mapperSaveForms = await rpc('apiSaveRequestForms', [[]], mapper1);
  ok(mapperSaveForms.ok === false && mapperSaveForms.status === 401, '非管理员不能修改 Special Request Forms', mapperSaveForms);

  const badSlug = await rpc('apiSaveRequestForms', [[{ id: 'all', title: 'Bad' }]], true);
  ok(badSlug.ok === false, '拒绝保留关键字 all 作为表单 ID', badSlug.error);

  const badRef = await rpc('apiSaveRequestForms', [[{ id: 'f1', title: 'F1', refUrl: 'javascript:alert(1)' }]], true);
  ok(badRef.ok === false, '拒绝非 http(s) 参考链接（防 XSS）', badRef.error);

  const badBanner = await rpc('apiSaveRequestForms', [[{ id: 'f1', title: 'F1', banner: 'data:image/svg+xml;base64,PHN2Zz4=' }]], true);
  ok(badBanner.ok === false, '拒绝 SVG data URL 横幅（防 XSS）', badBanner.error);

  const savedForms = await rpc('apiSaveRequestForms', [[
    {
      id: 'custom-a',
      title: 'Custom Form A',
      subtitle: 'Link only · no tags',
      banner: 'https://example.com/banner-a.png',
      accent: '#e8305a',
      rules: 'Line 1 rule\nLine 2 reminder',
      refLabel: 'Reference',
      refUrl: 'https://example.com/ref',
      tagLabel: '',
      tags: [],
      minLengthSec: 0,
      enabled: true
    },
    {
      id: 'custom-b',
      title: 'Custom Form B',
      subtitle: 'With preset tags & min length',
      banner: '',
      accent: '#0284c7',
      rules: '4:00+ preferred.',
      refLabel: '',
      refUrl: '',
      tagLabel: 'Style Tag',
      tags: ['Alpha', 'Beta'],
      minLengthSec: 240,
      enabled: true
    },
    {
      id: 'closed-c',
      title: 'Closed Form',
      subtitle: 'Disabled channel',
      banner: '',
      accent: '',
      rules: 'Temporarily closed.',
      refLabel: '',
      refUrl: '',
      tagLabel: '',
      tags: [],
      minLengthSec: 0,
      enabled: false
    }
  ]], true);
  ok(savedForms.ok === true && savedForms.data.forms.length === 3 && Number(savedForms.data._t) > 0,
    '管理员可动态创建/保存多个自定义 Special Form', savedForms);

  const mapperForms = await rpc('apiGetRequestForms', [], mapper1);
  ok(mapperForms.ok === true && mapperForms.data.length === 2 && !mapperForms.data.some(f => f.id === 'closed-c'),
    '非管理员仅看到已启用的 Special Form', mapperForms.data);

  const anonReq = await rpc('apiSubmitRequest', [`https://osu.ppy.sh/beatmapsets/${reqId1}`, 'custom-a']);
  ok(anonReq.ok === false, '匿名未验证不能提交 request');

  for (const fn of ['apiListRequests', 'apiListTrash', 'apiAddCard']) {
    const blocked = await rpc(fn, [], mapper1);
    ok(blocked.ok === false, `mapper 身份被拦截: ${fn}`, blocked);
  }
  const blockedAccept = await rpc('apiAcceptRequest', [reqId1], mapper1);
  ok(blockedAccept.ok === false, 'mapper 不能接纳请求');

  const noCh = await rpc('apiSubmitRequest', [`https://osu.ppy.sh/beatmapsets/${reqId1}`], mapper1);
  ok(noCh.ok === false, '缺少 Special Form 频道被拒绝 (400)', noCh.error);

  const badCh = await rpc('apiSubmitRequest', [`https://osu.ppy.sh/beatmapsets/${reqId1}`, 'dm'], mapper1);
  ok(badCh.ok === false, '非法频道被拒绝 (400)', badCh.error);

  const closedCh = await rpc('apiSubmitRequest', [`https://osu.ppy.sh/beatmapsets/${reqId1}`, 'closed-c'], mapper1);
  ok(closedCh.ok === false, '已停用的表单被拒绝 (400)', closedCh.error);

  const extraTagOnTagless = await rpc('apiSubmitRequest', [`https://osu.ppy.sh/beatmapsets/${reqId1}`, 'custom-a', 'Alpha'], mapper1);
  ok(extraTagOnTagless.ok === false, '无预设标签的表单禁止附带标签文本', extraTagOnTagless.error);

  const freeTextTag = await rpc('apiSubmitRequest', [`https://osu.ppy.sh/beatmapsets/${reqId1}`, 'custom-b', 'please mod my map'], mapper1);
  ok(freeTextTag.ok === false, '预设标签字段不允许任意自由文本（零交流）', freeTextTag.error);

  const chatPre = await rpc('apiSubmitRequest', [`please mod https://osu.ppy.sh/beatmapsets/${reqId1}`, 'custom-a'], mapper1);
  ok(chatPre.ok === false, '拒绝前缀附带文字的请求（零交流）', chatPre.error);

  const chatPost = await rpc('apiSubmitRequest', [`https://osu.ppy.sh/beatmapsets/${reqId1} thx`, 'custom-a'], mapper1);
  ok(chatPost.ok === false, '拒绝后缀附带文字的请求（零交流）', chatPost.error);

  const okSub1 = await rpc('apiSubmitRequest', [`https://osu.ppy.sh/beatmapsets/${reqId1}`, 'custom-a'], mapper1);
  ok(okSub1.ok === true && String(okSub1.data.id) === reqId1 && okSub1.data.channel === 'custom-a' && okSub1.data.genre === '' && Number(okSub1.data.nextRequestAt) > Date.now(),
    '验证后的 mapper 可通过自定义表单提交纯链接并进入 24h 冷却', okSub1);

  const dupByM2 = await rpc('apiSubmitRequest', [`https://osu.ppy.sh/beatmapsets/${reqId1}`, 'custom-b', 'Alpha'], mapper2);
  ok(dupByM2.ok === false, '重复待审核链接被拒绝且不消耗别人额度', dupByM2.error);

  const cdBlocked = await rpc('apiSubmitRequest', [`https://osu.ppy.sh/beatmapsets/${reqId2}`, 'custom-b', 'Alpha'], mapper1);
  ok(cdBlocked.ok === false && /24 hours/i.test(String(cdBlocked.error)),
    '同一 mapper 24 小时内跨频道禁止提交第 2 个链接', cdBlocked.error);

  const okSub2 = await rpc('apiSubmitRequest', [`https://osu.ppy.sh/beatmapsets/${reqId2}`, 'custom-b', 'Alpha'], mapper2);
  ok(okSub2.ok === true && String(okSub2.data.id) === reqId2 && okSub2.data.channel === 'custom-b' && okSub2.data.genre === 'Alpha',
    '第 2 位 mapper 可通过带预设标签的表单提交 1 个链接', okSub2);

  const pubStatus = await (await fetch(BASE + '/api/status')).json();
  ok(pubStatus.cards === preStatus.cards, '待审核队列不计入公开卡片数');
  const mapperCards = (await rpc('apiLoadCards', [], mapper1)).data;
  ok(!mapperCards.some(c => c.id === reqId1 || c.id === reqId2), '非管理员看板不可见待审核请求');
  ok(mapperCards.every(c => !c.reqChannel && !c.reqGenre), '非管理员读不到 reqChannel / reqGenre');

  const bootMapper = await rpc('apiBootstrap', [], mapper1);
  ok(bootMapper.ok === true && bootMapper.data.perm.verified === true && bootMapper.data.perm.role === 'mapper'
    && bootMapper.data.pendingCount === 0 && Number(bootMapper.data.perm.nextRequestAt) > Date.now()
    && bootMapper.data.requestForms.length === 2,
    'mapper bootstrap 返回已验证身份、冷却截止时间与已启用表单列表', bootMapper.data && bootMapper.data.perm);

  const bootAdmin = await rpc('apiBootstrap', [], true);
  ok(bootAdmin.ok === true && bootAdmin.data.pendingCount >= 2 && bootAdmin.data.requestForms.length === 3,
    '管理员 bootstrap 返回 pendingCount 与全部 3 个表单');

  const pendingList = await rpc('apiListRequests', [], true);
  ok(pendingList.ok === true
    && pendingList.data.some(c => c.id === reqId1 && c.requestedBy === 'MapperOne' && c.reqChannel === 'custom-a' && c.reqGenre === '')
    && pendingList.data.some(c => c.id === reqId2 && c.requestedBy === 'MapperTwo' && c.reqChannel === 'custom-b' && c.reqGenre === 'Alpha'),
    '管理员待审核页面可见自定义频道与标签元数据');

  const acc = await rpc('apiAcceptRequest', [reqId1], true);
  ok(acc.ok === true, '管理员快速接纳请求', acc);
  const cardsAfterAcc = (await rpc('apiLoadCards', [], true)).data;
  const acceptedCard = cardsAfterAcc.find(c => c.id === reqId1);
  ok(acceptedCard && acceptedCard.category === 'Inbox', '接纳后进入 Inbox');

  const rej = await rpc('apiRejectRequest', [reqId2], true);
  ok(rej.ok === true, '管理员快速拒绝请求', rej);
  const trashAfterRej = (await rpc('apiListTrash', [], true)).data;
  ok(trashAfterRej.some(c => c.id === reqId2), '拒绝后归档进仅管理员可见的回收站');

  const cdAfterRej = await rpc('apiSubmitRequest', [`https://osu.ppy.sh/beatmapsets/${reqId3}`, 'custom-a'], mapper2);
  ok(cdAfterRej.ok === false && /24 hours/i.test(String(cdAfterRej.error)),
    '被拒绝不重置该 mapper 的 24 小时冷却', cdAfterRej.error);

// ---------------------------------------------------------------- 9. osu! API 合规限速、60s 冷却、429 退避与 reqMeta 保留
console.log('\n== 9. osu! API 合规限速、冷却与退避');
  const cdRefresh = await rpc('apiRefreshCard', [reqId1], true);
  ok(cdRefresh.ok === false && /Please wait \d+s/i.test(String(cdRefresh.error)),
    '单卡 60 秒刷新冷却拦截生效', cdRefresh.error);

  const batchFresh = await rpc('apiSyncBatch', [[reqId1], 22000], true);
  ok(batchFresh.ok === true && batchFresh.data.done === true && batchFresh.data.skipped === 1
    && batchFresh.data.updated === 0 && batchFresh.data.processed === 1 && batchFresh.data.rateLimited === false,
    '批量同步自动跳过 10 分钟内刚同步卡片', batchFresh.data);

  const afterBatchCards = (await rpc('apiLoadCards', [], true)).data || [];
  const reqCardStill = afterBatchCards.find(c => c.id === reqId1);
  ok(reqCardStill && reqCardStill.reqChannel === 'custom-a', '同步后保留 Special Form reqMeta 元数据');

  const rankedCard = afterBatchCards.find(c => String(c.bnStatus || '').toLowerCase() === 'ranked');
  if (rankedCard) {
    const batchRanked = await rpc('apiSyncBatch', [[rankedCard.id], 22000], true);
    ok(batchRanked.ok === true && batchRanked.data.done === true && batchRanked.data.skipped === 1 && batchRanked.data.updated === 0,
      '批量同步自动跳过 Ranked 历史图', batchRanked.data);
  }

  ok(_testHelpers.parseRetryAfterMs('3', 0) === 3000 && _testHelpers.parseRetryAfterMs(null, 1) === 4000,
    'Retry-After 秒数与指数退避默认时间解析正确');

  const sleepsOk = [];
  let hitsOk = 0;
  const okRes = await _testHelpers.osuFetch('https://osu.ppy.sh/api/v2/beatmapsets/1', {}, {
    fetchImpl: async () => {
      hitsOk++;
      if (hitsOk <= 2) return new Response('', { status: 429, headers: { 'Retry-After': '1' } });
      return new Response('{}', { status: 200 });
    },
    sleepImpl: async (ms) => { sleepsOk.push(ms); }
  });
  ok(okRes.status === 200 && hitsOk === 3 && sleepsOk.length === 2,
    '429 遇到 Retry-After=1 时退避重试并在第 3 次成功', { hitsOk, sleepsOk });

  let errExhaust = null;
  const sleepsEx = [];
  try {
    await _testHelpers.osuFetch('https://osu.ppy.sh/api/v2/beatmapsets/1', {}, {
      fetchImpl: async () => new Response('', { status: 429, headers: { 'Retry-After': '1' } }),
      sleepImpl: async (ms) => { sleepsEx.push(ms); }
    });
  } catch (e) { errExhaust = e; }
  ok(errExhaust && errExhaust.code === 'OSU_RATE_LIMIT' && errExhaust.status === 429 && sleepsEx.length === 2,
    '429 连续超限 2 次退避后抛 OSU_RATE_LIMIT 停止继续打 API', { code: errExhaust && errExhaust.code, sleeps: sleepsEx.length });

  let errLong = null;
  const sleepsLong = [];
  try {
    await _testHelpers.osuFetch('https://osu.ppy.sh/api/v2/beatmapsets/1', {}, {
      fetchImpl: async () => new Response('', { status: 429, headers: { 'Retry-After': '60' } }),
      sleepImpl: async (ms) => { sleepsLong.push(ms); }
    });
  } catch (e) { errLong = e; }
  ok(errLong && errLong.code === 'OSU_RATE_LIMIT' && errLong.retryAfter === 60 && sleepsLong.length === 0,
    'Retry-After 超过单批等待上限时不死等，立刻返回 retryAfter=60', { retryAfter: errLong && errLong.retryAfter, sleeps: sleepsLong.length });

  await rpc('apiDeleteCard', [reqId1], true);
  await rpc('apiPurgeTrash', [[reqId1, reqId2]], true);
}

console.log('\n----------------------------------------');
console.log('passed ' + pass + ' / ' + (pass + fail));
if (fail) {
  console.log('failures: ' + fails.join(' | '));
  process.exit(1);
}

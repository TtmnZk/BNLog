/**
 * 本地测试用：伪造一个管理员会话 cookie（跳过 osu! OAuth 回调）。
 *   node scripts/dev-session.mjs                     # 打印 cookie 值
 *   node scripts/dev-session.mjs 100001 Tester       # 指定 uid / 昵称
 *
 * 用curl测试：
 *   curl -s -X POST http://127.0.0.1:8787/api/rpc \
 *     -H "Content-Type: application/json" \
 *     -H "Cookie: bnlog_admin=<上面打印的值>" \
 *     -d '{"fn":"apiBootstrap","args":[]}'
 */
import { signSession } from '../src/index.js';

const secret = process.env.COOKIE_SECRET || 'local-dev-secret';
const uid = process.argv[2] || '100001';
const name = process.argv[3] || 'DevAdmin';

const value = await signSession({ COOKIE_SECRET: secret }, {
  uid,
  name,
  exp: Date.now() + 7 * 24 * 3600 * 1000
});

console.log(value);

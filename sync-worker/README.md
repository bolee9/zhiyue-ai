# 知阅 AI 账号同步服务部署说明

Cloudflare Worker + D1，免费额度足够个人使用（D1 5GB、Worker 每天 10 万次请求）。
预计部署时间约 5 分钟，两种方式选一。

## 方式一：控制台操作（手机浏览器也能做）

1. 登录 Cloudflare 控制台 → 左侧「存储和数据库」→「D1 SQL 数据库」→「创建数据库」，
   名称填 `zhiyue-sync`。
2. 进入该数据库 →「控制台」页签，把本目录 `schema.sql` 的内容整段粘贴执行（建表）。
3. 左侧「Workers 和 Pages」→「创建」→「Worker」，名称填 `zhiyue-sync`，部署默认代码。
4. 进入该 Worker →「编辑代码」，删掉默认代码，把本目录 `worker.js` 全文粘贴进去，点「部署」。
5. Worker 页 →「设置」→「绑定」→「添加绑定」→ 选 D1 数据库：
   变量名称填 `DB`，数据库选 `zhiyue-sync`，保存。
6. 记下 Worker 地址（形如 `https://zhiyue-sync.<你的子域>.workers.dev`），
   在 App「我的 → 账号与同步」里填入并保存，再注册账号即可。

验证：浏览器打开 `https://<Worker 地址>/health`，应返回 `{"ok":true,...}`。

## 方式二：wrangler 命令行（有电脑时）

```bash
cd sync-worker
npx wrangler login
npx wrangler d1 create zhiyue-sync        # 把输出的 database_id 填入 wrangler.toml
npx wrangler d1 execute zhiyue-sync --remote --file schema.sql
npx wrangler deploy
```

## 书籍文件同步（可选，本期预留）

数据同步（进度/笔记/书签/书架/设置）开箱即用。书籍文件同步需要 R2：
控制台创建 R2 存储桶 `zhiyue-books`，在 Worker 绑定里添加 R2 绑定，
变量名称填 `FILES`。未绑定时文件接口返回 501 说明，不影响数据同步。

## 安全说明

- 密码 PBKDF2-SHA256 加盐哈希存储，服务端不保存明文
- 登录令牌库中只存哈希，30 天过期，刷新时轮换
- 所有数据按 user_id 隔离；登录失败 10 次/10 分钟限流
- 数据只存在你自己的 Cloudflare 账号里

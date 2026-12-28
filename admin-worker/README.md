# zhiyue-admin 远程配置后台（免编译加内容）

- 后台网页：https://zhiyue-admin.xlb8712403.workers.dev/admin （手机可用，令牌登录）
- 公开配置：https://zhiyue-admin.xlb8712403.workers.dev/config.json （App 启动拉取+缓存）
- 管理接口：GET/PUT /api/config，Bearer 令牌保护
- 存储：Cloudflare KV 命名空间 zhiyue-admin（免费额度）；令牌存 Worker secret，
  本地副本 ~/workspace/zhiyue-ai/.admin_token（chmod 600，gitignore）
- 可编辑：播客推荐 / 书源推荐 / 公告横幅 / 推荐书单 / 功能开关 /
  AI·TTS 模型预设 / 版本更新提示 / 默认设置下发 / 搜索热词与热门分类
- 保存即生效；后台为空时 App 不显示推荐区（不内置推荐）
- 重新部署：python3 admin-worker/deploy.py（令牌复用本地副本）

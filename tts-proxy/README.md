# 知阅 AI 语音代理部署说明

## 需要你本人注册的两个账号（涉及实名/付款，助手不能代注册）
1. Cloudflare 账号（免费）：dash.cloudflare.com 注册，Workers 免费版每天 10 万次请求，个人朗读足够。
2. Azure 账号 + Speech 资源：portal.azure.com 注册（需绑卡验证，免费层 F0 每月 50 万字符神经语音免费，超出才收费；不想被扣费就只用 F0 并在后台设预算提醒）。

## 部署步骤（约 10 分钟）
1. Azure 门户 → 创建资源 → Speech → 定价层选 F0（免费）→ 区域选 East Asia → 创建后在「密钥和终结点」复制 KEY 1 和区域名。
2. Cloudflare → Workers 和 Pages → 创建 Worker → 把 worker.js 全部内容粘贴进去 → 部署，得到 https://xxx.workers.dev 地址。
3. Worker 设置 → 变量：添加 AZURE_KEY、AZURE_REGION（加密变量）；可选 PROXY_TOKEN 自定义一串密码。
4. 打开知阅 AI 设置 → 朗读引擎选「云端神经语音」→ 填代理地址 https://xxx.workers.dev → 选音色试听。

## 费用
- Cloudflare Workers 免费版：0 元
- Azure Speech F0：每月 50 万字符免费（约听 25 小时书），超出部分约 16 美元/百万字符；F0 超额会直接停用不会扣费（以 Azure 官网为准）。

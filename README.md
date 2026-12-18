# VLA Prompt 生成器

输入中文机器人操作描述，可选上传一张 JPEG 或 PNG 场景图，生成可分别复制的英文 VLA Prompt。页面优先提供标准版。任务有值得取舍的细节时，还会提供简洁版、详细版或两者。遇到关键歧义时先用中文追问。生成规则见 [Worker 的提示词配置](worker/src/prompt.mjs)，后端通过 OpenAI 兼容接口调用火山 AI 网关。

访客无需登录。后端每天最多接受每浏览器 100 次、全站 1000 次模型调用，以北京时间零点为界。同一 IP 每分钟最多启动 15 次请求。浏览器额度依赖本地标识，更换浏览器或清除站点数据可能重置个人额度，全站上限由服务端统一执行。无效输入不占额度，请求一旦发往网关就计一次。后端计数存储不保存任务原文或图片。

## 云端示例图

本地启动或部署 Worker 前，将用于演示的 JPEG 放在 `worker/src/private/vla-bottle-scene.jpg`，然后部署 Worker。该目录由 Git 忽略。网页从 Worker 的 `/examples/bottle-scene.jpg` 下载图片用于展示，生成时只提交操作描述和 `bottle-scene` 标识。Worker 读取同一份图片并直接发给火山 AI 网关。请使用允许公开展示和交给网关处理的示例素材。

## 本地联调

在 `worker/.dev.vars` 中配置以下三项。该文件由 Git 忽略。网关地址填到 `/v1`，备注中的示例域名需要替换。使用 `openssl rand -hex 32` 生成独立的 IP 限速密钥。

```dotenv
VOLC_GATEWAY_BASE_URL="https://gateway.example.com/v1"
VOLC_GATEWAY_API_KEY="填入实际网关密钥"
QUOTA_IP_SECRET="填入随机密钥"
```

在两个终端分别运行：

```sh
cd worker
npx wrangler@4 dev --port 8787
```

```sh
python3 -m http.server 8000 --bind 127.0.0.1 --directory site
```

打开 [本地网页](http://localhost:8000)，分别提交一条纯文字任务和一条带图任务。纯文字走 `deepseek-v4-flash`，带图走 `doubao-seed-2.1-pro`。再试「把杯子放过去」并补充目标位置，检查追问和生成流程。

## 发布

1. 在 GitHub 创建仓库，将项目提交到 `main`。默认的 Pages Origin 是 `https://<OWNER>.github.io`，不包含仓库路径。
2. 在 Cloudflare 登录后，进入 `worker/`，使用 Pages 的 Origin 部署，例如 `npx wrangler@4 deploy --var ALLOWED_ORIGIN:https://OWNER.github.io`。后续部署同样传入该 Origin。
3. 通过 Cloudflare 控制台的 **Settings → Variables and Secrets**，添加 `VOLC_GATEWAY_BASE_URL`、`VOLC_GATEWAY_API_KEY` 和 `QUOTA_IP_SECRET`。网关地址填到 `/v1`，API Key 和 IP 限速密钥使用 Secret 类型。用 Worker 部署输出中的 HTTPS 地址作为下一步的仓库变量。
4. 在 GitHub 的 Settings → Secrets and variables → Actions → Variables 创建 `VLA_API_URL`，值为 Worker 的 HTTPS Origin。在 Settings → Pages 将 Source 设为 GitHub Actions，再从 Actions 运行 **Deploy GitHub Pages**。工作流只发布 `site/`。
5. 打开公开 URL，再跑一次纯文字和图文生成，确认浏览器配额随调用减少。全站额度是调用次数上限，火山账单仍按网关实际用量结算。

# Collect 共享 NSH 客户端

采用 NSH 开发 Web、iPhone 和 Android 客户端。交付顺序是 Web、iPhone、Android。现有 [单 Worker 架构](0001-cloudflare-native-fullstack.md) 继续处理 API、订阅刷新、队列和定时任务。浏览器通过同源 `/api/*` 和会话 Cookie 访问服务，移动端沿用原生鉴权与同步契约。

## Web 优先

首批在真实本地 Worker 上验收登录、订阅筛选、提取全文、收藏和刷新后的读回。后续在切换 Web 入口前，对照当前阅读器验收宽窄布局、导航、键盘、阅读进度、划线批注、翻译、订阅及设置。生产入口随已验收的客户端单独切换。

在已安装工作区依赖的检出中，用 NSH 0.8.1 打包客户端，再启动同源预览。以下从仓库根目录执行：

```sh
output=$(mktemp -d)
scripts/package-nsh-web.sh "$output"
bash scripts/preview-nsh-web.sh "$output/Collect"
```

浏览器打开 `http://127.0.0.1:8437`，可用 `PORT` 改端口。脚本构建同一个 Worker，显式使用本地绑定；测试 D1 和本地认证配置保存在当前工作树的 `.wrangler/nsh-preview/`。用合成账号验收。NSH 打包输出包含 `index.html`、JS 和 Wasm，资源与 API 由同一个端口提供。

在另一个终端从仓库根目录运行 `node scripts/seed-nsh-preview.mjs`，使用与预览服务相同的 `PORT`。脚本通过本地注册入口创建唯一测试账号，在预览库填入两条订阅，各含一篇已有提取正文的文章。用它输出的邮箱和固定测试密码 `local-collect-preview` 登录，先确认「全部文章」包含「验收文章」和「对照文章」，再选择「验收订阅」，应仅列出「验收文章」。打开后应看到「这是提取后的全文。」。在正文页点「收藏」后刷新，按钮应显示「取消收藏」；取消后再刷新，按钮应恢复为「收藏」。这里验证的是已提取正文的展示，抓取外部网页属于服务端的另一条流程。

## 统一 Worker Web 发布

运行 `pnpm --filter frontend build`，再从 `frontend` 运行 `pnpm exec wrangler deploy --dry-run`。Workers Builds 使用相同的默认构建命令。`frontend/wrangler.jsonc` 指向 `dist/client` 中的完整 NSH Web 包，保留同源 API、队列、Cron 与公共资源响应头。构建使用 NSH 0.8.1，默认按平台下载并校验官方 CLI 和 Web 运行时，本地可用 `NSH_BIN` 显式选择同版本工具链。需要回滚时，按单 Worker 决策选择已发布的稳定 Worker 版本，同时恢复对应静态资源。

## 移动端

iPhone 接入共享阅读界面时，保留安全会话、离线写入及重放、图片缓存和 Widget 行为，见[原生设计](../ios-native-design.md)和[增量同步](../ios-incremental-sync.md)。项目尚未正式发布，迁移工作量以产品行为和现有测试数据为准。Android 使用同一套阅读与订阅规则，并按平台验证登录、离线、返回和重启恢复。

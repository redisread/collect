# Collect iPhone

原生 iPhone 阅读客户端，最低支持 iOS 26，采用 Swift 6.4、SwiftUI、SwiftData、WidgetKit 与系统 WebKit。

在 Apple Silicon Mac 的仓库根目录运行 `mobile/scripts/prepare-nsh.sh`，下载并校验 NSH 0.8.1 iOS SDK、编译共享阅读器。然后使用 Xcode 打开 `Collect.xcodeproj`，选择 iPhone 模拟器运行。

## 工程

- `Collect/Features` 按认证、订阅、列表、阅读、离线与设置组织界面。
- `Collect/Infrastructure` 管理 API、Keychain、SwiftData 与后台文件下载。
- `Shared` 保存主应用与 Widget 的共享快照契约。
- `CollectWidgets` 提供未读数量、最近文章与继续阅读。
- `CollectTests` 与 `CollectUITests` 分别使用 Swift Testing 和 XCTest。

`project.yml` 是工程配置源，修改后运行 `xcodegen generate --spec mobile/project.yml` 并提交生成的工程文件。主应用静态链接 NativeShell。Widget 继续使用系统框架。

## 构建配置

`COLLECT_API_URL` 配置 HTTPS API 地址，`COLLECT_APP_GROUP` 配置共享容器。现有 `com.example.collect` 标识沿用旧工程，真机安装和发布需要在 Xcode 配置开发团队、正式 Bundle ID 与对应 App Group。

正文与图片缓存默认启用。SwiftData 按账号保存文章目录、状态、正文与待同步操作，图片文件在账号隔离的缓存键下保存。后台下载由系统调度，实际文件齐备后才显示完整离线。

接口依赖 D1 迁移 `0006_native_article_versions.sql`。预下载使用 `/api/native/articles/:id`，状态写入使用带字段版本的条件 PATCH。冲突保留服务器状态并在应用内提示。

## 模拟器离线验收

先安装 `api` 和 `frontend` 的项目依赖并准备 NSH 包。在仓库根目录执行 `mobile/scripts/test-offline.sh <新建的 iPhone 模拟器 UDID>`。测试使用本机 18683–18686 端口、临时 D1 和随机生成的合成账号。脚本输出的目录包含 XCTest 结果和 Worker 日志。

脚本在指定的测试模拟器里信任一天有效的临时证书，用于从本机 HTTPS 服务预取 PNG。测试核对账号缓存中的图片字节与 Widget 快照，并通过 Widget 文章链接恢复阅读。

测试从登录开始，在阅读正文后关闭应用访问 Worker 的本地监听端口，收藏并滚动文章。终止并重开应用后检查本地状态，再恢复连接，通过原生 API 独立读回收藏和进度。调试模拟器可以使用本机 HTTP，发布构建要求 HTTPS。

iPhone 使用 NSH 显示登录页和个人设置。订阅与文件夹管理、来源筛选、标注和双语正文复用 Web 的 NSH 组件。更换头像时，系统照片选择器负责选图，回到 NSH 设置页后可预览、裁剪、保存或移除头像。文件选择和文章分享使用系统面板。[个人设置](../apps/iphone/Settings.tsx) · [头像编辑](../apps/iphone/PhotoAvatar.tsx) · [阅读器宿主](Collect/App/NshReaderScreen.swift)

会话令牌保存在 Keychain，Swift 按当前账号和文章校验操作、保存译文，并在退订前上传待同步的收藏和稍后读。

# Collect 测试指南

本文档说明如何为 Collect RSS 阅读器项目运行单元测试。

## 项目结构

Collect 采用 pnpm monorepo 架构，包含以下子包：

- `api/` - Hono + Cloudflare Workers 后端
- `frontend/` - 统一 Worker、PWA 与 NSH 共用的浏览器模块
- `mobile/` - 原生 SwiftUI iPhone 应用

## 快速开始

### 安装依赖

```bash
pnpm install
```

### 运行所有测试

```bash
pnpm test
```

## 各端测试

### 后端 API 测试

**框架**: Vitest + Miniflare (模拟 Cloudflare Workers 环境)

```bash
# 运行后端测试
pnpm test:api

# 或进入 api 目录
pnpm --filter api test

# 监视模式
pnpm --filter api test:watch

# 覆盖率报告
pnpm --filter api test:coverage
```

**测试文件位置**: `api/src/__tests__/*.test.ts`

**主要测试模块**:
- `parser.test.ts` - RSS 解析器测试
- `folders.test.ts` - 文件夹 API 测试

### 前端测试

```bash
pnpm --filter frontend test
pnpm --filter frontend type-check
pnpm --filter frontend build
```

`frontend/src/__tests__/` 覆盖 PWA 离线行为、打包结果、浏览器翻译及 OPML 文件读取。CI 还会启动本地 Worker，核对线上构建使用的静态包、旧书签和同源 API。

### 移动端测试

单元与集成测试采用 Swift Testing，界面测试采用 XCTest。

```bash
xcodebuild -project mobile/Collect.xcodeproj -scheme Collect -destination 'platform=iOS Simulator,id=<ID>' CODE_SIGN_IDENTITY=- test
```

测试位于 `mobile/CollectTests/` 和 `mobile/CollectUITests/`。

## 添加新测试

### 后端测试示例

```typescript
import { describe, it, expect, vi } from "vitest";
import { Hono } from "hono";

describe("My Feature", () => {
  it("should work correctly", async () => {
    // Arrange
    const app = new Hono();

    // Act
    const res = await app.request("/test");

    // Assert
    expect(res.status).toBe(200);
  });
});
```

### 移动端测试示例

```swift
import Testing
@testable import Collect

struct ReaderTests {
    @Test func titleEscaping() {
        #expect(ReaderDocument.escape("<title>") == "&lt;title&gt;")
    }
}
```

## 持续集成

建议在 CI/CD 流程中添加：

```yaml
- name: Run Tests
  run: |
    pnpm install
    pnpm test
```

## 覆盖率目标

建议各模块达到以下覆盖率：

- **后端 API**: 70%+
- **前端工具**: 80%+
- **移动端模型**: 90%+

## 常见问题

### 后端测试失败：找不到 D1 绑定

确保使用 Miniflare 环境，它会自动模拟 Cloudflare Workers 环境。

### 移动端测试：找不到测试文件

确保测试文件以 `_test.dart` 结尾，并位于 `mobile/test/` 目录下。

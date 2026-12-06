# Collect 的 NSH 组件迁移指南

Collect 的 Web、iPhone 和 Android 构建均使用 NSH 0.8.1 运行时。常用控件可以直接使用 `nsh/base`：按钮、选择器和工具栏负责按键、焦点与辅助功能，Collect 的包装组件负责中文标签、字号、颜色和点击区域。迁移中最容易改变产品行为的是文件夹、文章列表和返回导航。三处都需要区分“移动焦点”“改变筛选”“打开文章”。[官方组件分层](https://nsh.dev/modules) · [官方设计指南](https://nsh.dev/docs/design-guides) · [资料库交互回归用例](../frontend/scripts/library.browser.mjs)

视觉与交互参考采用 [Reeder 官网](https://reederapp.com/)。对照时关注订阅、文章摘要和正文的阅读顺序，滑动操作是否容易发现，以及打开或返回文章后能否继续原来的阅读位置。这些是设计评审维度。文末记录了 Collect 在浏览器里的实测；未实测 Reeder 或 Collect 的帧率、延迟及真机表现。[Collect 原生设计记录](ios-native-design.md) · [阅读体验](reader-experience.md)

## SDK 版本、包和导入

| 范围 | 核对结果 | 依据 |
|---|---|---|
| 官方版本 | 0.8.1 发布于 2026-12-04。官方列出相对 0.8.0 的 108 项性能改进与修复，公共 API 沿用 0.8.0。需要固定引用时可使用 `v0.8.1` 标签。 | [发布说明](https://nsh.dev/releases/#v0.8.1) · [该版本的文档源文件](https://github.com/longbridge/nsh/blob/v0.8.1/website/docs/index.md) |
| Web | 构建脚本下载并校验 CLI 与 Web 运行时。传入 `NSH_BIN` 时也会检查 CLI 是否为 0.8.1。 | [Web 构建脚本](../scripts/build-nsh-worker-assets.sh) |
| iPhone | 准备脚本校验 0.8.1 CLI 和嵌入式 SDK，用同一发行版编译 TSX 并装入 `NativeShell.xcframework`。 | [iPhone 准备脚本](../mobile/scripts/prepare-nsh.sh) |
| Android | AAR 固定到 0.8.1 并核对摘要。编译 TSX 使用 `${NSH_BIN:-nsh}`，脚本没有同样的 CLI 版本检查。排查仅在 Android 出现的差异时，分别核对编译器和 AAR。 | [Android 准备脚本](../android/prepare-reader.sh) |
| TSX 内建模块 | `nsh` 提供 `View`、`Text`、`Scroll`、`List`、`Overlay`、`Picker`、`signal` 等。`Button`、`Input`、`Select`、`TextView`、`Dialog`、`NavStack` 等从 `nsh/base` 导入。绘图组件另从 `nsh/base/plot` 导入。内建模块随运行时提供，可直接在现有应用中使用。 | [模块索引](https://nsh.dev/modules) · [基础组件](https://nsh.dev/modules/nsh-base) · [Plot 示例](https://nsh.dev/elements/plot) |
| 平台模块与扩展包 | `nsh/mobile` 提供系统 `TabBar`、Android `BackHandler` 和 iOS `InputAccessoryView`。`nsh/desktop` 提供桌面窗口、应用菜单、托盘等。另行分发的 NSH 扩展用 `nsh add` 安装，依赖进入 `nsh.json`，解析出的版本进入 `nsh.lock`。 | [移动模块](https://nsh.dev/modules/nsh-mobile) · [桌面模块](https://nsh.dev/modules/nsh-desktop) · [扩展包管理](https://nsh.dev/docs/nshm) |

## 按 Collect 界面选择组件

迁移前，`Action` 是可点击的 `View`，`Choice` 手动展开滚动选项，Web 索引用 `Scroll` 加 `Each`。下表将 Collect 的界面与对应的 SDK 组件、官方用法和仓库实现放在一起，便于按界面查找。

| 界面 | NSH 提供的行为 | Collect 的接入点与取舍 |
|---|---|---|
| 通用操作、收藏、阅读工具栏 | `Button` 管理激活、禁用和展开语义。`Toggle` 公布按下状态。`Toolbar` 把内部按钮、切换按钮和链接组成一个 Tab 停靠点，方向键在项目间移动。[Button](https://nsh.dev/elements/button) · [Toggle](https://nsh.dev/elements/toggle) · [Toolbar](https://nsh.dev/elements/toolbar) | `Action` 已包装 `Button`，保留焦点引用、焦点环及至少 44 点的高度。阅读器已用 `Toggle` 表示收藏，用 `Toolbar` 组织操作；紧凑宽度和大字号仍由阅读器负责排版。[通用操作](../apps/client/Action.tsx) · [阅读器](../apps/client/Reader.tsx) |
| 搜索范围、文章状态、设置 | `Select` 从固定条目选一个值，可启用搜索。`Combobox` 有可输入的触发器并支持多选。`Tabs` / `Tab` 表示同一位置中的不同内容区。[Select](https://nsh.dev/elements/select) · [Combobox](https://nsh.dev/elements/combobox) · [Tabs](https://nsh.dev/elements/tabs) | `Choice` 已使用 `Select`，复用 `{ value, title }`，将平台返回的可空值适配为调用方需要的字符串。同文件的 `SectionTabs` 负责切换可见分区。[选择器与分页标签](../apps/client/Choice.tsx) · [搜索表单](../apps/client/SearchForm.tsx) |
| 账号、订阅和偏好表单 | `Input` 提供系统编辑、选区与输入法。即时生效的二元设置适合 `Switch`，一组选一适合 `RadioGroup`，逐项勾选适合 `Checkbox`。框架还提供 `Slider`、`NumberInput`、`OtpInput`、`Calendar`、`DatePicker`、`TimeField`。[表单和键盘](https://nsh.dev/docs/forms-and-keyboard) · [组件目录](https://nsh.dev/elements) | 订阅页已使用 `Checkbox`、`RadioGroup` 和 `Switch`。字段名称、错误提示、提交状态和取消行为由表单负责。[订阅表单](../apps/client/Subscriptions.tsx) · [账号表单](../apps/client/AccountForm.tsx) |
| 资料库目录、文件夹 | `Collapsible` 接受受控 `open`，触发器由应用提供。`Accordion` 管理成组展开项。`Tree` 另有虚拟化、选中项、方向键与按首字母定位。[Collapsible](https://nsh.dev/elements/collapsible) · [Tree 键盘规则](https://nsh.dev/elements/tree#keyboard) · [Accordion](https://nsh.dev/elements/accordion) | 当前文件夹用 `Collapsible`，展开订阅源和“查看文件夹”筛选各有独立按钮。保留这个区分，用户就能浏览目录而不切换范围。[资料库](../apps/client/Library.tsx) · [目录控件](../apps/client/LibraryControl.tsx) |
| 文章索引与行 | `List` 从 `nsh` 导入，按视口创建和回收单元格，支持稳定键、可见项通知和按索引滚动。行内容与手势由应用定义。[列表与回收](https://nsh.dev/docs/lists) | 当前 Web 索引以文章 ID 为键并可调用 `scrollToIndex`。`ArticleRow` 保留行焦点、当前文章语义，以及左滑已读、右滑收藏。加载更多作为列表尾部操作。[索引](../apps/client/Library.tsx) · [文章行](../apps/client/ArticleRow.tsx) |
| 正文、标注、外链、头像 | `TextView` 解析 Markdown、受支持的 HTML 或文档块，并提供选区和 `plainText`。`Link` 支持系统打开，也可用 `openWith="app"` 和 `onOpen` 交给应用路由。`Avatar` 管理图片加载和回退。[TextView](https://nsh.dev/elements/text-view) · [Link](https://nsh.dev/elements/link) · [Avatar](https://nsh.dev/elements/avatar) | 保留现有选区解析和标注定位。当前共享头像裁剪使用 `Picker`、`Image`、`Slider` 和 `OffscreenCanvas` 生成 PNG；交互式网页才需要评估 `WebView`。[正文](../apps/client/ArticleDocument.tsx) · [标注偏移](../apps/client/marks.ts) · [头像裁剪](../apps/client/AvatarCrop.tsx) |
| 次要命令、弹层与反馈 | `Menu` / `Submenu` 适合命令，`Popover` 适合锚定的小表单，`Sheet` 适合边缘面板，`Dialog` 承载流程。`AlertDialog.show()` 返回操作 ID。`ToastManager`、`ToastStack` 和 `Toast` 管理短时反馈。[Menu](https://nsh.dev/elements/menu) · [Popover](https://nsh.dev/elements/popover) · [Sheet](https://nsh.dev/elements/sheet) · [Dialog](https://nsh.dev/elements/dialog) · [AlertDialog](https://nsh.dev/elements/alert-dialog) · [Toast](https://nsh.dev/elements/toast) | 订阅删除使用确认框。Web 文章行使用 `ContextMenu` 和 `MenuItem`。右键、Shift+F10 或触屏上的「⋯」均可调出已读、收藏、稍后读及打开原文。关闭菜单后焦点回到原文章行。「打开原文」在用户选中时才查询地址，浏览列表时不会批量读取正文。[文章行菜单](../apps/client/ArticleRow.tsx) · [订阅确认](../apps/client/Subscriptions.tsx) · [资料库工具栏](../apps/client/Library.tsx) · [无障碍指南](https://nsh.dev/docs/accessibility) |
| 双栏、三栏和详情导航 | `ResizablePanelGroup` / `ResizablePanel` 提供可拖动的布局边界。`SplitView` 的每一栏拥有自己的 `NavStack`，窄屏还会改变返回行为。[可调节面板](https://nsh.dev/elements/resizable) · [SplitView](https://nsh.dev/elements/split-view) · [导航](https://nsh.dev/docs/navigation) | 当前 Web 资料库已使用可调节面板，并以 900 点切换布局。若只需调整列表或正文宽度，可以继续使用现有路由。需要每栏独立推入页面时，再引入分栏导航栈。[资料库布局](../apps/client/Library.tsx) · [现有路由逻辑](../apps/client/navigation.ts) |

`Command`、`Table` / `DataTable`、`Progress`、`Pagination`、`Scrollbar`、`Carousel`、`ColorPicker`、`EmojiPicker`、`DockArea`、`Editor`、`RichEditor`、`DiffView` 和 `Terminal` 也在官方目录中。做命令搜索可从 `Command` 开始；阅读静态文章已有 `TextView`。`Field`、`Badge`、`Surface`、空状态等属于应用设计层。基础组件通常需要提供视觉样式，`TextView` 自带阅读排版，系统确认框则采用各平台的呈现方式。[完整目录](https://nsh.dev/elements) · [设计指南](https://nsh.dev/docs/design-guides) · [Command](https://nsh.dev/elements/command)

## 两个接入示例

**受控筛选器。** 触发器展示当前中文标题。`Select` 在该元素上处理按压、焦点和展开状态，桌面打开弹层，触屏打开底部面板。这里的业务字段必须有值，故沿用现有包装组件的约定，只向调用方传递字符串。样式简化为演示所需的部分。[官方用法](https://nsh.dev/elements/select) · [完整的 Collect 实现](../apps/client/Choice.tsx)

```tsx
import { Text, View } from "nsh";
import { Select } from "nsh/base";

const filters = [
  { value: "all", title: "不限状态" },
  { value: "unread", title: "未读" },
];

function StatusFilter(props: { value: string; onChange: (value: string) => void }) {
  return <Select
    accessibilityLabel="文章状态"
    items={filters}
    value={props.value}
    onChange={({ value }) => { if (value !== null) props.onChange(value); }}
    trigger={<View class="min-h-11 justify-center px-3 focus-visible:ring-2">
      <Text>{filters.find(item => item.value === props.value)?.title ?? "请选择"}</Text>
    </View>}
    popupClass="rounded-md bg-white dark:bg-zinc-900"
    backdropClass="bg-black/40"
    itemClass="min-h-11 justify-center px-3 focus:bg-zinc-200 dark:focus:bg-zinc-700"
  />;
}
```

**删除确认。** 回调只在用户选中明确的删除 ID 时执行。关闭弹层和取消按钮都可安全退出，按钮的位置、颜色和显示文字不会决定执行结果。[官方返回契约](https://nsh.dev/elements/alert-dialog) · [订阅页调用](../apps/client/Subscriptions.tsx)

```tsx
import { AlertDialog } from "nsh/base";

async function confirmRemoval(remove: () => Promise<void>) {
  const { action } = await AlertDialog.show({
    title: "删除订阅？",
    actions: [
      { id: "cancel", label: "取消", role: "cancel" },
      { id: "remove", label: "删除", role: "destructive" },
    ],
  });
  if (action === "remove") await remove();
}
```

## 哪些操作交给系统宿主

| 场景 | 具体边界 |
|---|---|
| 跨平台的系统控件 | 普通文字输入、选择文件、标准确认优先走 `Input`、`Picker.pickFiles` 和 `AlertDialog`。已有能力即可让运行时选择系统呈现，无须为每个表单添加桥接方法。文件选择取消返回 `[]`；启用能力限制时缺少 `picker` 会拒绝调用；超出 `maxSize` 的结果可能没有 `file`。Collect 的 OPML 流程分别处理这些结果中的取消与超限。[文件选择器](https://nsh.dev/modules/nsh#pickerpickfiles) · [能力声明](https://nsh.dev/docs/sandbox-and-capabilities) · [OPML 实现](../apps/client/Opml.tsx) |
| iPhone 系统分享、外链和系统面板 | 分享文章时，TSX 传文章 ID，宿主检查所属账号与 URL 后呈现 `UIActivityViewController`。打开原文交给 `UIApplication`。OPML 的导入和导出使用系统文件面板。更换头像时，`Picker.pickImages` 打开系统照片选择器，返回后由 NSH 显示预览、裁剪滑块、保存及取消按钮。头像读写由宿主按当前账号处理。[iPhone 头像编辑](../apps/iphone/PhotoAvatar.tsx) · [iPhone 宿主实现](../mobile/Collect/App/NshReaderScreen.swift) · [桥接能力声明](../apps/iphone/nsh.json) · [NSH 嵌入指南](https://nsh.dev/docs/embedding) |
| Android 外部浏览器与系统返回 | TSX 通过 `openLink` 请求打开网页；Activity 校验协议和主机后发出 `ACTION_VIEW`。系统返回先交给 `NshView.handleBack()`，运行时未消费才退出宿主。共享控件关闭弹层时，应避免同一次返回又退出阅读器。[Android 宿主](../android/app/src/main/java/com/jiahongw/collect/MainActivity.java) · [Android 入口](../apps/android/App.tsx) · [移动模块](https://nsh.dev/modules/nsh-mobile) |
| PWA 安装、更新与离线 | 浏览器入口在 NSH 启动前捕获可安装事件，NSH `Button` 接受用户操作，宿主在该次点击内调用安装提示。新版服务工作线程就绪时，用户可以刷新或延后。iOS 浏览器以可被读屏播报的文字提示如何添加到主屏幕。应用无法启动时，由服务工作线程返回独立的离线页。[NSH 控件](../apps/client/PwaControls.tsx) · [浏览器宿主](../apps/client/web/pwa.js) · [离线页](../frontend/public/offline.html) |
| 浏览器、桌面与嵌入网页 | Web 端的系统式确认框在页面里绘制。Web、Windows 和 Linux 均不支持 `WebView.evaluate`；分享面板也有平台差异。需要与嵌入页交换数据时，按具体后端核对消息接口与来源授权。桌面系统菜单和移动系统 `TabBar` 应只出现在可提供它们的宿主，网页内分区可用 `Tabs`。[平台能力矩阵](https://nsh.dev/docs/platforms#calls-a-platform-does-not-support) · [Web 后端](https://nsh.dev/docs/web) · [WebView 通信](https://nsh.dev/elements/web-view) |

## 最容易破坏的交互与验收方法

1. **目录焦点与筛选。** `Tree` 的上下键会改变所选项，点击文件夹可同时选中并展开。Collect 的现有约定是方向键只移焦，展开不改 URL、不发请求，选择“查看文件夹”才筛选。验收时分别走键盘和点击路径，检查 `aria-expanded`、当前范围、请求数及浏览器地址。[Tree 键盘行为](https://nsh.dev/elements/tree#keyboard) · [目录回归用例](../frontend/scripts/library.browser.mjs)
2. **回收行与文章身份。** `List` 的单元格创建一次，随后 `row()` 可代表另一篇文章。事件处理器和绑定应在使用时读取当前项，引用映射按文章 ID 更新。向下滚过初始视口，再用 J、下一篇、滑动和点击操作；核对实际变化的是屏幕上的文章，并确认 60 点滑动不会顺带打开正文。[回收与键](https://nsh.dev/docs/lists) · [文章行](../apps/client/ArticleRow.tsx) · [长列表用例](../frontend/scripts/library.browser.mjs)
3. **窗口宽度、设备类别与历史。** Web 的 `platform.idiom` 在启动时由指针能力和容器尺寸决定；窗口尺寸仍会变化。Android、桌面及 Web 的 `SplitView` 在宽度低于 600 点时切换紧凑行为，Collect 的布局阈值是 900 点。整页 Web 应用中的导航栈和对话框还可能添加历史记录。跨两个阈值检查深链接、浏览器返回、列表位置与正文进度。从手机正文进入设置，再分别用浏览器返回和「返回阅读器」退出，检查焦点是否回到原按钮，以及「只看译文」和已读进度是否保留。切换目标语言后再切回来，应能复用同一账号、同一篇文章已完成的译文。[Web 平台](https://nsh.dev/docs/web) · [SplitView](https://nsh.dev/elements/split-view) · [资料库](../apps/client/Library.tsx) · [阅读进度](../apps/client/Reader.tsx)
4. **菜单、表单弹层与取消。** 常规宽度的原生 iPad 上，`Menu` 可在触发器旁展开级联子菜单；紧凑宽度则使用底部面板。`Dialog` 的停靠高度和抓手属于 iOS。Android 标准警告框最多三个操作，点外部或系统返回可能使结果为 `null`。检查每一种关闭方式是否只关闭最上层，并确认删除只发生一次。[Menu](https://nsh.dev/elements/menu) · [Dialog 平台说明](https://nsh.dev/elements/dialog#platform-notes) · [AlertDialog 平台说明](https://nsh.dev/elements/alert-dialog#platform-notes)
5. **工具栏、中文标签与字号。** 工具栏识别后代 `Button`、`Toggle` 和 `Link`；普通可点击 `View` 会成为独立焦点。`Button.busy` 会报告忙碌，阻止重复提交还须设置 `disabled`。用 Tab 进入一次、用方向键移动，检查按下／展开状态和图标名称，再调大字号检查换行、滚动和点击区域。[Toolbar](https://nsh.dev/elements/toolbar) · [Button](https://nsh.dev/elements/button) · [无障碍](https://nsh.dev/docs/accessibility) · [阅读器控件](../apps/client/Reader.tsx)
6. **标注偏移与选区所有权。** `TextView` 的选区文本遵循复制规则，`TextView.plainText` 在文档块间插入空行。Collect 的标注解析器已处理这一区别。外层再加可选择容器时，选区事件会改由外层报告。用包含重复引文、跨段文字和 emoji 的文章验证保存、重开与高亮位置。[TextView 事件与方法](https://nsh.dev/elements/text-view) · [跨元素选区](https://nsh.dev/elements/text-selection) · [标注定位](../apps/client/marks.ts)

## Web 实测：长列表值不值得换

在同一台机器的 Chrome 中，以 390 × 844 的触屏视口打开打包后的阅读库。两个版本都从同一份合成数据每页取 30 篇，经阅读器的「加载更多」读完 300 篇。下表计数的是浏览器实际创建的节点，**不是耗时**。文章按钮数会随当前视口和虚拟列表回收时机小幅变化。

| 手机文章列表 | 迁移前 | 迁移后 |
|---|---:|---:|
| 首批 30 篇：已挂载的文章按钮 | 30 | 30 |
| 首批 30 篇：整个应用的 DOM 元素 | 216 | 442 |
| 共 300 篇：已挂载的文章按钮 | 300 | 31 |
| 共 300 篇：整个应用的 DOM 元素 | 1,833 | 452 |

首屏只有一页时，新控件没有减少节点；加载十页后，不必为每篇离屏文章保留按钮。手机上未打开的订阅目录也不再创建整棵控件树。回归用例验证了十页的请求顺序及挂载上限，不锁死某个浏览器版本的精确节点数。另以 320、390、1440px 在浅色和深色中打开正文再返回，检查水平溢出、范围和控制台错误。在 1280px 的 Chrome 窗口将浏览器缩放从 100% 调到 200%，布局视口由 1280 变为 640 CSS 像素。两种主题下均可展开和收起文件夹、用 Escape 关闭文章菜单、读正文并返回，正文和菜单均在视口内。命令与 fixture 见 [浏览器回归用例](../frontend/scripts/library.browser.mjs)；PWA 安装、延后更新、重载和离线页另见 [PWA 用例](../frontend/scripts/pwa.browser.mjs)。

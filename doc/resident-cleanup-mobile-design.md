# OMP Studio 后台进程管理｜Web 移动适配页面设计

状态：设计方案，未实施代码。

## 0. 范围澄清

这里的「移动端」指 **Web 工作台的手机 / 平板适配**：

- 入口：`/m` 页面，由 `apps/renderer/src/web-mobile/entry.tsx` 启动。
- 壳：`AppShell` 的 `mobileShell` 模式 + `MobileWebChrome`。
- 连接：`packages/transport-web` → Desktop Web Host（`apps/desktop/src/web/*`）→ 与普通桌面相同的 Host facade。
- 能力：与桌面 Web 工作台一致，共享项目、会话、模型配置、终端和控制权。

**不是**独立的「手机访问」单项目、8 小时授权页面。那条链路由 `apps/desktop/src/mobile-scope.ts` 收窄，不在本次设计范围内，也不应因为本功能放宽。

## 1. 与桌面端的关系

Web 移动适配复用桌面端已有的 typed operations：

| 操作 | 复用情况 |
|---|---|
| `residents.inspect` | 直接复用，返回全部本机常驻实例 |
| `residents.release` | 直接复用，逐实例身份与活动版本校验 |
| `residents.cleanup.get` / `set` | 直接复用设置页，不在移动 Sheet 内编辑 |
| 安全保护规则 | 复用 Host 侧同一套判断 |
| 中英文字典 | 复用 `residents.*`，新增 `residents.mobile.*` |
| 演示数据 | 复用 `preview/residentCleanupPreview.ts` |

不需要改 `mobile-scope.ts`。远端 / SSH / WSL 连接继续由 `remote/server.ts`、`remote/service.ts` 拒绝本机进程管理。

### 额外的 Web 约束

Web 工作台有设备接管机制。批量停止属于写操作：

- 当前设备没有控制权时，入口可见但按钮禁用，提示「接管后可管理」。
- 设备被其他设备接管时，正在打开的 Sheet 转为只读，已勾选状态清空。
- 授权失效或 Host 断连时，写操作直接失败，不做重试。

本机 Host 判定必须来自 Host / execution target 的显式信息，不能根据 URL 或 `/m` 猜测。

## 2. 入口

放在 `MobileWebChrome` 的「更多」抽屉，紧跟「模型配置」之后：

```text
更多
├─ 命令面板
├─ 对话历史
├─ Agent Hub
├─ 模型配置
├─ 后台进程        ← 新增
├─ 设置
├─ 首页
└─ 展开底栏
```

显示条件：

| 条件 | 入口 |
|---|---|
| 本机 Host，能力可用 | 显示，可操作 |
| 本机 Host，当前设备未接管 | 显示，进入只读态 |
| SSH / WSL / 远端工作位置 | 不显示 |
| 极简聊天 `pureChat` | 不显示 |
| 能力不可用 | 不显示 |

不放入底部主导航；这是低频维护入口。

桌面端对应修正：入口应从项目区上移到**用户头像上方**：

- 导航 rail 展开时：`.app-rail-bottom` 内，位于更新按钮与头像之间。
- 导航 rail 收起时：`SidebarFooter` 内，位于 `sb-user` 头像按钮上方。

两处都是同一个回调：`setDiagnosticsIntent("resident-processes")` + 路由到诊断页。

## 3. 页面形态

复用现有 `MobileUsageSheet` 的全高底部 Sheet 形态。

```text
┌──────────────────────────────┐
│ ▁▁▁                          │  grip
│ 后台进程             [关闭]  │
│ 本机 · 全部项目   [演示]     │
├──────────────────────────────┤
│ ┌────────┬────────┬────────┐ │
│ │ 常驻 7 │ 可释放4│ 约1.8GB│ │
│ └────────┴────────┴────────┘ │
│ 自动清理已开启 · 前往设置 →  │
├──────────────────────────────┤
│ [搜索会话或项目        ]      │
│ [可释放4][全部7][受保护3]    │
│ 排序：[空闲最久 ▾]            │
│ 快选：30分 1时 3时 6时 1天   │
│       3天 自定义              │
├──────────────────────────────┤
│ ☑ 优化会话列表               │
│   OMP Studio · 空闲 5小时    │
│   约 412 MB                  │
│                              │
│ ☑ 数据库迁移                 │
│   Backend API · 空闲 1天     │
│   约 389 MB                  │
│                              │
│ ☐ 当前会话      [当前会话]   │
│   （不可选）                  │
├──────────────────────────────┤
│ 已选 2 · 约 801 MB            │
│ [取消]        [停止选中 (2)] │
└──────────────────────────────┘
```

### 布局规则

- Sheet 高度 `calc(100dvh - 12px)`，顶部 grip，底部使用 `env(safe-area-inset-bottom)`。
- 单列卡片，不横向滚动；项目名作为副标题显示。
- 统计三列等宽；≤360px 时第三项换行占满。
- 快选 chips 横向滚动。
- 底部操作栏固定在 Sheet 内，列表独立滚动。
- 复选框 / 行的触控区不小于 44×44px。
- 不做左滑删除，避免误触。

## 4. 交互

### 筛选与排序

| 控件 | 行为 |
|---|---|
| 搜索 | 会话标题、项目名模糊匹配 |
| 可释放 | 默认筛选，只显示 `releaseable === true` |
| 全部 | 显示本机全部常驻实例 |
| 受保护 | 显示不可释放项和原因 |
| 排序 | 空闲最久、内存最大、最近使用 |

Web 移动适配拥有全部项目访问权，因此不做单项目裁剪；项目只是筛选维度。

### 选择

- 时间快选预设：30 分钟、1 小时、3 小时、6 小时、12 小时、1 天、3 天、自定义。
- 快选只改勾选，不执行停止。
- 全选只作用于当前筛选结果中的可释放项。
- 自定义时长用原生 select / 步进器，不弹键盘。
- 底部实时显示「已选 N · 约 X MB」。

### 保护状态

显示但不可选：

- 当前会话（Web 当前查看的会话）
- 运行中 / 压缩中 / 等待交互
- 有排队消息 / 有后台任务
- 状态未知

不提供强制停止。

### 停止确认

点击「停止选中」弹出二次确认 Sheet：

```text
停止 2 个后台进程？

预计释放约 801 MB。
对话记录和文件不会删除，下次打开会重新启动。

· 优化会话列表
· 数据库迁移

        [取消]  [确认停止 2 个]
```

最多列 5 个会话名，超出显示「还有 N 个」并可展开。

### 执行与结果

确认后 Sheet 不关闭：

```text
正在停止后台进程          1 / 2
优化会话列表 · 已完成
数据库迁移 · 停止中
```

结果卡：

```text
已停止 1 个，跳过 1 个，失败 0 个
实际释放约 412 MB

[重试失败项]  [完成]
```

「跳过」表示目标在确认后又开始工作或实例版本已变化。

### 自动清理设置

移动 Sheet 顶部只读摘要，不内联编辑：

```text
自动清理已开启
空闲超过 1 小时后释放 · 最多常驻 8 个
前往设置 →
```

点击跳到 `settings` →「性能与资源」。是否可编辑由设置页现有控制权规则决定。

## 5. 状态

| 状态 | 表现 |
|---|---|
| 加载 | 3 个骨架统计块 + 4 张骨架卡片 |
| 空 | 「当前没有常驻对话」 |
| 无可释放项 | 「当前没有可安全释放的进程」 |
| Host 断连 | 「电脑未连接」+ 重试 |
| 未接管 | 入口可见，按钮禁用并说明原因 |
| 被其他设备接管 | Sheet 转只读，清空勾选 |
| 远端 / SSH | 入口不显示；直接调用被拒绝 |
| 请求失败 | 行内错误 + 重试，不清空已选 |
| 预览 | fixture + 「演示」标记；`marks=off` 隐藏标记 |
| 语言切换 | zh → en → zh 文案即时变化，勾选保留 |

## 6. 安全

- 不改 `mobile-scope.ts`，不影响独立「手机访问」链路。
- 本机 Host 写操作受 Web 设备控制权约束。
- 远端 / SSH / WSL 继续拒绝本机进程管理。
- 执行前由 Host 二次校验实例身份、活动版本、空闲时长和保护状态。
- 手动和自动清理单批最多 3 个，顺序执行。
- 不向 Renderer 暴露 PID、绝对路径、命令行。
- 打开页面不唤醒休眠会话。
- 授权失效后不重试写操作。

## 7. 实施落点

| 层 | 文件 | 改动 |
|---|---|---|
| Web 移动导航 | `apps/renderer/src/mobileWeb/MobileWebChrome.tsx` | 「更多」增加入口与回调 |
| 页面 | `apps/renderer/src/mobileWeb/MobileResidentCleanupSheet.tsx` | Sheet、卡片、快选、确认、进度、结果 |
| 样式 | `apps/renderer/src/mobileWeb/mobileWeb.css` | `.mobile-web-sheet.is-residents-*` |
| 状态 | `apps/renderer/src/workbench/AppShell.tsx` | 新增 `mobileResidentSheet` owner state；与桌面弹窗状态分离 |
| 演示数据 | `apps/renderer/src/preview/residentCleanupPreview.ts` | 复用现有 fixture，补移动场景 |
| 文案 | `apps/renderer/src/i18n/locales/{zh,en}.ts` | 新增 `residents.mobile.*` |
| 测试 | `apps/renderer/src/mobileWeb/MobileWebChrome.test.tsx` | 入口显示条件 |
| 测试 | `apps/renderer/src/mobileWeb/MobileResidentCleanupSheet.test.tsx` | 快选、保护、确认、结果、控制权、语言切换 |
| 测试 | `apps/renderer/src/workbench/AppShell.test.tsx` | 移动状态与桌面状态互不污染 |

不改动 `apps/desktop/src/mobile-scope.ts`、不改动 `docs/mobile-access.md`。

## 8. 验收

| 场景 | 期望 |
|---|---|
| `/m` → 更多 | 本机 Host 显示「后台进程」；远端不显示 |
| 打开 Sheet | 显示全部本机常驻会话，含项目名 |
| 未接管设备 | 按钮禁用，提示接管 |
| 被其他设备接管 | Sheet 只读，勾选清空 |
| 当前会话 | 显示但不可选 |
| 1 小时快选 | 只勾选空闲 ≥ 1 小时且可释放项 |
| 全选 | 不勾选受保护项 |
| 停止确认 | 数量与释放量准确 |
| 执行中目标重新工作 | 跳过该项，其余继续 |
| zh → en → zh | 文案即时变化，勾选保留 |
| `?marks=off` | 演示标记消失 |
| 自动清理设置 | 只读摘要 + 跳转设置 |
| 远端 / SSH | 入口不存在，直接调用被拒 |
| 390×844 视口 | 无横向溢出，底部不被安全区遮挡 |
| 触控 | 主操作 ≥ 44px |

## 9. 实施顺序

1. 先修桌面入口位置：rail 与收起态底栏都移到头像上方。
2. 再做 Web 移动 Sheet 静态结构、fixture 与样式。
3. 接 `residents.inspect` / `residents.release` 和 Web 控制权判定。
4. 补中英文、预览标记、无障碍与测试。
5. 用 `/m` 在 390×844 视口做真机/浏览器验收。

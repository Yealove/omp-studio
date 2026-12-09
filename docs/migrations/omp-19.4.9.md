# OMP 19.4.9 迁移报告

目标上游固定为正式标签 `v19.4.9`，提交 `67e3ac158b31c811b126d7e0e201ce62c60001b7`。Studio 侧 patchset 从 `19.2.1-studio.17` 切到新版本线 `19.4.9-studio.6`。本次只合并 Runtime 源码，不构建、不签名、不发布安装包。

## 上游跨度

从 `v19.2.1`（2026-11-25）到 `v19.4.9`（2026-12-08），中间经过 `19.3.0` 与 `19.4.0`–`19.4.8`。与 Studio 接缝直接相关的破坏性变化：

- Prompt 模板从 Handlebars 风格换成严格 Jinja2 子集；`prompt.registerHelper`、partials、`{{{ }}}` 移除。
- 同一条 assistant 消息内的工具调用并发执行；`AgentTool.concurrency`、`resolveToolConcurrency`、旧 speculative execution 接口移除。
- 会话队列改为 `QueueSnapshot` 分组模型，新增 `#preparingSteers`、重试/取消和暂停语义。
- `confineToWorkspace()`、`discoverRelayEndpoints()`、`loadImageInput` 相对路径等 helper 改为异步或重命名。
- `encourageEdits` 设置、`SkillDescriptionCatalog`/`readOnly` prompt 选项、`TtyWriter`、`TouchOwner` 旧协议等移除。
- Chrome Relay 安装改为 `installRelayInChrome(dir, { browser, profileDir })`；扩展版本改从 `RelayExtensionStamp` 读取。
- 原生 x64 addon 统一为 x86-64-v2；`chromiumDeviceId` 取代旧的 async `deviceId`。
- 新增 `tools/registry.ts`、`tools/computer/owner-state.ts`、`tools/browser/actions.ts`、`tools/browser/select-kind.ts` 等上游拆分文件。

## 接缝调整

- `0001`：`studio-host` 模式、bridge flags、Studio 默认设置与 Hindsight 凭据、auth-broker 重试、shutdown 竞态、`studioOrigin` 继续并入上游新的 settings/auth 初始化与 `Object.assign` options 流程。
- `0002`：保留 Studio 队列快照/草稿/steer/remove、turn settlement、pause、prewalk、模型控制和计算机生命周期钩子，并适配上游新的 `QueueSnapshot` 与 `PersistedSessionInit` 导出位置；新增 `session/model-compaction-threshold.ts` 的 Studio preview plan。
- `0003`：保留 Studio 模式控制、Pause screen、selective commit prepared-selection、auto-graph Studio 字段；移除上游已删除的 journal commit record 与旧 loop 分支。
- `0004`：适配模板引擎、扩展审批、STT 语言元数据、shell visualization、Chrome Relay 安装/发现、浏览器拆分文件、VCS desktop 钩子；`tools/html-form/model.ts` 不再需要，改为直接使用上游 `parse.ts`/`data.ts`。`data.ts` 不再从终端 sanitizer 取 `flattenLine`，改为文件内联实现，避免浏览器渲染层拉入 Bun/Node 专用模块；Renderer 通过 `src/vendor-types.d.ts` 只声明实际调用的 vendor 表面，`tsc` 不再进入整棵 vendor 源树。
- 新增接缝路径：`tools/registry.ts`、`tools/computer/owner-state.ts`、`tools/browser/actions.ts`、`tools/browser/select-kind.ts`、`tools/browser/relay/discovery.ts`、`tools/browser/relay/chrome/install.ts`、`session/model-compaction-threshold.ts`。
- Overlay 调整：移除 `encourageEdits` 和 `tools.speculativeExecution.enabled`；`compile` 路径改用新的异步 confine、shell visualization 和 `chromiumDeviceId`；恢复上游已删除的 `background-tan-dispatch.md` 作为 Studio overlay 文件。

## 验证记录

- `bun run check:ts`（vendor，已应用 overlay + 四组接缝）：全部 workspace 通过，无类型错误。
- 从干净 vendor 树执行 `npm run omp:overlay:apply`：327 个 overlay 文件与四个接缝补丁全部干净应用。
- 未运行 `npm run omp:verify:patches` 的测试段：当前 Linux 环境没有编译后的 `pi_natives` 原生 addon，测试在加载 addon 时失败；本机也没有 Rust 工具链，未执行 `cargo check`。
- 未构建 Runtime 二进制、未做 GUI 验收。
- `OMP_STUDIO_LOCALE=en NODE_OPTIONS=--no-experimental-webstorage npm run check -- --production` 通过（架构、全包类型、核心测试、Renderer / 远端 Host / Web / preload 生产包）；本地未重建 Windows / macOS / Linux 安装包。

## 发布前待办

- 在具备 Rust 与原生 addon 的环境执行 `npm run omp:verify:patches`。
- 更新内置模型目录并重新生成 Runtime 产物。
- 按发布流程执行 `npm run check -- --production`、签名与跨平台安装验证。

# 生成速度双口径与对话完成提醒 · 开发文档

状态：设计稿（未实现）  
日期：2026-12-09  
需求来源：Token 用量面板需要显示不含首 token 等待的生成速度；对话完成时除侧栏「本轮已结束」外，还需要系统通知与声音提醒。

## 1. 背景与已确认事实

当前 Token 用量面板的「生成速度」是**整请求口径**：

- `TokenUsagePanel.tsx` 取 `telemetry.generationTps ?? lastCompletedTurn.tps`。
- `omp-patch/overlay/.../studio/session-telemetry.ts` 用 `outputTokens / (assistant.duration / 1000)` 计算 `lastCompletedTurn.tps`。
- `assistant.duration` 由 `packages/ai/src/providers/assistant-stream.ts` 的 `stampStreamTiming` 从**发请求**开始计时，因此包含 TTFT（首 token 等待）。
- 流式实时值来自 `utils/token-rate.ts` 的 `TokenRateMeter`：`begin(message.timestamp)` 在 `message_start` 开窗，首 token 前的静默区间同样计入分母。

同一批请求按两种口径的实测差异（本机 `~/.omp/stats.db`，最近 300 条 `commandcode / deepseek-v4.1-flash`，2026-12-09）：

| 指标 | 中位数 |
|---|---:|
| 输出 tokens | 204 |
| TTFT | 4.18 s |
| 整请求墙钟 | 5.16 s |
| `output / duration` | **41.3 tok/s** |
| `output / (duration - ttft)` | **252.6 tok/s** |
| 上下文（含 cache read） | 260,635 tokens |

结论：用户看到的「40 多」与其它客户端显示的「200 多」是同一批请求的不同分母，不是 Studio 传输或渲染把模型拖慢了。需求一是把第二个口径显式展示出来。

通知侧现状：

- 偏好项已经存在：`notifyTaskDone` / `notifyErrors` / `notifyConfirmations` / `notifyLongTasks`，设置页已渲染（`LocalSettings.tsx`，`appSettings.ts`，`settings/catalog.ts`）。
- 系统通知通道已经存在：`ompStudioChrome.notify` → `apps/desktop/src/chrome-notify.ts` 的 Electron `Notification`；载荷在 `chrome-notify-shared.ts` 限制标题 120 字符、正文 400 字符。
- `settings/desktopNotice.ts` 已有分发与去重；任务完成和长任务在 `document.hasFocus()` 时被主动跳过。
- `AppShell.tsx` 已用 `residents` 的 `running/compacting → idle` 和 `snapshot.isStreaming` 触发「任务结束」通知；侧栏「本轮已结束」由 `useSidebarActivity.ts` 根据同一份 `residents` 相位转变生成。
- 没有任何声音实现；`document.hasFocus()` 的全局跳过也意味着：窗口有焦点但用户正在看另一个对话时，后台对话完成不会提醒。

## 2. 范围与非目标

### 需求一

- 在 Token 用量面板新增：
  - 首 token 等待 `ttftMs`
  - 纯生成速度 `decodeTps = output / (duration - ttft)`
- 保留现有整请求速度 `tps`，两者并列显示，避免改变已有口径。
- 数据只走现有 Runtime → Host → Renderer telemetry 链路，不新增 query / command，不新增 Host 服务。

### 需求二

- 对话完成时，默认**无论窗口是否失焦**都提示；可勾选「仅窗口失焦时通知」（`notifyOnlyWhenUnfocused`，默认关闭）。
- 提示 = 系统通知 + 可选提示音；同一会话同一轮只提示一次。
- 只对根会话（`residents` / 当前主会话）提示，不对子 Agent、标题生成、压缩等后台调用提示。
- 预览模式不发系统通知、不播放声音。

### 非目标

- 不改 `TokenRateMeter` 的算法，不改变现有「生成速度」读数。
- 不把 TTFT 从整请求速度里扣掉；两个口径都保留。
- 不做逐条消息的 Token 用量。
- 不新增 Host 侧声音能力；声音是 Renderer 本地行为。
- 不对错误、审批、长任务新增声音（它们已有通知，保持原样）。

## 3. 需求一：双口径生成速度

### 3.1 字段定义

在 `SessionTelemetrySnapshot.lastCompletedTurn` 增加两个可选字段：

```ts
readonly ttftMs?: number;
readonly decodeTps?: number;
```

计算规则（Runtime 侧完成，Renderer 只显示）：

```ts
const durationMs = assistant.duration >= 100 ? assistant.duration : undefined;
const ttftMs =
  typeof assistant.ttft === "number" && Number.isFinite(assistant.ttft) && assistant.ttft >= 0
    ? Math.round(assistant.ttft)
    : undefined;

const decodeDurationMs =
  durationMs !== undefined && ttftMs !== undefined ? durationMs - ttftMs : undefined;

const decodeTps =
  decodeDurationMs !== undefined && decodeDurationMs >= 100 && outputTokens > 0
    ? Number((outputTokens / (decodeDurationMs / 1000)).toFixed(1))
    : undefined;
```

要点：

- `assistant.ttft` 已由 provider 计时写入 `AssistantMessage`（`packages/ai/src/types.ts`），并随 transcript 持久化；`stats.db` 的 `messages.ttft` 列能取到值，说明离线重算与历史记录可用。
- 沿用 `TokenRateMeter` 的 `MIN_DURATION_MS = 100` 门槛，避免极短 decode 段把读数放大到无意义的四位数。
- `output` 包含 reasoning token，与 `tps`、dsh 等客户端常用的 decode 口径一致；不改成 `output - reasoning`。
- `ttft` 缺失、`ttft >= duration`、`duration < 100ms`、`output <= 0` 时只输出已有字段，新字段缺省，面板显示 `—`。

### 3.2 数据链路改动

| 层 | 文件 | 改动 |
|---|---|---|
| Runtime 协议 | `omp-patch/overlay/packages/coding-agent/src/studio/bridge-protocol.ts` | `StudioSessionTelemetry.lastCompletedTurn` 增加 `ttftMs?` / `decodeTps?` |
| Runtime 计算 | `omp-patch/overlay/packages/coding-agent/src/studio/session-telemetry.ts` | 读取 `assistant.ttft`，按上面的规则计算两个字段；现有 `tps` 不变 |
| 公共契约 | `packages/studio-protocol/src/contracts/telemetry.ts` | 同步增加两个可选字段和注释 |
| 边界校验 | `packages/studio-protocol/src/telemetry-validation.ts` | `parseTurn` 对可选字段做 `finiteNonNegative`；只校验类型，不做业务上限 |
| 持久化 | `packages/studio-host/src/session-telemetry-store.ts` | 无代码改动。`schemaVersion` 仍为 1，旧记录缺字段时按缺省处理 |
| 离线重算 | `session-telemetry.ts` 的 `--studio-session-telemetry-probe` | 与 live 共用同一个 builder，自动获得字段；不另写一套计算 |
| Renderer | `apps/renderer/src/usage/TokenUsagePanel.tsx` | 新增两行；格式化 `ttftMs` 为秒，`decodeTps` 为 `x.x tok/s` |
| 预览 | `apps/renderer/src/preview/fixtures.ts`、`preview/tokenUsagePreview.ts` | `PreviewTelemetry` 增加 `ttft` / `decodeTps` 示例值，保证预览与真实面板同构 |
| 测试 | `TokenUsagePanel.test.tsx`、`packages/studio-protocol/test/protocol.test.ts` | 覆盖两个口径、缺省值、`ttft >= duration` |

### 3.3 面板呈现

在「本轮耗时」之后插入两行，保持现有「生成速度」行不变：

| 行 | 中文 | English | 值 |
|---|---|---|---|
| 1 | 本轮耗时 | Turn duration | 现有 `durationMs` |
| 2 | 首 Token 等待 | Time to first token | `ttftMs` → `3.5 s`，缺省 `—` |
| 3 | 生成速度 | Generation speed | 现有 `tps`（整请求口径） |
| 4 | 纯生成速度 | Decode speed | `decodeTps`，缺省 `—` |

不建议把「生成速度」改名为「整请求速度」：设置页、截图和已有用户认知都以「生成速度」指现有值；新增一行足以消除歧义。必要时在行上增加 `title` / 说明文案：

- 中文：`生成速度含首 token 等待；纯生成速度只计算首个 token 之后的输出。`
- English: `Generation speed includes time to first token; decode speed measures output after the first token.`

面板当前使用 `zh ? ... : ...` 内联文案，不走字典键；新增文案仍须同时提供中英文，满足仓库的本地化规则。若后续把面板迁移到 `t()`，再统一补键。

### 3.4 边界与兼容

- 旧持久化记录没有 `ttftMs` / `decodeTps`：显示 `—`，不回填、不伪造。
- 旧 Host / 旧 Runtime 连接新 Renderer：字段缺省，行为同上；Renderer 不要求 Host 升级。
- 新 Host 连接旧 Renderer：额外字段被忽略，不破坏解析。
- `durationMs` 仍按 `Math.round` 输出；`ttftMs` 同样取整，避免浮点噪声。
- `decodeTps` 在 `duration - ttft < 100ms` 时缺省，不显示 `9999 tok/s` 这类失真的短窗口值。

### 3.5 验收

- 用 `~/.omp/stats.db` 中同一批 commandcode 记录对照：面板「生成速度」与 `output / duration` 一致，「纯生成速度」与 `output / (duration - ttft)` 一致。
- 构造 `lastCompletedTurn` 含 `ttftMs` / `decodeTps` 的 telemetry，面板同时渲染两行；删掉两个字段时两行显示 `—`，不抛错。
- 预览模式显示 fixture 的两个值；真实模式不显示演示数据。
- 协议测试覆盖：字段存在时通过；`ttftMs` 为负数或非有限数时拒绝该快照；`decodeTps` 同上。
- 归档重算来源（`archive-recomputed`）的同一会话也显示新字段；若 transcript 缺 `ttft`，显示 `—`。

## 4. 需求二：对话完成通知与声音

### 4.1 触发源选择

优先级从高到低：

1. **`residents` 相位转变**：`running/compacting → idle`。这是侧栏「本轮已结束」的同一信号，能保证列表、通知、声音同时发生；`ResidentSessionRow` 自带 `title`，可直接作为通知正文。
2. **`snapshot.isStreaming` 转变**：没有 `residents` 读模型时（旧 Host / 受限能力）的兜底，沿用现有逻辑。
3. `conversation.turn.completed` 事件：本轮不引入。它更精确（带 `turnId`），但需要额外过滤子 Agent、处理重放和去重；在侧栏仍以 residents 为准的前提下，会制造第二套完成信号。若后续侧栏改为逐轮状态，再统一迁移。

不要把两种触发同时启用，否则一次完成会弹两次。

### 4.2 何时提示

默认在窗口有焦点时也提示。焦点只作为可选项，由 `notifyOnlyWhenUnfocused` 控制：

| `notifyOnlyWhenUnfocused` | 窗口焦点 | 系统通知 | 声音 |
|---|---|---|---|
| 关闭（默认） | 任意 | 是 | 是（若 `notifyTaskSound` 开启） |
| 开启 | 失焦 / 最小化 | 是 | 是（若开启） |
| 开启 | 有焦点 | 否 | 否 |
| 预览模式 | 任意 | 否 | 否 |

不再按「完成的会话是否正在显示」二次拦截：用户明确要求没有窗口失焦也要有通知。当前正在看的对话完成时同样会提示；如果以后要减少这种提示，应另加独立设置，而不是复用焦点条件。

同一会话同一轮只提示一次：

- residents 路径按「相位边沿」天然只触发一次；再以 `sessionId + lastActivityAt` 或 `sessionId + phase transition timestamp` 做二次去重，防止快照重放。
- 若使用 `turn.completed`，去重键必须是 `sessionId:turnId`，并在 1–2 分钟后淘汰。
- 多会话同时完成：通知逐条显示；声音在 1000ms 窗口内合并为一次，避免连续蜂鸣。

### 4.3 通知文案

- 标题：`任务结束` / `Task finished`（沿用现有 `desktopNotice("task", ...)`）。
- 正文：优先 `resident.title`；缺失时回退到 workspace 名称；再缺失时回退到「会话任务已结束」/ `Session task finished`。
- 正文只放标题，不放 prompt、模型输出、路径或 ID；`chrome-notify-shared.ts` 的 400 字符上限继续生效，Renderer 侧再截到 200 字符。
- 保持 `desktopText` / `zhRef` 的现有语言来源，不在 Main 重新判断语言。

### 4.4 `desktopNotice` 与焦点门

`settings/desktopNotice.ts` 不再无条件按 `document.hasFocus()` 拦截任务完成通知；焦点判断上移到调用方，并通过 `notifyOnlyWhenUnfocused` 控制。

实际改动：

```ts
export interface DesktopNoticeOptions {
  /** `task` only: allow the notice while the window has focus. */
  readonly allowFocused?: boolean;
}

export function desktopNotice(
  kind: DesktopNoticeKind,
  title: string,
  body?: string,
  options?: DesktopNoticeOptions,
): boolean {
  if (!getAppSettings()[PREF_BY_KIND[kind]]) return false;
  const focusBlocked =
    (kind === "longTask" || (kind === "task" && options?.allowFocused !== true)) &&
    typeof document !== "undefined" &&
    document.hasFocus();
  if (focusBlocked) return false;
  try {
    void globalThis.ompStudioChrome?.notify?.({ title, ...(body === undefined ? {} : { body }) });
  } catch { /* 尽力而为 */ }
  return true;
}
```

- 调用方传 `allowFocused: !notifyOnlyWhenUnfocused`；默认 `notifyOnlyWhenUnfocused = false`，因此窗口有焦点也会通知。
- 只有 `notifyOnlyWhenUnfocused = true` 时，`desktopNotice` 才在失焦前提前返回。
- `longTask` 仍保持「失焦才提醒」，不受该开关影响。
- 返回值供调用方判断是否真正发出；声音使用独立的 `notifyTaskSound` 门，不依赖 `notifyTaskDone`。
- Web / 没有 `ompStudioChrome.notify` 的环境仍然静默跳过；声音是本地能力，不依赖该通道。

### 4.5 声音实现

新增 `apps/renderer/src/settings/completionSound.ts`：

- 单例 `AudioContext`，首次播放时懒创建；`state === "suspended"` 时 `resume()`，失败则静默返回。
- 两段短音（例如 880Hz 90ms → 1175Hz 120ms），Gain 包络淡入淡出，避免爆音；总时长 < 300ms。
- 全局冷却 1000ms；多会话同时完成由冷却合并。
- 不使用 `<audio src>` 外部资源，避免打包、路径和自动播放策略问题；不依赖 `shell.beep()`，保证三平台一致。
- Chromium 自动播放策略：如果用户尚未与页面交互，`resume()` 可能失败；此时不循环、不伪造、不再重试。用户发送过消息后通常已解锁。

调用点：

```ts
const allowFocused = !appSettings.notifyOnlyWhenUnfocused;
const canAnnounce = !preview && (!mdi || mdi.active) && (allowFocused || !document.hasFocus());
if (canAnnounce) {
  desktopNotice("task", title, body, { allowFocused });
  if (appSettings.notifyTaskSound) playCompletionSound();
}
```

通知与声音使用**独立开关**：`notifyTaskDone` 控制系统通知，`notifyTaskSound` 控制声音。用户可以「只响铃、不弹通知」。只有焦点条件同时作用于二者。

### 4.6 新设置项

在 `AppSettings` 增加：

```ts
/** 仅在窗口失焦时提示；默认关闭，即有焦点也提醒。 */
readonly notifyOnlyWhenUnfocused: boolean;
readonly notifyTaskSound: boolean;
```

- 默认值：`notifyOnlyWhenUnfocused: false`，`notifyTaskSound: true`。
- 解析：`appSettings.ts` 的 `parse` 增加两个 `pickBoolean` 分支。
- 设置页：`LocalSettings.tsx` 的通知分组加入两个开关；`reset` 列表同步。
- 搜索：`settings/catalog.ts` 的 localKeys 增加两个键。
- 预览：`preview/settingsPreview.ts` 增加默认值。
- 文案：`i18n/locales/{zh,en}.ts` 的 `settings.general` 增加：
  - `notifyOnlyWhenUnfocused`：`仅窗口失焦时通知` / `Only When Window Is Unfocused`
  - `notifyTaskSound`：`完成提示音` / `Completion Sound`
  - 对应 `Desc` 文案。
- `notifyDesc` 更新为「窗口有焦点时也会提醒，可改为仅失焦时提醒」/ `Focused windows are notified too unless you opt into unfocused-only.`

### 4.7 多窗口与 Web

- 桌面多窗口：只有主文档（现有 `shouldNotify = !mdi || mdi.active`）负责通知与声音，避免每个浮窗各响一次。
- 深色/浅色、语言切换不影响通知内容；`zhRef.current` 在发送时读取当前语言。
- Web UI：没有 `ompStudioChrome.notify`，系统通知静默跳过；声音仍可在浏览器内播放。若产品要求 Web 完全不提示，可在调用处增加 `globalThis.ompStudioChrome` 存在性判断，但会牺牲 Web 的完成提醒。
- Linux：`Notification.isSupported()` 已由 Main 判断；没有通知守护进程时静默，声音仍可用。
- Windows：`app.setAppUserModelId` 已存在（`main.ts`），无需新增；若系统专注助手/通知权限关闭，属于系统侧限制，文档不承诺绕过。
- macOS：首次通知走系统授权；拒绝后不再弹，声音仍可用。

### 4.8 验收

- 默认（`notifyOnlyWhenUnfocused = false`）：窗口有焦点、停留在当前对话完成时也弹通知并响铃。
- 开启「仅窗口失焦时通知」：有焦点完成时不弹通知、不响铃；失焦完成时通知 + 声音。
- 关闭 `notifyTaskDone`：不弹系统通知；`notifyTaskSound` 开启时仍响铃。
- 后台会话完成、窗口有焦点且用户在看另一个对话：通知 + 声音。
- 子 Agent 完成、标题生成、压缩完成：不触发。
- 同一轮重复快照 / 重连重放：只触发一次。
- 预览模式：不调用 `ompStudioChrome.notify`，不创建 `AudioContext`。
- 中英文界面、`zh → en → zh` 切换后：通知标题/正文与设置项文案使用当前语言。
- 单元测试用 mock 的 `globalThis.ompStudioChrome.notify` 与 mock 的 `AudioContext`，不产生真实系统通知或声音。

## 5. 文件改动清单

### 需求一

| 文件 | 改动 |
|---|---|
| `omp-patch/overlay/packages/coding-agent/src/studio/bridge-protocol.ts` | 增加 `ttftMs?`、`decodeTps?` |
| `omp-patch/overlay/packages/coding-agent/src/studio/session-telemetry.ts` | 读取 `assistant.ttft`，计算 decode 口径 |
| `packages/studio-protocol/src/contracts/telemetry.ts` | 同步契约 |
| `packages/studio-protocol/src/telemetry-validation.ts` | 可选字段校验 |
| `apps/renderer/src/usage/TokenUsagePanel.tsx` | 两行展示与格式化 |
| `apps/renderer/src/preview/fixtures.ts` | `PreviewTelemetry` 增加示例值 |
| `apps/renderer/src/preview/tokenUsagePreview.ts` | 映射到面板行 |
| `apps/renderer/src/usage/TokenUsagePanel.test.tsx` | 双口径与缺省值 |
| `packages/studio-protocol/test/protocol.test.ts` | 字段校验 |

### 需求二

| 文件 | 改动 |
|---|---|
| `apps/renderer/src/settings/appSettings.ts` | `notifyOnlyWhenUnfocused` / `notifyTaskSound` 类型、默认值、解析 |
| `apps/renderer/src/settings/LocalSettings.tsx` | 新开关与 reset 列表 |
| `apps/renderer/src/settings/catalog.ts` | 设置搜索项 |
| `apps/renderer/src/settings/desktopNotice.ts` | `desktopNotice` 返回值与 `allowFocused` |
| `apps/renderer/src/settings/completionSound.ts` | 新增：Web Audio 提示音 |
| `apps/renderer/src/workbench/AppShell.tsx` | 完成判定、标题回退、焦点开关、调用通知与声音 |
| `apps/renderer/src/preview/settingsPreview.ts` | 新设置默认值 |
| `apps/renderer/src/i18n/locales/zh.ts` / `en.ts` | 新设置与通知说明 |
| `apps/renderer/src/settings/desktopNotice.test.ts`（新增） | 焦点门、返回值和去重 |
| `apps/renderer/src/settings/completionSound.test.ts`（新增） | 冷却、双音与无 AudioContext 静默 |

## 6. 验证

### 自动检查

```bash
npm run check -- --only renderer --all   # Renderer 全量（含新面板与通知测试）
npm run check -- --only studio-protocol  # 协议与服务端类型
npm run check -- --only arch              # 分层与边界规则
```

- `i18n.test.ts`：新增键中英文齐全，占位符一致。
- 协议测试：`ttftMs` / `decodeTps` 合法值通过，非法值拒绝。
- 通知测试：焦点/可见性矩阵、去重、设置开关、预览隔离。
- 声音测试：仅断言调用次数与设置门，不产生真实音频。

### 手工验收

1. 用同一会话连续完成两轮，确认每轮只提示一次。
2. 窗口失焦时完成一轮，确认系统通知与声音。
3. 窗口有焦点、停留在当前对话，完成时默认通知 + 声音；打开「仅窗口失焦时通知」后不再提示。
4. 窗口有焦点、切到另一个对话，让后台会话完成，确认通知与声音。
5. 打开 Token 用量面板，对照 `~/.omp/stats.db` 的 `duration` / `ttft` / `output_tokens` 核对两个速度。
6. 切换中英文、深浅主题、最小化/还原，确认提示和文案不重复、不丢失。
7. Web 模式确认无系统通知、声音可用（或按最终产品选择禁用）。

## 7. 风险与开放问题

- **声音默认值**是产品决策；当前默认开启。若担心打扰，可改为默认关闭并在更新说明中提示。
- **焦点开关**默认关闭（有焦点也提醒）；开启「仅窗口失焦时通知」后才恢复旧行为。
- **通知系统权限**（Windows 专注助手、macOS 通知授权、Linux 通知守护进程）不在应用可控范围；文档与设置页只说明应用侧开关，不承诺绕过系统设置。
- **自动播放策略**可能让第一次声音失败；不重试、不阻塞通知。
- **口径命名**：`decodeTps` 是新增字段；现有 `generationTps` 是实时衰减读数，`tps` 是整请求完成后读数。三者不要混用或互相覆盖。
- **旧数据**：历史 telemetry 记录没有 `ttftMs`，面板显示 `—`；如需补全，可后续用离线 probe 重算，不在本次范围内。

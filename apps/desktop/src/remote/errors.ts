import { desktopText } from "../desktop-language-shared.js";

export type RemoteConnectionErrorCode = "network" | "cancelled" | "authentication" | "host-key" | "configuration" | "environment" | "host-unavailable" | "host-busy" | "replaced" | "protocol" | "unknown";

/**
 * Local connection failure.
 *
 * `diagnostics` keeps the bounded raw stderr of the local process that failed.
 * It is for the Host log only: it is never sent over the Bridge, and user-facing
 * messages carry at most one extracted line. Only locally authored messages may
 * surface from SSH authentication diagnostics.
 */
export class RemoteConnectionError extends Error {
  constructor(readonly connectionCode: RemoteConnectionErrorCode, message: string, readonly diagnostics?: string) { super(message); this.name = "RemoteConnectionError"; }
}

const MAX_DIAGNOSTICS = 4_096;
const ANSI = /\x1B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~])/gu;

function diagnosticsOf(value: string): string | undefined {
  const text = value.replaceAll("\0", "").trim();
  return text.length === 0 ? undefined : text.slice(-MAX_DIAGNOSTICS);
}

function attach(error: RemoteConnectionError, diagnostics: string | undefined): RemoteConnectionError {
  if (error.diagnostics !== undefined || diagnostics === undefined) return error;
  return new RemoteConnectionError(error.connectionCode, error.message, diagnostics);
}

function logHint(): string {
  return desktopText("；详细错误已写入 Host 日志（诊断中心 → 打开日志目录）", "; details are in the Host log (Diagnostics → Open Logs Directory)");
}

/** Docker/OCI `exec: "tar": executable file not found` / `stat ...: no such file or directory`, and shell `sh: 1: tar: not found`. */
function missingCommand(diagnostics: string): string | undefined {
  return /exec: "([^"]+)": (?:executable file not found|(?:stat [^:]+: )?no such file or directory)/iu.exec(diagnostics)?.[1]
    ?? /(?:^|[\s:])(?:[^\s:]*\/)?(?:sh|bash|dash): (?:line )?(?:\d+: )?([A-Za-z0-9._+/-]+): (?:command )?not found/iu.exec(diagnostics)?.[1];
}

export function connectionCancelled(noun = "SSH"): RemoteConnectionError { return new RemoteConnectionError("cancelled", desktopText(`${noun} 连接已取消`, `${noun} connection cancelled`)); }

export function sshFailure(diagnostics: string, fallback: unknown, exitCode?: number | null): RemoteConnectionError {
  const detail = diagnosticsOf(diagnostics);
  const fail = (code: RemoteConnectionErrorCode, message: string): RemoteConnectionError => new RemoteConnectionError(code, message, detail);
  if (fallback instanceof RemoteConnectionError && fallback.connectionCode !== "network") return attach(fallback, detail);
  const code = (fallback as NodeJS.ErrnoException | undefined)?.code;
  if ((fallback as Error | undefined)?.name === "AbortError") return connectionCancelled();
  if (/REMOTE HOST IDENTIFICATION HAS CHANGED|Offending .* key/iu.test(diagnostics)) return fail("host-key", desktopText("SSH 主机密钥已改变；请核对指纹并在系统 SSH 中处理旧记录后重试，应用不会自动替换", "The SSH host key has changed; verify the fingerprint and remove the old entry in system SSH before retrying (the app will not replace it automatically)"));
  if (/Host key verification failed|No .* host key is known/iu.test(diagnostics)) return fail("host-key", desktopText("SSH 主机密钥未受信任；请核对指纹后确认信任，或在系统 SSH 中完成主机密钥信任后重试", "The SSH host key is untrusted; verify its fingerprint and confirm trust, or trust it in system SSH before retrying"));
  if (/Permission denied|Authentication failed|Too many authentication failures|No more authentication methods|account (?:is )?locked|password (?:has )?expired/iu.test(diagnostics)) return fail("authentication", desktopText("SSH 认证被拒绝；请检查账号、认证方式及服务器登录设置，未自动重试密码", "SSH authentication was rejected; please check your username, authentication method, and server login settings (password was not retried)"));
  if (/Could not resolve hostname/iu.test(diagnostics) && !/Temporary failure in name resolution/iu.test(diagnostics)) return fail("configuration", desktopText("SSH 主机名或配置别名无法解析；请检查主机地址及本机 SSH config 中的 Host 别名", "SSH hostname or alias could not be resolved; please check the host address and Host aliases in your local SSH config"));
  if (/Bad configuration|Bad owner or permissions|Bad port|Bad .*option|no matching (?:host key|key exchange|cipher|MAC)/iu.test(diagnostics)) return fail("configuration", desktopText("系统 SSH 配置、主机名或加密算法不兼容，请检查连接配置", "System SSH configuration, hostname, or cipher algorithm is incompatible; please check your connection settings"));
  if (/Remote Node\.js 22|node(?:\.exe)?[\s'"：:]+(?:command not found|not found)|(?:not recognized|不是内部或外部命令)/iu.test(diagnostics)) return fail("environment", desktopText("远端需要可从 SSH 登录环境启动的 Node.js 22 或更新版本", "Remote machine requires Node.js 22 or newer available in the SSH login environment"));
  if (/Unsupported remote system/iu.test(diagnostics)) return fail("environment", desktopText("远端系统不受支持；需要 Linux、Windows 或 macOS", "Unsupported remote operating system; requires Linux, Windows, or macOS"));
  if (/already has an attached client|Disconnect the other desktop/iu.test(diagnostics)) return fail("host-busy", desktopText("远端 Host 已被其他桌面连接占用；不会强制断开对方", "Remote Host is already in use by another desktop connection and will not be forcibly disconnected"));
  if (/Installed Host bundle is corrupt|Host bundle checksum mismatch/iu.test(diagnostics)) return fail("environment", desktopText("远端 Host 文件校验失败；停止连接，未覆盖现有文件", "Remote Host bundle checksum verification failed; stopping connection without overwriting existing files"));
  if (/\b(?:ENOTDIR|EISDIR)\b|\bEEXIST\b[^\r\n]*\bmkdir\b/iu.test(diagnostics)) return fail("environment", desktopText("远端 Host 数据目录被同名文件占用；请备份并处理冲突文件后重新连接", "Remote Host data directory path is blocked by an existing file; please back up and remove the conflicting file before reconnecting"));
  if (/Remote work or an approval is still pending/iu.test(diagnostics)) return fail("host-busy", desktopText("远端仍有任务或审批，不能更新 Host；请先完成远端工作", "Remote work or an approval is still pending; finish remote tasks before updating the Host"));
  if (code === "ENOENT") return fail("configuration", desktopText("系统 OpenSSH 或所需的本地连接组件不存在", "System OpenSSH or required local connection helper was not found"));
  if (["ETIMEDOUT", "ECONNRESET", "ECONNREFUSED", "EPIPE", "EOF", "ENETUNREACH", "EHOSTUNREACH", "EAI_AGAIN"].includes(code ?? "") || /(?:Connection|Operation|connect to host|Connection to .*|kex_exchange_identification:.*) (?:timed out|refused|reset|closed)|Broken pipe|No route to host|Network is unreachable|Temporary failure in name resolution|Timeout, server|Connection reset by peer|Connection closed by/iu.test(diagnostics)) return fail("network", desktopText("SSH 网络连接中断或超时；远端任务结果需要恢复连接后核对", "SSH network connection interrupted or timed out; reconnect to verify remote task outcomes"));
  if (fallback instanceof RemoteConnectionError) return attach(fallback, detail);
  if (exitCode === 0) return fail("host-unavailable", desktopText("远端 Host 通道已退出；任务状态需要重新连接核对", "Remote Host channel exited; reconnect to verify task state"));
  return fail("unknown", desktopText("SSH 连接失败，未自动重试；请检查系统 SSH 和远端 Host 环境", "SSH connection failed and was not automatically retried; please check system SSH and the remote Host environment") + logHint());
}

export function wslFailure(diagnostics: string, fallback?: unknown, exitCode?: number | null): RemoteConnectionError {
  const detail = diagnosticsOf(diagnostics);
  const fail = (code: RemoteConnectionErrorCode, message: string): RemoteConnectionError => new RemoteConnectionError(code, message, detail);
  if (fallback instanceof RemoteConnectionError && fallback.connectionCode !== "network") return attach(fallback, detail);
  if ((fallback as NodeJS.ErrnoException)?.code === "ENOENT") return fail("configuration", desktopText("未安装 WSL", "WSL is not installed"));
  if (/WSL_E_DISTRO_NOT_FOUND|no distribution with the supplied name/iu.test(diagnostics)) return fail("configuration", desktopText("WSL 发行版不存在或已被移除", "WSL distribution does not exist or was removed"));
  if ((fallback as Error)?.name === "AbortError") return new RemoteConnectionError("cancelled", desktopText("WSL 连接已取消", "WSL connection cancelled"));
  if (fallback instanceof RemoteConnectionError) return attach(fallback, detail);
  return fail("network", desktopText("WSL 通道已断开，请重新连接以核对任务状态", "WSL channel disconnected. Reconnect to check task status.") + (exitCode == null ? "" : ` (${exitCode})`));
}

export function containerFailure(diagnostics: string, fallback?: unknown, exitCode?: number | null): RemoteConnectionError {
  const detail = diagnosticsOf(diagnostics);
  const fail = (code: RemoteConnectionErrorCode, message: string): RemoteConnectionError => new RemoteConnectionError(code, message, detail);
  if (fallback instanceof RemoteConnectionError && fallback.connectionCode !== "network") return attach(fallback, detail);
  const code = (fallback as NodeJS.ErrnoException | undefined)?.code;
  if ((fallback as Error | undefined)?.name === "AbortError") return connectionCancelled(desktopText("容器", "Container"));
  if (code === "ENOENT") return fail("configuration", desktopText("未找到 Docker CLI；请安装 Docker Desktop 或 Docker Engine，并确认 docker 在 PATH 中", "Docker CLI was not found; install Docker Desktop or Docker Engine and make sure docker is on PATH"));
  if (/Cannot connect to the Docker daemon|Is the docker daemon running|permission denied while trying to connect|error during connect/iu.test(diagnostics)) return fail("configuration", desktopText("Docker 未运行，或当前用户无权访问 Docker daemon", "Docker is not running, or this user cannot access the Docker daemon"));
  // Node CLI wording (`ENOENT: no such file or directory, open '...'`) is a missing
  // Host file, not a missing container shell; name the path so the cause is visible.
  const openFailure = /ENOENT: no such file or directory, open '([^']+)'/iu.exec(diagnostics)?.[1];
  if (openFailure) return fail("environment", desktopText(`容器内缺少文件，Host 未能启动：${openFailure}`, `A file inside the container is missing, so the Host did not start: ${openFailure}`) + logHint());
  // Ordered before "no such container": exec failures also contain "container ... not found".
  const user = /unable to find user ([^:\s]+)/iu.exec(diagnostics)?.[1];
  if (user) return fail("environment", desktopText(`容器内没有用户 ${user}，无法以该用户启动命令；请在连接设置中改用容器内存在的用户`, `The container has no user ${user}; use a user that exists inside the container`) + logHint());
  if (/chdir to .*failed/iu.test(diagnostics)) return fail("environment", desktopText("容器配置的工作目录不存在，命令无法启动；请修正容器的 WorkDir 或重新创建容器", "The working directory configured in the container does not exist, so commands cannot start; fix the container WorkDir or recreate it") + logHint());
  const missing = missingCommand(diagnostics);
  if (missing) return fail("environment", desktopText(`无法准备运行环境：命令 ${missing} 不存在`, `Cannot prepare the runtime environment: the ${missing} command is missing`) + logHint());
  if (/No such container|is not running|container .* not found/iu.test(diagnostics)) return fail("configuration", desktopText("容器不存在或已停止；请先启动容器再重新连接", "The container does not exist or is stopped; start it and reconnect"));
  if (/oci runtime exec failed|exec: .* not found|executable file not found/iu.test(diagnostics)) return fail("environment", desktopText("容器内缺少 /bin/sh 或所需命令，无法准备运行环境", "The container is missing /bin/sh or required commands, so the runtime environment cannot be prepared") + logHint());
  if (/Remote Host did not become ready|Remote Host exited during startup/iu.test(diagnostics)) return fail("environment", desktopText("容器内 Host 启动失败；请查看 Host 日志中的 server.log 末尾原因", "The Host inside the container failed to start; check the server.log tail in the Host log for the cause"));
  if (fallback instanceof RemoteConnectionError) return attach(fallback, detail);
  if (exitCode === 0) return fail("host-unavailable", desktopText("容器 Host 通道已退出；任务状态需要重新连接核对", "The container Host channel exited; reconnect to verify task state"));
  return fail("unknown", desktopText("容器连接失败，未自动重试；请检查容器是否运行以及 Docker 权限", "Container connection failed and was not retried; check that the container is running and Docker permissions") + logHint());
}

/**
 * Failures from the installer are local errors (HTTP, checksum, filesystem), not
 * diagnostics from `ssh`/`docker`; keep the raw message for the Host log without
 * letting SSH/container heuristics reinterpret it.
 */
export function preparationFailure(error: unknown): RemoteConnectionError {
  if (error instanceof RemoteConnectionError) return error;
  const detail = diagnosticsOf(error instanceof Error ? error.message : typeof error === "string" ? error : "");
  return new RemoteConnectionError("environment", desktopText("远端运行环境准备失败，未自动重试；请检查网络与更新源", "Preparing the remote runtime environment failed and was not retried; check the network and update source") + logHint(), detail);
}

export function connectionFailure(error: unknown, kind?: "wsl" | "ssh" | "container"): RemoteConnectionError {
  if (error instanceof RemoteConnectionError) return error;
  const noun = kind === "wsl" ? "WSL" : kind === "container" ? desktopText("容器", "Container") : "SSH";
  const detail = diagnosticsOf(error instanceof Error ? error.message : typeof error === "string" ? error : "");
  return new RemoteConnectionError("unknown", desktopText(`${noun} 连接失败，未自动重试；请查看 Host 日志中的详细错误`, `${noun} connection failed and was not retried; see the Host log for details`) + logHint(), detail);
}

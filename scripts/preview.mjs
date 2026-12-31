import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { cp, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, rename, writeFile } from "node:fs/promises";
import { connect, createServer } from "node:net";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

import { bundlePreload } from "./preload-bundle.mjs";
import { ensureWorktreeDependencies, ensureWorktreeSubmodule, isLinkedWorktree } from "./setup-worktree.mjs";

const root = process.cwd();
const previewHost = "127.0.0.1";
const explicitPreviewPort = process.env.OMP_PREVIEW_PORT;
const defaultPreviewPort = 5173;
let previewPort = explicitPreviewPort ?? String(defaultPreviewPort);
let previewUrl = `http://${previewHost}:${previewPort}`;
const previewAumid = "com.ompstudio.desktop.preview";
/**
 * 生产预览（OMP_PREVIEW_MODE=production）必须复现已安装形态：改名的 exe
 * 让 Electron 报告 app.isPackaged === true，桌面端才会走托管 Runtime 的
 * 发现、验签与激活路径。开发预览必须保持 isPackaged === false，否则
 * rendererDevServerUrl() 会丢掉 OMP_RENDERER_DEV_URL，Vite HMR 形同虚设。
 */
const production = process.env.OMP_PREVIEW_MODE === "production";
/**
 * 预览数据（OMP_PREVIEW_DATA=1）：渲染层收到 `?preview=1` 后强制走演示
 * fixture，和顶栏预览开关是同一条路径（apps/renderer/src/preview/PreviewContext.tsx）。
 * 同时带上 `marks=off`：隐藏所有「演示 / 预览」提示，把 fixture 当真实页面展示。
 * 只在 dev server 形态下可用——生产预加载的是 file:// 构建产物，没有查询串可挂。
 */
const previewData = process.env.OMP_PREVIEW_DATA === "1";
/** 渲染层入口地址；预览数据时带上强制预览与隐藏提示的查询串。 */
function rendererEntryUrl() {
  return previewData ? `${previewUrl}/?preview=1&marks=off` : previewUrl;
}

/**
 * xrdp / VNC / SSH 下的 Linux 会话里图形服务器已在运行，但 shell 可能没继承
 * DISPLAY / WAYLAND_DISPLAY / XAUTHORITY / DBUS_SESSION_BUS_ADDRESS，Electron
 * 会以 "Missing X server or $DISPLAY" 退出或卡在 Wayland 启动阶段。
 * 未指定显示时复用当前会话可连接的 Wayland / X socket 与对应认证，不新起虚拟显示。
 */
function canConnectToSocket(path) {
  return new Promise((resolve) => {
    const socket = connect({ path });
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => {
      socket.destroy();
      resolve(false);
    });
  });
}

function resolveSessionBus(runtimeDir) {
  if (process.env.DBUS_SESSION_BUS_ADDRESS) return;
  const busPath = join(runtimeDir, "bus");
  if (existsSync(busPath)) process.env.DBUS_SESSION_BUS_ADDRESS = `unix:path=${busPath}`;
}

async function findXAuthFiles() {
  const files = [process.env.XAUTHORITY, join(homedir(), ".Xauthority")].filter(Boolean);
  const runtimeDir = process.env.XDG_RUNTIME_DIR;
  if (runtimeDir) {
    try {
      const entries = await readdir(runtimeDir);
      for (const name of entries) {
        if (/^xauth_/.test(name)) files.push(join(runtimeDir, name));
      }
    } catch {
      // No runtime dir entries; fall back to ~/.Xauthority.
    }
  }
  return [...new Set(files)].filter((file) => existsSync(file));
}

function hasXAuthCookie(authFile, display) {
  try {
    const list = execFileSync("xauth", ["-f", authFile, "list"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    return list.split("\n").some((line) => line.trim().split(/\s+/)[0]?.endsWith(`:${display}`));
  } catch {
    return false;
  }
}

function clearLinuxDisplay() {
  delete process.env.DISPLAY;
  delete process.env.WAYLAND_DISPLAY;
  delete process.env.XAUTHORITY;
}

async function resolveLinuxDisplay() {
  if (process.platform !== "linux") return true;
  const runtimeDir = process.env.XDG_RUNTIME_DIR ?? `/run/user/${process.getuid()}`;
  resolveSessionBus(runtimeDir);
  if (process.env.DISPLAY || process.env.WAYLAND_DISPLAY) return true;
  // Native Wayland gets real output geometry; Xwayland's rootless root is 0x0
  // on some compositors and shrinks Electron windows to their minimum size.
  let waylandSockets;
  try {
    waylandSockets = (await readdir(runtimeDir)).filter((name) => /^wayland-\d+$/.test(name));
  } catch {
    waylandSockets = [];
  }
  for (const name of waylandSockets) {
    // Do not probe the Wayland socket with a bare connect(): an unauthenticated
    // client that disconnects immediately can stall the compositor's next client.
    if (existsSync(join(runtimeDir, name))) {
      process.env.WAYLAND_DISPLAY = name;
      return true;
    }
  }
  const directory = "/tmp/.X11-unix";
  let entries;
  try {
    entries = await readdir(directory);
  } catch {
    return false;
  }
  const displays = entries
    .filter((name) => /^X\d+$/.test(name))
    .sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
  const authFiles = await findXAuthFiles();
  let fallbackDisplay;
  for (const name of displays) {
    if (!await canConnectToSocket(join(directory, name))) continue;
    const display = name.slice(1);
    const authFile = authFiles.find((file) => hasXAuthCookie(file, display));
    if (authFile) {
      process.env.DISPLAY = `:${display}`;
      process.env.XAUTHORITY = authFile;
      return true;
    }
    fallbackDisplay ??= `:${display}`;
  }
  if (fallbackDisplay) {
    process.env.DISPLAY = fallbackDisplay;
    return true;
  }
  return false;
}

async function waitForLinuxDisplay(timeoutMs = 180_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await resolveLinuxDisplay()) return true;
    if (stopping || Date.now() >= deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
}

async function currentDisplayLost() {
  if (process.platform !== "linux") return false;
  const display = /^:(\d+)/.exec(process.env.DISPLAY ?? "")?.[1];
  if (display) return !await canConnectToSocket(join("/tmp/.X11-unix", `X${display}`));
  const wayland = process.env.WAYLAND_DISPLAY;
  if (wayland) return !existsSync(join(process.env.XDG_RUNTIME_DIR ?? `/run/user/${process.getuid()}`, wayland));
  return true;
}

function isPortAvailable(host, port) {
  return new Promise((resolve) => {
    const server = createServer();
    server.unref();
    server.once("error", () => resolve(false));
    server.once("listening", () => {
      server.close(() => resolve(true));
    });
    server.listen(port, host);
  });
}

async function resolvePreviewPort() {
  if (explicitPreviewPort) {
    return explicitPreviewPort;
  }
  for (let offset = 0; offset < 30; offset += 1) {
    const candidate = defaultPreviewPort + offset;
    if (await isPortAvailable(previewHost, candidate)) {
      if (offset > 0) {
        console.log(`[preview] Port ${defaultPreviewPort} is in use; using available port ${candidate}.`);
      }
      return String(candidate);
    }
  }
  throw new Error(`No available preview port found in range ${defaultPreviewPort}-${defaultPreviewPort + 29}.`);
}
// A Homebrew or nvm Node on macOS keeps npm outside dirname(node); `npm run` names the CLI it runs.
const npmCli = process.env.OMP_NPM_CLI
  ?? (process.platform === "win32" ? undefined : process.env.npm_execpath)
  ?? join(dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js");
const electronDist = join(root, "node_modules", "electron", "dist");
/**
 * Managed-Runtime tree an earlier preview run wrote into the Electron
 * distribution (see preparePreviewElectron). Never copied forward.
 */
const staleRuntimeDir = join(electronDist, "runtime");
const previewElectronCopies = production
  ? join(root, "outputs", "production-preview", "electrons")
  : join(root, "outputs", "preview-electrons");
/** Dev preview leaves a full Electron copy per run; keep only the newest few. */
const previewElectronCopyLimit = 3;
const appIcon = join(root, "apps", "desktop", "resources", "icon.ico");

/** @type {import("node:child_process").ChildProcess[]} */
const children = [];
let stopping = false;

function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: root,
      env: process.env,
      stdio: "inherit",
      windowsHide: true,
      ...options,
    });
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      if (code === 0) {
        resolve();
        return;
      }
      reject(new Error(`${command} exited with ${code ?? signal ?? "unknown"}`));
    });
  });
}

function start(command, args, options = {}) {
  const child = spawn(command, args, {
    cwd: root,
    env: process.env,
    stdio: "inherit",
    windowsHide: true,
    ...options,
  });
  children.push(child);
  return child;
}

async function stopChild(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === "win32" && child.pid !== undefined) {
    await new Promise((resolve) => {
      const killer = spawn("taskkill.exe", ["/pid", String(child.pid), "/t", "/f"], {
        stdio: "ignore",
        windowsHide: true,
      });
      killer.once("error", () => resolve());
      killer.once("exit", () => resolve());
    });
    return;
  }
  if (process.platform === "darwin" && child.pid !== undefined) {
    child.kill("SIGTERM");
    return;
  }
  child.kill("SIGTERM");
}

async function cleanup() {
  if (stopping) return;
  stopping = true;
  await Promise.all(children.map((child) => stopChild(child)));
}

async function releaseStaleSharedHost() {
  const desktopDist = join(root, "apps", "desktop", "dist");
  const hostEntry = join(desktopDist, "web-host", "host.mjs");
  if (!existsSync(hostEntry)) return;
  const [{ desktopPaths }, { connectLocalChannel }] = await Promise.all([
    import(pathToFileURL(join(desktopDist, "src", "platform", "desktop-paths.js")).href),
    import(pathToFileURL(join(desktopDist, "src", "web", "local-channel.js")).href),
  ]);
  let peer;
  try {
    peer = await connectLocalChannel(desktopPaths().stateRoot);
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ECONNREFUSED") return;
    throw error;
  }
  let offClose;
  try {
    const expected = createHash("sha256").update(await readFile(hostEntry)).digest("hex");
    const identity = await peer.request("host.call", { action: "identity" });
    if (identity?.bundleVersion === expected) return;
    console.log("[preview] Stopping shared Host from an older build...");
    const closed = new Promise((resolve) => {
      if (peer.input.closed) resolve();
      else offClose = peer.onClose(() => resolve());
    });
    try {
      await peer.request("host.call", { action: "shutdown", input: { force: false } });
    } catch (error) {
      throw new Error(
        `Shared Host from an older build could not be stopped: ${error instanceof Error ? error.message : String(error)}. ` +
        "Finish its tasks and terminals, or run `omp-studio-web stop`.",
      );
    }
    await Promise.race([
      closed,
      new Promise((resolve) => { setTimeout(resolve, 5_000).unref?.(); }),
    ]);
  } finally {
    offClose?.();
    peer.close();
  }
}

async function prunePreviewElectronCopies(container, keep, current) {
  let entries;
  try {
    entries = await readdir(container, { withFileTypes: true });
  } catch (error) {
    if (error.code === "ENOENT") return;
    throw error;
  }
  const copies = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !/^electron-[A-Za-z0-9]+$/u.test(entry.name)) continue;
    const target = join(container, entry.name);
    try {
      const info = await lstat(target);
      if (!info.isDirectory() || info.isSymbolicLink()) continue;
      copies.push({ target, mtimeMs: info.mtimeMs, current: target === current });
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  copies.sort((a, b) => Number(b.current) - Number(a.current) || b.mtimeMs - a.mtimeMs);
  for (const stale of copies.slice(keep)) {
    // A previous preview may still hold its executable; next run retries.
    await rm(stale.target, { recursive: true, force: true }).catch(() => {});
  }
}

async function removeDirectoryWithin(base, target) {
  if (!existsSync(target)) return;
  const [basePath, targetPath] = await Promise.all([realpath(base), realpath(target)]);
  const location = relative(basePath, targetPath);
  if (!location || location === ".." || location.startsWith(`..${sep}`) || isAbsolute(location)) {
    throw new Error(`Preview directory is outside ${basePath}: ${targetPath}`);
  }
  await rm(target, { recursive: true, force: true });
}

async function waitForRenderer(child) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Renderer dev server exited with code ${child.exitCode}`);
    }
    try {
      const response = await fetch(previewUrl, { signal: AbortSignal.timeout(1_000) });
      if (response.ok) return;
    } catch {
      // Vite is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`Renderer did not become ready at ${previewUrl}`);
}

async function registerWindowsPreviewShortcut(targetExe) {
  if (process.platform !== "win32") return;
  const appData = process.env.APPDATA;
  if (!appData) return;
  // Distinct name and AUMID: sharing the installed app's would hijack its taskbar and toast identity.
  const shortcutPath = join(appData, "Microsoft", "Windows", "Start Menu", "Programs", "OMP Studio (Preview).lnk");
  const aumid = previewAumid;
  const psScript = `
$code = @'
using System;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;

namespace ShellHelpers {
    [ComImport, Guid("00021401-0000-0000-C000-000000000046")]
    public class ShellLink {}

    [ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("000214F9-0000-0000-C000-000000000046")]
    public interface IShellLinkW {
        void GetPath([Out, MarshalAs(UnmanagedType.LPWStr)] System.Text.StringBuilder pszFile, int cchMaxPath, out IntPtr pfd, uint fFlags);
        void GetIDList(out IntPtr ppidl);
        void SetIDList(IntPtr pidl);
        void GetDescription([Out, MarshalAs(UnmanagedType.LPWStr)] System.Text.StringBuilder pszName, int cchMaxName);
        void SetDescription([MarshalAs(UnmanagedType.LPWStr)] string pszName);
        void GetWorkingDirectory([Out, MarshalAs(UnmanagedType.LPWStr)] System.Text.StringBuilder pszDir, int cchMaxPath);
        void SetWorkingDirectory([MarshalAs(UnmanagedType.LPWStr)] string pszDir);
        void GetArguments([Out, MarshalAs(UnmanagedType.LPWStr)] System.Text.StringBuilder pszArgs, int cchMaxPath);
        void SetArguments([MarshalAs(UnmanagedType.LPWStr)] string pszArgs);
        void GetHotkey(out short pwHotkey);
        void SetHotkey(short wHotkey);
        void GetShowCmd(out int piShowCmd);
        void SetShowCmd(int iShowCmd);
        void GetIconLocation([Out, MarshalAs(UnmanagedType.LPWStr)] System.Text.StringBuilder pszIconPath, int cchIconPath, out int piIcon);
        void SetIconLocation([MarshalAs(UnmanagedType.LPWStr)] string pszIconPath, int iIcon);
        void SetRelativePath([MarshalAs(UnmanagedType.LPWStr)] string pszPathRel, uint dwReserved);
        void Resolve(IntPtr hwnd, uint fFlags);
        void SetPath([MarshalAs(UnmanagedType.LPWStr)] string pszFile);
    }

    [ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99")]
    public interface IPropertyStore {
        void GetCount(out uint cProps);
        void GetAt(uint iProp, out PropertyKey pkey);
        void GetValue(ref PropertyKey key, out PropVariant pv);
        void SetValue(ref PropertyKey key, ref PropVariant pv);
        void Commit();
    }

    [StructLayout(LayoutKind.Sequential, Pack = 4)]
    public struct PropertyKey {
        public Guid fmtid;
        public uint pid;
        public PropertyKey(Guid guid, uint id) { fmtid = guid; pid = id; }
    }

    [StructLayout(LayoutKind.Explicit)]
    public struct PropVariant {
        [FieldOffset(0)] public ushort vt;
        [FieldOffset(8)] public IntPtr pwszVal;
        public static PropVariant FromString(string val) {
            PropVariant pv = new PropVariant();
            pv.vt = 31;
            pv.pwszVal = Marshal.StringToCoTaskMemUni(val);
            return pv;
        }
    }

    public static class ShortcutManager {
        public static void CreateOrUpdate(string shortcutPath, string targetExe, string iconPath, string aumid) {
            IShellLinkW link = (IShellLinkW)new ShellLink();
            link.SetPath(targetExe);
            link.SetIconLocation(iconPath, 0);
            link.SetDescription("OMP Studio");

            IPropertyStore store = (IPropertyStore)link;
            PropertyKey key = new PropertyKey(new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3"), 5);
            PropVariant pv = PropVariant.FromString(aumid);
            store.SetValue(ref key, ref pv);
            store.Commit();

            ((IPersistFile)link).Save(shortcutPath, true);
        }
    }
}
'@
Add-Type -TypeDefinition $code -Language CSharp
[ShellHelpers.ShortcutManager]::CreateOrUpdate("${shortcutPath.replace(/\\/g, "\\\\")}", "${targetExe.replace(/\\/g, "\\\\")}", "${appIcon.replace(/\\/g, "\\\\")}", "${aumid}")
`;
  try {
    await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", psScript]);
  } catch (err) {
    console.warn(`[preview] Warning: Could not register Start Menu shortcut for preview: ${err}`);
  }
}

async function stagePreviewRuntime(runtime, electronDirectory) {
  // 开发预览的 exe 保持 electron.exe 这个名字，app.isPackaged === false，
  // 桌面端不会读 <previewElectronDir>/runtime，改从 AppData 的已装 Runtime
  // 与 repo 内产物发现。因此这里无需 stage，也就不必要求已签名产物存在。
  if (!production) return;

  // The renamed executable reports app.isPackaged=true. Mirror electron-builder's
  // extraFiles layout so production preview exercises the same managed Runtime
  // discovery, verification and activation path as an installed build.
  await (await import("./production-preview-runtime.mjs")).stageProductionPreviewRuntime(runtime, electronDirectory);
}

async function applyWindowsPreviewBranding(targetExe) {
  const { NtExecutable, NtExecutableResource, Data, Resource } = await import("resedit");
  const [binary, iconData] = await Promise.all([readFile(targetExe), readFile(appIcon)]);
  const executable = NtExecutable.from(binary, { ignoreCert: true });
  const resources = NtExecutableResource.from(executable);
  const iconFile = Data.IconFile.from(iconData);
  Resource.IconGroupEntry.replaceIconsForResource(
    resources.entries,
    1,
    1033,
    iconFile.icons.map((icon) => icon.data),
  );
  const [versionInfo] = Resource.VersionInfo.fromEntries(resources.entries);
  if (!versionInfo) throw new Error("Electron executable has no version resource to update.");
  versionInfo.setStringValues(
    { lang: 1033, codepage: 1200 },
    {
      ProductName: "OMP Studio",
      FileDescription: "OMP Studio",
      InternalName: "OMP Studio",
      OriginalFilename: "OMP Studio.exe",
    },
  );
  versionInfo.outputToResourceEntries(resources.entries);
  resources.outputResource(executable);
  await writeFile(targetExe, Buffer.from(executable.generate()));
}

async function preparePreviewElectron(runtime) {
  if (!existsSync(electronDist)) {
    throw new Error("Electron distribution is missing. Run `npm install` once, then retry.");
  }
  if (process.platform === "linux") {
    // The npm Electron distribution ships the binary at dist/electron; an
    // unpackaged run reports app.isPackaged === false, so no Runtime staging.
    return join(electronDist, "electron");
  }
  if (process.platform !== "win32") {
    return join(electronDist, "Electron.app", "Contents", "MacOS", "Electron");
  }
  if (!existsSync(appIcon)) {
    throw new Error("Preview icon resource is missing. Expected apps/desktop/resources/icon.ico.");
  }

  await mkdir(previewElectronCopies, { recursive: true });
  const electronDirectory = await mkdtemp(join(previewElectronCopies, "electron-"));
  try {
    // Renaming electron.exe makes Electron report app.isPackaged === true, so the
    // Desktop Host puts its managed Runtime tree at <previewElectronDir>/runtime.
    // Anything named `runtime` inside the Electron distribution is therefore a
    // leftover from an earlier preview run, and copying it in would resurrect a
    // stale omp.exe that `rm -rf outputs/preview-electron` cannot reach (it lives
    // under the gitignored node_modules). Skip it so seeding installs the freshly
    // built, signed artifact instead.
    await cp(electronDist, electronDirectory, {
      recursive: true,
      filter: (source) => source !== staleRuntimeDir && !source.startsWith(`${staleRuntimeDir}${sep}`),
    });
    if (!production && existsSync(staleRuntimeDir)) {
      await removeDirectoryWithin(electronDist, staleRuntimeDir);
      console.log(`[preview] Removed a stale Runtime tree from the Electron distribution: ${staleRuntimeDir}`);
    }

    /**
     * 生产预览必须改名：Electron 只看可执行文件名决定 isPackaged。改名后
     * app.isPackaged === true，桌面端才会走托管 Runtime 的发现、验签与激活
     * 路径，与已安装形态一致。
     *
     * 开发预览必须保持 electron.exe 这个名字：isPackaged === false 时
     * rendererDevServerUrl() 才会采纳 OMP_RENDERER_DEV_URL，渲染层才会真的
     * 走 Vite dev server，HMR / Fast Refresh 才有意义。改名会让 dev server
     * 白起，渲染层仍读 file:// 构建产物。
     */
    const exePath = join(electronDirectory, production ? "OMP Studio.exe" : "electron.exe");
    if (production) {
      await rename(join(electronDirectory, "electron.exe"), exePath);
    }
    await stagePreviewRuntime(runtime, electronDirectory);

    await applyWindowsPreviewBranding(exePath);
    await registerWindowsPreviewShortcut(exePath);
    return exePath;
  } catch (error) {
    await rm(electronDirectory, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}

async function main() {
  if (process.platform !== "win32" && process.platform !== "darwin" && process.platform !== "linux") {
    throw new Error("The current preview launcher supports Windows, macOS and Linux Electron builds.");
  }

  if (!await resolveLinuxDisplay()) {
    console.log("[preview] Waiting for an active X11/Wayland graphical session...");
    if (!await waitForLinuxDisplay()) {
      throw new Error("No active X11/Wayland graphical session found. Connect to the desktop session and retry.");
    }
  }
  ensureWorktreeSubmodule(root);
  if (!existsSync(join(root, "node_modules", "electron", "package.json"))) {
    if (isLinkedWorktree(root)) {
      ensureWorktreeDependencies(root);
    } else {
      throw new Error("Dependencies are missing. Run `npm install` once, then retry.");
    }
  }

  if (production && previewData) {
    throw new Error(
      "OMP_PREVIEW_DATA=1 only applies to the Renderer dev server. Unset OMP_PREVIEW_MODE=production to open the preview with demo data.",
    );
  }

  const commandExtension = process.platform === "win32" ? ".cmd" : "";
  if (["tsc", "vite"].some((command) => !existsSync(join(root, "node_modules", ".bin", `${command}${commandExtension}`)))) {
    console.log("[preview] Repairing workspace dependencies / 正在修复工作区依赖...");
    // 补齐中断安装遗留的缺包，再恢复命令链接；保留锁文件与已准备好的原生模块。
    await run(process.execPath, [npmCli, "install", "--include=dev", "--ignore-scripts", "--bin-links=true", "--no-save", "--no-audit", "--no-fund"]);
    await run(process.execPath, [npmCli, "rebuild", "--ignore-scripts", "--bin-links=true"]);
  }

  const useProductionCache = production && process.platform === "win32";
  const cacheTools = useProductionCache ? await import("./production-preview-cache.mjs") : undefined;
  const cacheOptions = { npmCli, dependencyCache: new Map() };
  let cache = cacheTools ? await cacheTools.inspectProductionPreviewCache(root, cacheOptions) : undefined;
  let runtime;
  let electronExecutable;
  if (cache?.hit) {
    runtime = await (await import("./production-preview-runtime.mjs")).prepareProductionPreviewRuntime({ npmCli });
    // Runtime preparation may take time; recheck before launching if another
    // developer process changed source or dist/ while it was running.
    cache = await cacheTools.inspectProductionPreviewCache(root, cacheOptions);
    if (cache.hit && cache.record.runtimeKey === cacheTools.productionPreviewRuntimeKey(runtime)) {
      electronExecutable = await cacheTools.reusableProductionPreviewElectron(root, cache.record, runtime);
      if (electronExecutable) console.log("[preview] Sources and build outputs unchanged; reusing the previous production build.");
    }
  }

  if (!electronExecutable) {
    console.log("[preview] Building workspace...");
    await run(process.execPath, [npmCli, "run", "build"]);

    if (!production) await releaseStaleSharedHost();

    console.log("[preview] Bundling sandboxed preload...");
    bundlePreload();

    runtime = useProductionCache
      ? await (await import("./production-preview-runtime.mjs")).prepareProductionPreviewRuntime({ npmCli })
      : undefined;
    if (cacheTools && await cacheTools.productionPreviewInputs(root, cacheOptions) !== cache.inputs) {
      throw new Error("Production preview sources or dependencies changed during the build. Start it again to rebuild the current version.");
    }
    electronExecutable = cacheTools && cache.record
      ? await cacheTools.reusableProductionPreviewElectron(root, cache.record, runtime)
      : undefined;
    let createdProductionElectron = false;
    if (!electronExecutable) {
      electronExecutable = await preparePreviewElectron(runtime);
      createdProductionElectron = useProductionCache;
    }
    if (cacheTools) {
      try {
        await cacheTools.saveProductionPreviewCache(root, cache.inputs, runtime, relative(root, dirname(electronExecutable)), cacheOptions);
      } catch (error) {
        if (createdProductionElectron) {
          await rm(dirname(electronExecutable), { recursive: true, force: true }).catch(() => {});
        }
        throw error;
      }
    }
  }

  if (!production) {
    await prunePreviewElectronCopies(previewElectronCopies, previewElectronCopyLimit, dirname(electronExecutable));
  }

  /**
   * 生产模式（OMP_PREVIEW_MODE=production）：跳过 vite dev server。改名后的
   * exe 报告 app.isPackaged === true，桌面端会忽略 OMP_RENDERER_DEV_URL、
   * 直接加载刚构建的 apps/renderer/dist——dev server 从未被它使用，白占一个
   * node 进程（内存 + 文件监听 CPU）和启动等待。
   *
   * 开发模式（默认）：exe 保持 electron.exe 这个名字，app.isPackaged 为
   * false，桌面端才会采纳 OMP_RENDERER_DEV_URL，渲染层真正走 dev server，
   * 改 UI 源码即时热更新，无需重启。
   */
  let renderer = null;
  if (!production) {
    previewPort = await resolvePreviewPort();
    previewUrl = `http://${previewHost}:${previewPort}`;
    console.log(`[preview] Starting Renderer dev server at ${previewUrl}...`);
    renderer = start(process.execPath, [npmCli,
      "run",
      "dev",
      "-w",
      "@omp-studio/renderer",
      "--",
      "--host",
      previewHost,
      "--port",
      previewPort,
      "--strictPort",
    ]);
    await waitForRenderer(renderer);
  }

  let exitCode = 0;
  for (;;) {
    console.log(`[preview] Opening OMP Studio Desktop (${production ? "production bundle" : previewData ? "dev server, preview data" : "dev server"})...`);
    const desktopArgs = [
      join(root, "apps", "desktop"),
      ...(process.env.WAYLAND_DISPLAY ? ["--ozone-platform=wayland"] : []),
    ];
    const desktop = start(electronExecutable, desktopArgs, {
      env: {
        ...process.env,
        OMP_APP_USER_MODEL_ID: previewAumid,
        ...(runtime ? { OMP_PRODUCTION_PREVIEW_STATE: runtime.stateDirectory } : {}),
        ...(production ? {} : { OMP_RENDERER_DEV_URL: rendererEntryUrl() }),
      },
    });

    const code = await new Promise((resolve, reject) => {
      desktop.once("error", reject);
      desktop.once("exit", (code) => resolve(code ?? 1));
    });
    // RDP/VNC disconnects tear down the X server beneath Electron. Keep the
    // dev server alive and reopen when the desktop session comes back.
    if (stopping || code === 0 || !await currentDisplayLost()) {
      exitCode = code;
      break;
    }
    console.log("[preview] Desktop session ended; waiting for a graphical session to reopen OMP Studio Desktop...");
    clearLinuxDisplay();
    if (!await waitForLinuxDisplay()) {
      exitCode = code;
      break;
    }
  }
  await cleanup();
  process.exitCode = exitCode;
}

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    void cleanup().finally(() => {
      process.exitCode = 130;
    });
  });
}

main().catch(async (error) => {
  console.error(`[preview] ${error instanceof Error ? error.message : String(error)}`);
  await cleanup();
  process.exitCode = 1;
});

# 容器工作区（Dev Container）

在 Windows、macOS 或 Linux 桌面版新建空白对话，在输入框上方打开「工作位置」，在「容器」分组选择一个**正在运行**的容器。当前版本只附加已有容器，不读取 `devcontainer.json`，也不会构建、启动或重建容器。

适合已经在 VS Code Dev Containers、`docker run` 或其他工具中启动、并且项目已经挂载进容器的场景。容器内的项目路径由「选择容器目录」确定。

## 前置条件

- 本机安装并运行 Docker Desktop 或 Docker Engine，`docker` CLI 可用。
- Windows 上如果原生 `docker` 不可用，会尝试默认 WSL 2 发行版中的 `docker`。容器由哪个 Docker 引擎创建，就必须从同一个引擎附加。
- 容器是 Linux 容器，使用 glibc。Alpine / musl 镜像暂不支持：签名运行环境中的私有 Node 和 Runtime 目前只有 glibc 制品。
- 容器内需要 `/bin/sh` 和 `tar`；Git 面板还需要容器内安装 Git。

## 连接

1. 先启动容器，确认容器仍在运行。
2. 在「工作位置」菜单的「容器」分组选择容器。
3. 首次连接会体检容器，并请求确认安装 OMP Studio 运行环境。运行环境安装在容器用户的默认数据目录，不会修改镜像或容器启动命令。
4. 连接成功后选择容器内的项目目录。工作区文件、Git、Agent、底部终端和签名 Runtime 都在容器内运行。
5. 模型配置和 API Key 从本机同步；OAuth 刷新令牌保留在本机。容器网络优先，连接失败时可经本机转发。

## 生命周期

- 断开只关闭 Studio 的 Host 通道，**不会停止容器**，容器内任务继续运行。
- 容器停止、删除或重建后，Studio 无法继续附加；请重新启动容器并在「工作位置」重新选择。当前版本不会自动重启或重建容器。
- 容器的可写层和匿名卷可能随容器重建丢失。需要保留的项目请放在挂载卷或 bind mount 中；Studio 自己的 Host 数据也随容器存在，不保证跨重建保留。
- 同一容器只应有一个桌面客户端附加。重复连接沿用现有 Host 的权威租约。

## 连接失败排查

连接失败时界面只给结论，原始诊断写入 Host 日志：`%APPDATA%\omp-studio\logs\host-YYYY-MM-DD.log`（macOS 为 `~/Library/Application Support/omp-studio/logs/`），也可以在「诊断中心」用 **打开日志目录** / **导出日志**。搜索 `remote.connection_failed`，该行包含分类（`code=`）、结论和本机 Docker / shell 的最后一段错误输出。

常见结论对应：

| 提示 | 处理 |
|---|---|
| 无法准备运行环境：命令 X 不存在 | 容器镜像缺少 `/bin/sh -c` 需要的命令（常见 `tar`、`sha256sum`）；换用带核心工具的镜像或在 Dockerfile 中安装 |
| 容器内没有用户 X | `containerUser` 来自镜像 `Config.User` 或 devcontainer `remoteUser`，该用户不在容器内；重新创建容器或改用存在用户 |
| 容器配置的工作目录不存在 | 容器 `WorkingDir` 指向不存在的目录，修正后重建容器 |
| 未能在容器中检测到 Linux | 容器没有可用 `/bin/sh`，或不是 Linux 容器 |

## 当前边界

- 不读取 `.devcontainer/devcontainer.json`，不处理 features、compose、生命周期命令、端口转发或 `forwardPorts`。
- 不支持 Windows 容器、远端 Docker context，也不支持没有 `/bin/sh` 的镜像。
- 容器工作区不能用本机应用直接打开或定位文件，请先下载副本；本机听写、系统文件浏览器和拖放路径映射同样不适用。
- 容器内 Git 身份和凭证需要自行配置；容器重建后可能需要重新配置。
- 端口转发未接入。需要从本机访问容器服务时，请使用容器发布端口（`-p` / `appPort`）或其他工具。

开发实现、验证记录和后续的 `devcontainer.json` 启动方式另行补充。

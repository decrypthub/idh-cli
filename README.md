# idh

**中文** | [English](README.en.md)

`idh` 是 IOSDecryptHub 的 PC 端连接与 MCP 网关。它通过 `connect` 手动指定设备地址，
并把设备上的 Streamable HTTP MCP 转换为本地 stdio MCP。

> HTTP/MCP 服务没有身份认证，只能在可信局域网中使用，不要暴露到公网。

## 当前开发候选的匹配要求

电脑0.9.0对应越狱整包1.29.0（iOS15及以上），健康检查与MCP初始化核对产品合同、settings schema2和IPC2；旧版或混装会明确拒绝，不自动转换或降级。手机与电脑须成套更新。TrollStore是独立产品，不按越狱daemon合同识别。

## 安装

要求 Python 3.10 或更高版本，运行时只使用 Python 标准库。

推荐使用 pipx 独立安装：

```bash
pipx install ios-decrypt-hub
```

也可以直接通过 pip 安装：

```bash
python3 -m pip install ios-decrypt-hub
```

升级到最新版：

```bash
pipx upgrade ios-decrypt-hub
```

## 连接设备

先手动连接设备（IP 从设备端面板或局域网获取）：

```bash
idh connect 192.168.100.65:8088
idh devices
```

连接会保存到 `~/.config/idh/connections.json`，后续 `devices`、`call`、`export` 和 `mcp` 会自动使用，不需要重复传参数。查看或移除连接：

```bash
idh connect
idh disconnect 192.168.100.65:8088
idh disconnect --all
```

设备掉线或换了转发口（USB 重新插拔最常见）时重连，不用先删再加：

```bash
idh reconnect                          # 重连当前选中/唯一那台
idh reconnect 192.168.100.65:8088      # 指定地址或连接 id
idh reconnect --json                   # 脚本化：ok/online/address/moved_from
```

`reconnect` 会重新解析地址并探活；USB 条目的 loopback 转发口变了会就地改写保存项（连带
`selected`），设备仍不可达时退出码为 1 并打印原因。命令行里添加/删除仍用
`idh connect` / `idh disconnect`。电脑面板的设备下拉菜单提供同样的添加、删除和重连；
面板以 `--no-saved` 启动时不接受增删（避免写进它声明忽略的配置）。

`connect` 先请求 `GET /health`。应答是 `idhjd` 时保存为 `device`，`apps` 为空也算在线。否则再验证 `/api/stats`，有进程就保存为 `app`。暂时离线时用 `--force` 保存地址；探测失败不清除已保存的种类。
可通过 `IDH_CONFIG_PATH` 修改配置位置，或用 `--no-saved` 让单次命令忽略已保存连接。

```bash
idh devices
idh devices --json
```

`idh --devices` 是 `idh devices` 的兼容快捷写法。`devices --json` 返回的
`target_id` 是当前在线 App 进程的唯一标识，AI Agent 和自动化脚本应优先使用它；
Bundle ID、App 名称、序号和 MCP URL 仅作为便利选择器。

临时地址仍可只用于单次命令（不保存）：

```bash
idh devices --endpoint http://192.168.1.20:8088
```

## 命令行调用 MCP

一次性调用只读工具：

```bash
idh call <target_id> get_stats
idh call <target_id> query_events \
  --arguments '{"category":"digest","limit":3}' --json
```

修改远端状态的工具必须显式确认：

```bash
idh call <target_id> set_pause \
  --arguments '{"paused":true}' --allow-mutation
```

`idh` 的聚合网关和单 App 透明代理都会执行同一检查。透明代理会在修改型远端工具的
schema 中增加必填 `allow_mutation`，确认后在本地移除该字段再转发。直接绕过 `idh` 请求
设备 `/api/mcp` 不经过这层防误操作检查；设备服务无认证，只能在可信网络使用。

## 导出事件 JSON

把当前 App 保留的完整事件自动分页导出到本地：

```bash
idh export <target_id> --output events.json
idh export <target_id> --category sym --max-blob-bytes 131072 --output aes.json
```

只有一个在线设备时可以省略 `target_id`。`idh` 会固定设备返回的 seq 上界、自动拉取后续页，
并通过同目录临时文件原子生成最终 JSON；已有文件默认不会覆盖，确认替换时传 `--force`。
默认每个 key/iv/input/output 最多导出 64KB，使用 `--include-dumps` 才会额外写入 hexdump。

导出文件可能包含密钥、明文、密文、Token、路径和请求内容，应作为敏感材料保存和分享。

## MCP 聚合网关

聚合网关同时管理多个已连接 App，只需在 MCP 客户端配置一次：

```json
{
  "mcpServers": {
    "idh": {
      "command": "idh",
      "args": ["mcp"]
    }
  }
}
```

网关提供固定工具集，避免设备上下线后 MCP 客户端缓存动态 `tools/list`：

- `idh_list_devices`
- `idh_list_tools`
- `idh_get_tool_schema`
- `idh_call_tool`
- `idh_get_panel_url`

### AI Agent 调用协议

`idh` 不解析自然语言，也不替 AI 决定“应该怎样分析”。自然语言理解、目标判断和分析规划
属于 AI Agent；`idh` 只提供在线事实、设备端真实工具描述、参数 schema 和确定性路由。

当用户说“帮我分析 xxxx App”时，Agent 应按以下协议工作：

1. 调用 `idh_list_devices` 获取当前在线 App，不使用历史 target 或缓存序号。
2. 由 Agent 将用户说的 `xxxx` 与返回的 `app`、`bundle` 字段对照。
3. 只有一个明确候选时，保存并使用该候选本轮返回的 `target_id`。
4. 多个候选都合理时，向用户展示 App、Bundle ID 和设备并要求选择；不得自行猜测。
5. 没有候选时，提示用户启动目标 App 并确认 IOSDecryptHub 已注入。
6. 调用 `idh_list_tools` 阅读设备端真实工具描述，不臆造不存在的分析能力。
7. 调用 `idh_get_tool_schema` 获取准备调用工具的完整 schema。
8. 调用 `idh_call_tool`，传入 `target`、`tool_name` 和 `tool_arguments`。
9. 查询、读取、反汇编等只读操作可根据用户目标自主执行；具有副作用的工具只有在用户
   明确要求后才传 `allow_mutation=true`。
10. 对调用栈或分支地址先检查 `symbolicate.symbol_source/confidence`，优先使用
    `function_start` / `disassemble_function.resolved_start`，不要只靠 prologue 字节猜函数头。
11. xref/字符串/selector/函数扫描若 `scan.coverage_complete=false`，必须沿
    `scan.next_scan_offset` 翻页完成覆盖，未扫完时不能断言“不存在引用”。
12. 完整导出使用 `export_events`；后续页保持 `cursor.snapshot_until_seq` 不变，并沿
    `cursor.next_after_seq` 继续，直到 `cursor.has_more=false`。

示例流程：

```text
用户：帮我分析 Example App 最近的加密行为
Agent → idh_list_devices({})
Agent：根据 app/bundle 字段确定唯一候选，取得 target_id
Agent → idh_list_tools({"target":"<target_id>","query":"crypto"})
Agent → idh_get_tool_schema({"target":"<target_id>","tool_name":"query_events"})
Agent → idh_call_tool({
  "target":"<target_id>",
  "tool_name":"query_events",
  "tool_arguments":{"category":"all","limit":100}
})
```

上述工具链提供事实和执行能力，具体选择 `query_events` 还是其他工具应由 Agent 根据用户目标
和设备端返回的 description/schema 判断，而不是由 `idh` 内置关键词或自然语言规则决定。

希望 Agent 自主选择在线目标时，应配置聚合网关 `idh mcp`。透明代理的 target 在进程启动时
已经固定，更适合用户或上层系统预先确定目标的场景。

## 单 App 透明代理

固定分析一个 App 时，透明代理会把远端工具及完整 schema 原样暴露给 AI Agent，调用体验最好：

```json
{
  "mcpServers": {
    "idh-demo": {
      "command": "idh",
      "args": ["mcp", "--target", "com.example.app"]
    }
  }
}
```

多台设备运行相同 Bundle ID 时，应改用 `idh devices --json` 返回的 `target_id`，
或者显式指定唯一 MCP URL。透明代理启动时要求目标已连接，否则直接报错退出。

本地 Simulator 联调：

```bash
idh mcp --target 1 --endpoint http://127.0.0.1:8088
```

所有日志写入 stderr，stdout 严格保留给逐行 JSON-RPC stdio 消息。

### 越狱版设备会话

`idhjd` 只绑设备回环 `127.0.0.1:8088`，没有自定义认证——与 frida-server 同一模型，信任来自传输层：

- **USB**：`idh connect usb`（或 `usb:<udid>`）经 usbmuxd 直连，插线即授权，等同 `frida -U`。`IDH_USBMUXD` 可指向其他机器的 usbmuxd（`host:port` 或 unix socket 路径，例如经 SSH 转发的 macOS `/var/run/usbmuxd`）。
- **SSH 转发**：`ssh -L 8088:127.0.0.1:8088 root@<device>` 后用 `idh connect 127.0.0.1:8088`。
- **局域网**：设备上由 root 创建 `/private/var/db/idhjd-v1/listen-remote` 并重启 idhjd 后绑 `0.0.0.0`，等同 `frida-server -l`；之后 `idh connect <device IP>:8088`。默认不开。

```bash
idh connect usb
idh mcp --endpoint usb
idh call list_sessions --endpoint usb:<udid>
```

`idh mcp --device-session --endpoint <endpoint>` 仍可用作别名。多条连接时用地址或连接 ID 指定。App 仍用 `--target <bundle>`。

目标 App 退出后，只读工具仍能读已保存摘要。关闭会话模式不影响连接本身。

`idh panel` 在本机打开电脑面板。面板先选择设备，再选择 App；除事件和注入范围外，也会通过设备代理读取在线进程的文件、符号和 Dump 接口。文件/镜像下载经本机面板中转，设备不可达或进程不在线时显示真实错误，不显示模拟数据。

面板前端在 `panel/`（Vue3 + vite，`vite-plugin-singlefile` 打成单文件），改完源码后 `npm run build`，产物 `src/idh/panel.html` 与源码一起提交。产物里的 `data-v-*` 作用域哈希由 `@vitejs/plugin-vue` 版本与源码共同决定，重装依赖后重建会出现「只有哈希不同」的 diff；没改源码时不要顺手提交这类 diff。

## 连接状态

- `devices` / `connect` 先探测 `GET /health`，认不出守护进程时再探测 `/api/stats`。离线地址显示
  `offline`，已保存的 `device` 或 `app` 种类保留。
- 路由前（`resolve_live_target`）会对目标做 HTTP 复核，离线连接直接过滤。

## 开发

```bash
uv sync --extra dev
uv run python -m pytest tests/ -q
uv run ruff check src/ tests/
uv run python -m build
```

详细实施和验收步骤见
[MCP_GATEWAY_AGENT_OPTIMIZATION_PLAN.md](docs/MCP_GATEWAY_AGENT_OPTIMIZATION_PLAN.md)。

## 自我更新

`idh` 默认在每次启动时按节流策略检查 PyPI 并自动升级；提示词和 skills 从独立
registry 热更新，不跟 CLI 版本绑定。

```bash
idh update                 # 手动检查并升级到 PyPI 最新版
idh update --check-only    # 只检查，不升级
idh update --yes           # 跳过确认直接升级
idh settings --json        # 查看自动更新/提示词配置
idh settings --auto-update off
idh settings --update-interval 3600
idh --no-auto-update ...   # 本次运行禁用自动更新
idh --force-update ...     # 本次运行强制检查
```

自动升级会识别安装方式（`uv tool` / `pipx` / `pip`）并使用对应命令。
MCP 网关暴露 `idh_list_skills` 和 `idh_get_skill`；提示词与 skills 的 registry
地址由 `prompt_registry` 配置，默认从 `decrypthub/idh-cli` 的
`src/idh/prompts/index.json` 拉取，每 6 小时检查一次，可独立于 idh 发版更新。

环境变量：`IDH_AUTO_UPDATE=0`、`IDH_UPDATE_INTERVAL=...`、
`IDH_PROMPT_INTERVAL=...`、`IDH_PROMPT_REGISTRY=...`。

## 协议

[MIT](./LICENSE)

## 关注

微信搜一搜 **DecryptHub**，点下面二维码也能加公众号。

<p align="center">
  <img src="./wechat-qr.png" alt="微信公众号 DecryptHub" width="168">
</p>

- Telegram：https://t.me/decrypthubteam
- X：https://x.com/decrypthub_

## DecryptHub 桌面插件

在 DecryptHub 的「插件」入口安装官方网关，配置设备服务地址后即可启用 MCP。安装包只包含电脑端 CLI 和标准库启动器，要求 Python 3.10+；设备插件及 Host 服务仍按各自项目说明准备。

维护者构建组件：`python scripts/build_component.py`。输出 `dist/idh-<version>-any.zip`，包含 API 1 清单、源代码版本及逐文件 SHA-256，可独立通过 GitHub Releases 更新。`decrypthub-v<version>` 标签用于桌面组件分发，与 PyPI 发版独立。

## 桌面 Agent 与状态查询

```bash
idh status --json --endpoint http://127.0.0.1:8088
idh tools --json --endpoint http://127.0.0.1:8088
```

`status --json` 返回带 `schemaVersion: 1` 和 `checkedAt` 的只读快照，分别列出 `connections` 的服务在线事实及 `targets` 的应用/PID/目标标识；离线地址不会冒充在线目标。状态查询不保存地址、不注入、不启停应用，也不自动升级 CLI。`tools --json` 返回当前目标的真实 MCP 工具说明和参数 schema。先查询状态，再选择本次返回的唯一目标，最后通过现有 `call` 或持久 MCP 连接执行分析；多个候选必须让用户选择。

IDH 可用 `--target <target_id>` 选择工具发现的目标；原有 `--devices`、`devices`、`call`、`export` 和 MCP 命令继续支持。


### 电脑连接命名与显示规则归属

设备菜单可为连接“命名”，名称只保存在这台电脑，不改手机名称，也不是设备认证；可离线保留、留空恢复默认。两窗口的本面板注册表写操作串行处理，保存失败不报成功。USB 连接用已配置的 USB 标识派生显示规则归属，转发口变化不会改变该归属；手工地址目前仍按连接归属，界面不将地址或自定义名冒充物理设备身份。

从旧地址规则切到 USB 标识时，先显示待迁移提示，由用户确认规则属于当前手机，再复制；原规则保留，显式空规则不会被重新导入。迁移确认绑定原设备、App、连接与代际，目标变化后需重新确认。USB 路径的代码与 UI fixture 已验证，不等于物理 USB 接入已验收；现有两台经手工转发连接的手机仅验证命名与设备切换。

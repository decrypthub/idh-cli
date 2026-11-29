# idh

[中文](README.md) | **English**

`idh` is the PC-side connector and MCP gateway for IOSDecryptHub. It connects to devices over USB, SSH forwarding, or a LAN, and bridges the on-device Streamable HTTP MCP to local stdio MCP.

> The on-device HTTP/MCP service has no authentication: by default it binds only to the device loopback and is reached over USB or SSH forwarding. If LAN access is explicitly enabled, use it only on trusted networks and never expose it to the public internet.

## Install

Requires Python 3.10+. Runtime uses the Python standard library only.

Recommended: install with pipx:

```bash
pipx install ios-decrypt-hub
```

Or with pip:

```bash
python3 -m pip install ios-decrypt-hub
```

Upgrade:

```bash
pipx upgrade ios-decrypt-hub
```

## Connect a device

By default, `idhjd` binds only to the device loopback `127.0.0.1:8088` and has no custom authentication — the same trust model as frida-server, in which trust comes from the transport layer. There are three channels:

- **USB** (recommended): `idh connect usb` (or `usb:<udid>`) connects directly through usbmuxd. Plugging in the cable constitutes authorization, equivalent to `frida -U`. `IDH_USBMUXD` can point to usbmuxd on another machine (`host:port` or a unix socket path, such as an SSH-forwarded macOS `/var/run/usbmuxd`).
- **SSH forwarding**: run `ssh -L 8088:127.0.0.1:8088 root@<device>`, then `idh connect 127.0.0.1:8088`.
- **LAN**: after root creates `/private/var/db/idhjd-v1/listen-remote` on the device and idhjd is restarted, it binds `0.0.0.0`, equivalent to `frida-server -l`; then use `idh connect <device IP>:8088`. This is off by default.

USB is plug-and-play, and a single device needs no extra arguments:

```bash
idh connect usb
idh devices
```

`idh devices` also lists USB devices that are plugged in but not yet saved, together with the corresponding `idh connect usb:<udid>` command. To enter an address manually, use the device IP (from the on-device panel or your LAN):

```bash
idh connect 192.168.100.65:8088
```

Connections are saved to `~/.config/idh/connections.json`. Later `devices`, `call`, `export`, and `mcp` commands reuse them automatically, so the address does not need to be repeated. List or remove connections:

```bash
idh connect
idh disconnect 192.168.100.65:8088
idh disconnect --all
```

When a device drops offline or its forwarding port changes (most commonly after replugging USB), reconnect it; there is no need to delete and add it again:

```bash
idh reconnect                          # reconnect the selected/only device
idh reconnect 192.168.100.65:8088      # specify an address or connection id
idh reconnect --json                   # scripted: ok/online/address/moved_from
```

`reconnect` re-resolves the address and probes it. If the loopback forwarding port of a USB entry changed, it rewrites the saved entry in place (including `selected`). If the device is still unreachable, the command exits with status 1 and prints the reason. Use `idh connect` / `idh disconnect` to add or remove entries from the CLI. The device dropdown in the desktop panel provides the same add, remove, and reconnect actions; a panel started with `--no-saved` does not accept additions or removals, so it does not write to the configuration it declared it would ignore.

`connect` first requests `GET /health`. An `idhjd` reply is saved as `device`; `apps` may be empty and the device still counts as online. Otherwise it verifies `/api/stats` and saves a live process as `app`. Use `--force` to save an address that is temporarily offline. A failed probe does not clear a saved kind. Override the config path with `IDH_CONFIG_PATH`, or pass `--no-saved` to ignore saved connections for one command.

```bash
idh devices
idh devices --json
```

`idh --devices` is a compatibility shortcut for `idh devices`. In `devices --json`, `target_id` is the unique id of the currently live App process; AI agents and automation scripts should prefer it. Bundle ID, app name, index, and MCP URL are convenience selectors only.

A one-off address can still be used for a single command without being saved:

```bash
idh devices --endpoint http://192.168.1.20:8088
```

## Call MCP from the CLI

The tool surface has two layers: device connections (`idhjd`) provide per-App management tools — `list_installed_apps`, `read_app_events`, `get_injection_scope`, `set_injection_scope`, `relaunch_app`, and `clear_app_events`; app connections (injected processes) provide in-process analysis tools such as `query_events`, `disassemble`, and `export_events`. On a device connection, unrecognized tool names are forwarded by `idhjd` into the corresponding process Agent. When there is only one online connection, `target` can be omitted:

```bash
idh call list_installed_apps
idh call read_app_events \
  --arguments '{"bundleId":"com.example.app","limit":100}'
idh call <target_id> query_events \
  --arguments '{"category":"digest","limit":3}' --json
```

`read_app_events` reads the continuous per-App archive: `bundleId` selects the App, `after`/`before` are seq pagination cursors, `categories` filters by category, and `limit` is capped at 500 per page. Events are retained separately for each App, up to 20,000 events per App; older events are trimmed first when the cap is exceeded. Archived events remain readable after the target App exits.

Tools that change remote state need explicit confirmation:

```bash
idh call <target_id> set_pause \
  --arguments '{"paused":true}' --allow-mutation
idh call set_injection_scope \
  --arguments '{"add":["com.example.app"],"remove":[]}' --allow-mutation
```

Both the aggregate gateway and the single-app transparent proxy enforce the same check. The transparent proxy adds a required `allow_mutation` field to the schemas of mutating remote tools and, after confirmation, strips that field locally before forwarding. Calling the device `/api/mcp` directly bypasses this layer of protection; the device service has no authentication and must stay on a trusted network.

⚠️ Note: this confirmation gate exists only in `idh call`, the aggregate gateway, and the transparent proxy. When exactly one device connection is online, `idh mcp` enters the **device-session passthrough channel**, which does not perform this check: every `tools/call` (including writes) is forwarded as-is and takes effect directly. See “How `idh mcp` works” below.

## Export events JSON

Automatically page through all events currently retained for an App and export them locally:

```bash
idh export <target_id> --output events.json
idh export <target_id> --category sym --max-blob-bytes 131072 --output aes.json
```

Omit `target_id` when only one connection is online. `idh` pins the seq upper bound returned by the device, fetches the remaining pages, and writes the final JSON atomically through a sibling temporary file. Existing files are not overwritten unless you pass `--force`. Each key/iv/input/output is capped at 64KB by default; pass `--include-dumps` to also write hexdumps.

`idh export` works only for app connections (`export_events` provided by the injected process). If the target is a device connection (`idhjd`), it refuses with an error: although idhjd archives events per App, it currently has no corresponding full-export tool; per-App reads can only page through `read_app_events`.

Exports may contain keys, plaintext, ciphertext, tokens, paths, and request bodies. Treat them as sensitive material when storing or sharing them.

## How `idh mcp` works

An MCP client only needs one configuration:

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

However, `idh mcp` selects a mode based on the currently online connections at startup, and behavior differs significantly by mode:

- **Exactly one device connection (`idhjd`) online**: enters the device-session passthrough channel — stdio messages are forwarded to `idhjd` as-is. ⚠️ This channel has **no write-operation confirmation gate**: mutating tools such as `set_injection_scope`, `relaunch_app`, and `clear_app_events`, as well as calls forwarded into process Agents, take effect directly. Expose this channel only to MCP clients you trust.
- **Exactly one app connection online**: enters the single-app transparent proxy (below), which has the `allow_mutation` confirmation gate.
- **Multiple connections online, all app connections**: enters the aggregate gateway (below), which has the `allow_mutation` confirmation gate.
- **Multiple connections online, including a device connection**: exits with an error; narrow the selection to one connection with `--target` or `--endpoint`.
- **No connections online**: also enters the aggregate gateway with an empty target set, without an error.

When `--target` is supplied, the resolved target selects one of the first two modes: a device connection enters the passthrough channel, and an app connection enters the transparent proxy. `idh mcp --device-session --endpoint <endpoint>` forces the passthrough channel; it requires a single loopback `--endpoint` and cannot be used together with `--target`.

## Aggregate gateway

When multiple app connections are online at the same time, `idh mcp` enters the aggregate gateway and manages every connected App in one session. The gateway exposes a fixed tool set so MCP clients do not cache a dynamic `tools/list` that becomes stale as devices connect and disconnect:

- `idh_list_devices`
- `idh_list_tools`
- `idh_get_tool_schema`
- `idh_call_tool`
- `idh_get_panel_url`
- `idh_list_skills`
- `idh_get_skill`

### AI Agent protocol

`idh` does not parse natural language or decide how a target “should” be analyzed. Natural-language understanding, target selection, and analysis planning belong to the AI Agent. `idh` only supplies live facts, real on-device tool descriptions, parameter schemas, and deterministic routing.

When a user says “analyze xxxx App”, the Agent should follow this protocol:

1. Call `idh_list_devices` for currently live Apps. Do not reuse historical targets or cached indexes.
2. Match the user’s `xxxx` against the returned `app` and `bundle` fields.
3. If there is exactly one clear candidate, keep and use that round’s `target_id`.
4. If several candidates fit, show the App, Bundle ID, and device and ask the user to choose. Do not guess.
5. If there is no candidate, tell the user to launch the target App and confirm IOSDecryptHub is injected.
6. Call `idh_list_tools` and read the real on-device descriptions. Do not invent analysis capabilities.
7. Call `idh_get_tool_schema` for the full schema of the tool you are about to invoke.
8. Call `idh_call_tool` with `target`, `tool_name`, and `tool_arguments`.
9. Read-only work (query, read, disassemble) may be performed autonomously when it serves the user’s goal. Mutating tools require an explicit user request before passing `allow_mutation=true`.
10. For call stacks or branch addresses, check `symbolicate.symbol_source/confidence` first. Prefer `function_start` / `disassemble_function.resolved_start`; do not guess a function head from prologue bytes alone.
11. If xref/string/selector/function scans report `scan.coverage_complete=false`, keep paging through `scan.next_scan_offset` until coverage is complete. Do not claim “no references” before the scan is complete.
12. Full export uses `export_events`. Keep `cursor.snapshot_until_seq` stable across pages and continue through `cursor.next_after_seq` until `cursor.has_more=false`.

Example:

```text
User: analyze recent crypto activity in Example App
Agent → idh_list_devices({})
Agent: pick the unique candidate from app/bundle, get target_id
Agent → idh_list_tools({"target":"<target_id>","query":"crypto"})
Agent → idh_get_tool_schema({"target":"<target_id>","tool_name":"query_events"})
Agent → idh_call_tool({
  "target":"<target_id>",
  "tool_name":"query_events",
  "tool_arguments":{"category":"all","limit":100}
})
```

This toolchain supplies facts and execution capability. Whether to call `query_events` or another tool should be decided by the Agent from the user’s goal and the on-device description/schema, not from keywords or natural-language rules built into `idh`.

If the Agent should choose a live target itself, use the aggregate gateway (`idh mcp` enters it automatically when multiple app connections are online; the passthrough channel used when a single device connection is online does not provide this fixed tool set). The transparent proxy’s target is fixed at process start and is better suited to cases where the user or an upstream system already chose the target.

## Single-app transparent proxy

When you always analyze one App, the transparent proxy exposes remote tools and their full schemas as-is, providing the most direct tool-calling experience:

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

If several devices run the same Bundle ID, use the `target_id` returned by `idh devices --json`, or explicitly specify a unique MCP URL. The transparent proxy requires the target to be connected at startup and exits with an error otherwise.

Local Simulator debugging:

```bash
idh mcp --target 1 --endpoint http://127.0.0.1:8088
```

All logs go to stderr. stdout is strictly reserved for line-delimited JSON-RPC stdio messages.

## Device session (idhjd)

Behind a device connection is `idhjd`’s device-session service. When exactly one device connection is online, `idh mcp` forwards directly into it by default (see “How `idh mcp` works”). It provides per-App management tools:

- `list_installed_apps`: installed apps and a summary of each app’s event archive.
- `read_app_events`: read archived events for the App selected by `bundleId`, paged with `after`/`before`; `limit` is capped at 500 per page.
- `get_injection_scope` / `set_injection_scope`: read/write injection scope (writes use `add`/`remove` lists).
- `relaunch_app` / `clear_app_events`: relaunch a target App / clear that App’s archive (both are writes).
- Unrecognized tool names are forwarded by `idhjd` into the in-process Agent (`query_events`, `disassemble`, and others); forwarded calls must include `bundleId` in their arguments to identify the target process.

```bash
idh connect usb
idh mcp --endpoint usb
idh call list_installed_apps --endpoint usb:<udid>
```

Events are continuously archived on the device by App and do not depend on process survival: after a target App exits, `read_app_events` can still read that App’s archived events.

## Desktop panel

`idh panel` opens the desktop panel locally (bound to `127.0.0.1:8766` by default). The panel selects a device first and then an App. The sidebar sections are “Crypto / System / Network / Keychain / Files / Dump”; “Crypto” is the default. The settings page contains only appearance, injection scope, and display filters. Events are read per App and paged with `after`/`before`.

A few commonly misunderstood points, as implemented today:

- “Pause refresh” only pauses this page’s display. Collection and archiving on the device are unaffected.
- “Clear this page” only removes display records held in memory by this page; it does not delete data on the device.
- The Files and Dump sections use the device proxy to reach an online process’s endpoints, and downloads are relayed through the local panel. When the device is unreachable or the process is offline, the panel shows the real error rather than simulated data.
- The panel currently has no symbol page, diagnostic log page, process detail page, or capture/Hook settings page.

The panel frontend lives in `panel/` (Vue3 + Vite, bundled into a single file by `vite-plugin-singlefile`). After changing the source, run `npm run build`; the generated `src/idh/panel.html` is committed together with the source. The `data-v-*` scope hashes in the artifact depend on both the `@vitejs/plugin-vue` version and the source, so rebuilding after reinstalling dependencies can produce diffs where only hashes changed. Do not commit such diffs when the source did not change.

## Connection status

- `devices` / `connect` probe `GET /health` first, then `/api/stats` when the peer is not recognized as the daemon. Offline addresses show as `offline`; a saved `device` or `app` kind is kept.
- Before routing (`resolve_live_target`), the target is rechecked over HTTP. Offline connections are filtered out.

## Development

```bash
uv sync --extra dev
uv run python -m pytest tests/ -q   # 13 test files, 70 test functions
uv run ruff check src/ tests/
uv run python -m build
```

[MCP_GATEWAY_AGENT_OPTIMIZATION_PLAN.md](docs/MCP_GATEWAY_AGENT_OPTIMIZATION_PLAN.md) is a historical document from the idh 0.2.0 era (2026-07-28). UDP auto-discovery, `idh watch`, and DiscoveryRegistry described there no longer exist in the current source. It is for historical reference only and does not describe the current architecture.

## Self-update

By default, `idh` checks PyPI on startup according to a throttling policy and upgrades itself automatically. Prompts and skills are hot-updated from an independent registry and are not tied to CLI releases.

```bash
idh update                 # manually check and upgrade to the latest PyPI release
idh update --check-only    # check only, do not upgrade
idh update --yes           # upgrade without prompting
idh settings --json        # show auto-update/prompt configuration
idh settings --auto-update off
idh settings --update-interval 3600
idh --no-auto-update ...   # disable auto-update for this run
idh --force-update ...     # force an update check for this run
```

Automatic upgrades detect the installation method (`uv tool` / `pipx` / `pip`) and use the corresponding command. The MCP gateway exposes `idh_list_skills` and `idh_get_skill`. The registry address for prompts and skills is controlled by the `prompt_registry` setting; by default, prompts and skills are pulled from `src/idh/prompts/index.json` in `decrypthub/idh-cli`, checked every 6 hours, and can be updated independently of idh releases.

Environment variables: `IDH_AUTO_UPDATE=0`, `IDH_UPDATE_INTERVAL=...`, `IDH_PROMPT_INTERVAL=...`, `IDH_PROMPT_REGISTRY=...`.

## License

[MIT](./LICENSE)

## Follow

Search **DecryptHub** in WeChat, or scan the QR code below to follow the official account.

<p align="center">
  <img src="./wechat-qr.png" alt="WeChat Official Account DecryptHub" width="168">
</p>

- Telegram: https://t.me/decrypthubteam
- X: https://x.com/decrypthub_

## DecryptHub desktop plugin

Install the official gateway from DecryptHub’s “Plugins” entry and configure the device service address to enable MCP. The package contains only the PC-side CLI and a standard-library launcher and requires Python 3.10+. Device plugins and Host services are still prepared according to their own project documentation.

Maintainers build the component with `python scripts/build_component.py`. The output `dist/idh-<version>-any.zip` contains an API 1 manifest, source revision, and per-file SHA-256 checksums, and can be updated independently through GitHub Releases. `decrypthub-v<version>` tags are used for desktop component distribution, independently of PyPI releases.

## Desktop Agent status and discovery

```bash
idh status --json --endpoint http://127.0.0.1:8088
idh tools --json --endpoint http://127.0.0.1:8088
```

`status --json` returns a read-only snapshot with `schemaVersion: 1` and `checkedAt`, listing service-online facts in `connections` and app/PID/target identifiers in `targets`. An offline address is never reported as an online target. Status queries do not save addresses, inject, start or stop apps, or automatically upgrade the CLI. `tools --json` returns the current target’s real MCP tool descriptions and argument schemas. Check status first, select a unique target from that response, then use the existing `call` command or a persistent MCP connection for analysis; if multiple candidates match, ask the user to choose.

Use `--target <target_id>` to select a target reported by discovery. The existing `--devices`, `devices`, `call`, `export`, and MCP commands remain supported.

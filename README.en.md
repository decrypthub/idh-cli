# idh

[中文](README.md) | **English**

IDH device client, shared application workflows, desktop panel and CLI-owned MCP server. Jailbreak devices expose **idh.device/1**, not MCP. The CLI adapts domain capabilities for models and shares application services with its command line and browser panel.

## Development candidate

CLI1.0.0 requires the complete jailbreak package2.0.0: product contract3, IPC3, device API1, settings schema2, minimum iOS15. The CLI 1.0.0 is published to PyPI (APT is not yet published). Old IDH protocol/schema fallback is intentionally unsupported. Independent TrollStore App-MCP support is a separate product path, not a jailbreak downgrade.

The device owns configuration, injection scope, process identities and raw records. Manager uses the same service locally without a PC. Future native UI/AI clients can reuse that capability boundary; they are not implemented in this task.

## Use

Install the checkout in an isolated virtual environment. Use that environment's `idh`, not an older global installation.

```text
idh connect usb
idh connect usb:<UDID>
idh connect <HOST>:8088
idh devices --json
idh panel
idh tools --target <CONNECTION_ID> --json
idh call <CONNECTION_ID> get_injection_scope --json
idh mcp --target <CONNECTION_ID>
idh export <CONNECTION_ID> --bundle-id <BUNDLE_ID> --output <OUTPUT_JSON>
```

USB is preferred. LAN requires an explicit Manager setting and trusts the local network; the service has no additional Bearer/account authentication and must not be exposed publicly. Browser Origin checks are not authentication. The CLI prints the browser panel URL; a phone connection address is not that browser URL.

## MCP workflows

The stable CLI tool directory contains `idh_list_processes`, `idh_list_capabilities`, `idh_call_operation`, `idh_process_snapshot`, and `idh_export_events`. Discover actual current operation schemas with `detail=full`; bind process operations to the observed bundle and generation. Mutations require explicit confirmation. There is no hidden direct-tool fallback to the old jailbreak MCP service.

Panel, CLI and MCP share bounded fixed-sequence archive traversal, cancellation, errors and atomic local-file publication. A retention-limited archive is not complete historical data outside that window. List pause, presentation filters, clearing the view, capture policy and actual archive deletion have distinct meanings. File/symbol/Dump capabilities are not replaced with event export.

## Development

See `docs/ARCHITECTURE_DECOUPLING_2026-11-28.md` and `contracts/idh-device-v1.json`. Run source-scoped Python tests with `PYTHONPATH=src`, and panel tests/build from `panel`. The panel package step writes and reopens the actual bundled panel with one device-context marker. Host fixtures do not establish physical-device acceptance.

Use `--no-auto-update` during candidate verification. By default it does not publish a Release/APT/PyPI version, push main or modify global installations; external releases require explicit user authorization.

## Current formats only

Jailbreak connection IDs use `http://HOST:8088/api/device`; add a current device with `idh connect http://HOST:8088`. Old jailbreak MCP IDs, parameter aliases, unowned display preferences and artifact-ledger formats are not converted or downgraded. The PC ledger accepts schema2 only. Offline rollback evidence is not a runtime compatibility path.

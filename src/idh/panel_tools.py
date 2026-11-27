"""Read original process tools through the existing idhjd MCP contract.

The browser never chooses an MCP tool or forwards arbitrary arguments. Every live
read is fenced by the selected bundle/process generation and checked again before
returning. This is a non-atomic read, not a configuration write transaction.
"""
from __future__ import annotations

import json
from collections.abc import Callable, Mapping
from datetime import datetime, timezone
from typing import Any

from .models import AppEndpoint

DIAG_BOARDS = frozenset({"all", "general", "crypto", "file", "sys", "dump"})
_READ_TOOLS = frozenset({"get_process_identity", "get_stats", "get_diag", "get_app_capture_settings",
                         "get_noise_config", "get_spoof", "get_config"})


class AdvancedToolError(Exception):
    def __init__(self, error: str, status: int = 502, detail: Any = None):
        super().__init__(error)
        self.error, self.status, self.detail = error, status, detail


def _failed(error: str, detail: Any = None) -> AdvancedToolError:
    status = {"not_online": 404, "stale_generation": 409, "pid_reused": 409,
              "multiple_processes": 409, "ambiguous_process": 409, "process_generation_required": 409,
              "invalid_arguments": 400, "too_large": 413, "unknown_tool": 501}.get(error, 502)
    return AdvancedToolError(error, status, detail)


def _flag(value: Any) -> bool:
    # The deployed daemon boxes its C expression as JSON 0/1, while Agent MCP
    # results use actual booleans. Do not accept truthy strings such as "false".
    if type(value) not in (bool, int) or value not in (False, True, 0, 1):
        raise AdvancedToolError("invalid_mcp_error_flag")
    return bool(value)


def _tool_payload(result: Any, warnings: set[str]) -> dict[str, Any]:
    if not isinstance(result, dict):
        raise AdvancedToolError("invalid_mcp_result")
    failed = _flag(result.get("isError", False))
    payload = result.get("structuredContent")
    # Current idhjd forwards an Agent *MCP result* as structuredContent, then
    # incorrectly derives the outer isError from its absent `ok` member. Only
    # unwrap this exact, witnessed envelope; an ordinary error stays an error.
    if (isinstance(payload, dict) and isinstance(payload.get("content"), list)
            and "isError" in payload and set(payload) <= {"content", "structuredContent", "isError"}):
        if failed:
            warnings.add("legacy_forwarded_mcp_envelope")
        result = payload
        failed = _flag(result["isError"])
        payload = result.get("structuredContent")
    if failed:
        error = payload.get("error") if isinstance(payload, dict) else None
        raise _failed(error if isinstance(error, str) else "process_tool_failed", result.get("content"))
    if not isinstance(payload, dict):
        raise AdvancedToolError("invalid_mcp_payload")
    if isinstance(payload.get("error"), str):
        raise _failed(payload["error"], payload)
    if payload.get("ok") is False:
        raise AdvancedToolError("process_tool_failed", detail=payload)
    return payload


def read_advanced(endpoint: AppEndpoint, bundle: str, section: str,
                  query: Mapping[str, list[str]], requester: Callable[..., tuple[int, object]]) -> dict[str, Any]:
    if section not in {"process", "diagnostics", "settings"}:
        raise AdvancedToolError("unknown_process_surface", 404)
    allowed = {"processGeneration", "board"} if section == "diagnostics" else {"processGeneration"}
    if set(query) - allowed:
        raise AdvancedToolError("unexpected_query", 400)
    if any(len(values) != 1 for values in query.values()):
        raise AdvancedToolError("ambiguous_query", 400)
    requested_generation = query.get("processGeneration", [None])[0]
    if requested_generation is not None and (not requested_generation or len(requested_generation) > 128):
        raise AdvancedToolError("invalid_process_generation", 400)
    board = query.get("board", ["all"])[0]
    if section == "diagnostics" and board not in DIAG_BOARDS:
        raise AdvancedToolError("invalid_diagnostic_board", 400)
    warnings: set[str] = set()
    request_id = 0

    def invoke(name: str, arguments: dict[str, Any]) -> dict[str, Any]:
        nonlocal request_id
        assert name in _READ_TOOLS
        request_id += 1
        request = {"jsonrpc": "2.0", "id": request_id, "method": "tools/call",
                   "params": {"name": name, "arguments": arguments}}
        status, response = requester(endpoint, "/api/mcp", body=json.dumps(request).encode("utf-8"))
        if status != 200:
            raise AdvancedToolError("process_transport_failed", detail={"httpStatus": status})
        if not isinstance(response, dict) or response.get("id") != request_id or response.get("jsonrpc") != "2.0":
            raise AdvancedToolError("invalid_mcp_response")
        if "error" in response:
            raise AdvancedToolError("process_mcp_failed", detail=response["error"])
        return _tool_payload(response.get("result"), warnings)

    identity = invoke("get_process_identity", {"bundleId": bundle,
                       **({"processGeneration": requested_generation} if requested_generation is not None else {})})
    generation, pid = identity.get("processGeneration"), identity.get("pid")
    if (identity.get("ok") is not True or identity.get("bundleId") != bundle
            or not isinstance(generation, str) or not generation or type(pid) is not int or pid <= 0):
        raise AdvancedToolError("invalid_process_identity")
    if requested_generation is not None and generation != requested_generation:
        raise AdvancedToolError("process_changed", 409)
    arguments = {"bundleId": bundle, "processGeneration": generation}
    source = {"deviceId": endpoint.mcp_url, "address": endpoint.base_url, "bundleId": bundle,
              "processGeneration": generation, "pid": pid, "agentBuild": identity.get("agentBuild")}

    if section == "process":
        payload = invoke("get_stats", arguments)
        process = payload.get("process")
        if not isinstance(process, dict) or process.get("bundleId") != bundle or process.get("pid") != pid:
            raise AdvancedToolError("process_changed", 409)
    elif section == "diagnostics":
        payload = invoke("get_diag", {**arguments, **({"board": board} if board != "all" else {})})
        if not isinstance(payload.get("diag"), str) or payload.get("board") != board:
            raise AdvancedToolError("invalid_diagnostic_response")
    else:
        # Preserve complete, actual native documents (including unknown fields)
        # instead of rebuilding them from a few UI controls and silently dropping
        # original noise/spoof or retention configuration.
        capture = invoke("get_app_capture_settings", {"bundleId": bundle})
        if capture.get("bundleId") != bundle:
            raise AdvancedToolError("capture_target_mismatch", 409)
        stats = invoke("get_stats", arguments)
        process = stats.get("process")
        if not isinstance(process, dict) or process.get("bundleId") != bundle or process.get("pid") != pid:
            raise AdvancedToolError("process_changed", 409)
        if not isinstance(stats.get("capture"), dict):
            raise AdvancedToolError("invalid_capture_snapshot")
        payload = {"captureSettings": capture, "runtimeCapture": stats["capture"],
                   "noise": {key: invoke("get_noise_config", {**arguments, "board": key}) for key in ("crypto", "sys")},
                   "spoof": invoke("get_spoof", arguments), "logging": invoke("get_config", arguments)}

    after = invoke("get_process_identity", arguments)
    if (after.get("ok") is not True or after.get("processGeneration") != generation
            or after.get("pid") != pid or after.get("bundleId") != bundle):
        raise AdvancedToolError("process_changed", 409)
    return {"ok": True, "source": source, "data": payload, "warnings": sorted(warnings),
            "atomic": False, "processGenerationVerified": True,
            "readAt": datetime.now(timezone.utc).isoformat()}

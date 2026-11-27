"""Fenced process reads and the explicit non-persistent WebKit task.

The browser never chooses an MCP tool or forwards arbitrary arguments. Every live
read is fenced by the selected bundle/process generation and checked again before
returning. Reads are non-atomic. WebKit task writes require an explicitly observed process generation and do not save App settings.
"""
from __future__ import annotations

import json
import re
from collections.abc import Callable, Mapping
from datetime import datetime, timezone
from typing import Any

from .models import AppEndpoint

DIAG_BOARDS = frozenset({"all", "general", "crypto", "file", "sys", "dump"})
_PROCESS_TOOLS = frozenset({"get_process_identity", "get_stats", "get_diag", "get_app_settings", "get_webkit_probe", "set_webkit_probe"})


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
    if type(value) is not bool:
        raise AdvancedToolError("invalid_mcp_error_flag")
    return value


def _tool_payload(result: Any) -> dict[str, Any]:
    if not isinstance(result, dict):
        raise AdvancedToolError("invalid_mcp_result")
    failed = _flag(result.get("isError"))
    payload = result.get("structuredContent")
    if not isinstance(result.get("content"), list) or not isinstance(payload, dict):
        raise AdvancedToolError("invalid_mcp_payload")
    if failed:
        error = payload.get("error")
        if not isinstance(error, str) or not error:
            raise AdvancedToolError("invalid_mcp_error_payload")
        raise _failed(error, payload)
    return payload


def _operate_advanced(endpoint: AppEndpoint, bundle: str, section: str,
                  query: Mapping[str, list[str]], requester: Callable[..., tuple[int, object]],
                  changes: dict[str, Any] | None = None) -> dict[str, Any]:
    if section not in {"process", "diagnostics", "settings", "webkit-probe"}:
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
    if changes is not None:
        if section != "webkit-probe" or requested_generation is None:
            raise AdvancedToolError("process_generation_required", 409)
        _validate_probe_config(changes)
    request_id = 0

    def invoke(name: str, arguments: dict[str, Any]) -> dict[str, Any]:
        nonlocal request_id
        assert name in _PROCESS_TOOLS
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
        return _tool_payload(response.get("result"))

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
    elif section == "webkit-probe":
        payload = invoke("get_webkit_probe", arguments) if changes is None else invoke("set_webkit_probe", {**arguments, "process_generation": generation, **changes})
        _validate_probe_config({k: payload.get(k) for k in ("enabled", "redact", "allow", "deny")}, response=True)
        if payload.get("taskScope") != "process" or payload.get("persisted") is not False:
            raise AdvancedToolError("invalid_probe_response")
    else:
        payload = invoke("get_app_settings", {"bundleId": bundle})
        if payload.get("bundleId") != bundle:
            raise AdvancedToolError("app_settings_target_mismatch", 409)
        if not isinstance(payload.get("settings"), dict) or payload["settings"].get("schemaVersion") != 2:
            raise AdvancedToolError("invalid_app_settings_snapshot")

    after = invoke("get_process_identity", arguments)
    if (after.get("ok") is not True or after.get("processGeneration") != generation
            or after.get("pid") != pid or after.get("bundleId") != bundle):
        raise AdvancedToolError("process_changed", 409)
    return {"ok": True, "source": source, "data": payload,
            "atomic": False, "processGenerationVerified": True,
            "readAt": datetime.now(timezone.utc).isoformat()}


def _validate_probe_config(value: dict[str, Any], *, response: bool = False) -> None:
    def fail(): raise AdvancedToolError("invalid_probe_response" if response else "invalid_probe_config", 502 if response else 400)
    if set(value) != {"enabled", "redact", "allow", "deny"} or any(type(value[k]) is not bool for k in ("enabled", "redact")): fail()
    for key in ("allow", "deny"):
        items=value[key]
        if not isinstance(items,list) or len(items)>16 or any(not isinstance(v,str) or not re.fullmatch(r"[A-Za-z0-9.*_-]{1,253}",v) for v in items): fail()
        if len({v.lower() for v in items})!=len(items): fail()


def read_advanced(endpoint: AppEndpoint, bundle: str, section: str,
                  query: Mapping[str, list[str]], requester: Callable[..., tuple[int, object]]) -> dict[str, Any]:
    return _operate_advanced(endpoint,bundle,section,query,requester)


def write_webkit_probe(endpoint: AppEndpoint,bundle: str,generation: str,
                       changes: dict[str,Any],requester: Callable[...,tuple[int,object]]) -> dict[str,Any]:
    if not isinstance(generation,str) or not generation or len(generation)>128: raise AdvancedToolError("invalid_process_generation",400)
    return _operate_advanced(endpoint,bundle,"webkit-probe",{"processGeneration":[generation]},requester,changes)

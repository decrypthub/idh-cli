"""Fenced process reads and the explicit non-persistent WebKit task.

The browser never chooses an MCP tool or forwards arbitrary arguments. Every live
read is fenced by the selected bundle/process generation and checked again before
returning. Reads are non-atomic. WebKit task writes require an explicitly observed process generation and do not save App settings.
"""
from __future__ import annotations

import re
from collections.abc import Callable, Mapping
from typing import Any

from .models import AppEndpoint
from .device_api import DeviceClient, DeviceError
from .application import ApplicationService

DIAG_BOARDS = frozenset({"all", "general", "crypto", "file", "sys", "dump"})


class AdvancedToolError(Exception):
    def __init__(self, error: str, status: int = 502, detail: Any = None):
        super().__init__(error)
        self.error, self.status, self.detail = error, status, detail


def _failed(error: str, detail: Any = None) -> AdvancedToolError:
    status = {"not_online": 404, "stale_generation": 409, "pid_reused": 409,
              "multiple_processes": 409, "ambiguous_process": 409, "process_generation_required": 409,
              "invalid_arguments": 400, "too_large": 413, "unknown_tool": 501}.get(error, 502)
    return AdvancedToolError(error, status, detail)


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
    app = ApplicationService(DeviceClient(endpoint, requester=requester))
    try:
        result = app.process_snapshot(bundle, section, generation=requested_generation,
                                      board=board, changes=changes)
    except DeviceError as error:
        raise AdvancedToolError(error.code, error.status, error.details) from error
    if section == "webkit-probe":
        _validate_probe_config({k: result["data"].get(k) for k in ("enabled", "redact", "allow", "deny")}, response=True)
    return result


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

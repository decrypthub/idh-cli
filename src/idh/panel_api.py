"""Panel HTTP route/status projection over the reusable application use cases."""
from __future__ import annotations

import re
from urllib.parse import parse_qs, urlsplit

from .application import ApplicationService
from .device_api import DeviceError, read_json_bytes


class PanelAPI:
    def __init__(self, application: ApplicationService):
        self.application = application

    def request_json(self, path: str, *, body: bytes | None = None) -> tuple[int, object]:
        """The panel's REST facade over the same domain operations used by CLI/MCP."""
        target = urlsplit(path)
        query = parse_qs(target.query, keep_blank_values=True)
        try:
            args = read_json_bytes(body) if body is not None else {}
            if not isinstance(args, dict):
                raise DeviceError("invalid_arguments", status=400)
            operation = None
            if target.path == "/api/apps" and body is None:
                operation = "list_installed_apps"
            elif target.path == "/api/injection-scope":
                operation = "get_injection_scope" if body is None else "set_injection_scope"
            elif target.path == "/api/session-settings":
                operation = "get_session_settings" if body is None else "set_session_settings"
            elif target.path == "/api/device-profile" and body is None:
                operation = "generate_device_profile"
            elif target.path in {"/api/apps/relaunch", "/api/apps/stop", "/api/apps/clear"} and body is not None:
                operation = {"/api/apps/relaunch": "relaunch_app", "/api/apps/stop": "stop_app",
                             "/api/apps/clear": "clear_app_events"}[target.path]
            else:
                matched = re.fullmatch(r"/api/apps/([A-Za-z0-9][A-Za-z0-9._-]{0,254})/(settings|events)", target.path)
                if matched:
                    bundle, section = matched.groups()
                    if section == "settings":
                        operation = "get_app_settings" if body is None else "set_app_settings"
                        if "bundleId" in args and args["bundleId"] != bundle:
                            raise DeviceError("device_identity_mismatch", status=409)
                        args["bundleId"] = bundle
                    elif body is None:
                        operation = "read_app_events"
                        if set(query) - {"after", "before", "limit", "categories"} or any(len(v) != 1 for v in query.values()):
                            raise DeviceError("invalid_query", status=400)
                        args = {"bundle_id": bundle}
                        for key in ("after", "before", "limit"):
                            if key in query:
                                args[key] = int(query[key][0])
                        if "categories" in query:
                            args["categories"] = [int(v) for v in query["categories"][0].split(",")]
            if operation is None:
                # Resource adapters have their own explicit routes; no unknown
                # panel URL is allowed to fall through to the device daemon.
                raise DeviceError("unknown_panel_route", status=404)
            return 200, self.application.invoke(operation, args, allow_mutation=body is not None)
        except (ValueError, UnicodeError) as error:
            return 400, {"ok": False, "error": "invalid_arguments", "message": str(error)}
        except DeviceError as error:
            # Conflict details include the authoritative current snapshot. Preserve it
            # for the panel's draft-merge UI, while the top-level error stays a code.
            details = error.details if isinstance(error.details, dict) else {}
            return error.status, {**details, "ok": False, "error": error.code, "message": error.message,
                                  **({"detail": error.details} if error.details is not None else {})}


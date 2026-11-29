"""PC-only connection labels and proven USB ownership. Not device authentication."""
from __future__ import annotations
import hashlib
import re
import unicodedata
from .models import AppEndpoint


def connection_label(value: object) -> str:
    if not isinstance(value, str):
        raise ValueError("invalid_connection_label")
    text = value.strip()
    if len(text) > 64 or any(unicodedata.category(c).startswith("C") for c in value):
        raise ValueError("invalid_connection_label")
    return text


def panel_device_record(item: AppEndpoint, selected: str) -> dict:
    usb = item.properties.get("usb_udid", "")
    known_usb = (item.properties.get("transport") == "usb" and isinstance(usb, str)
                 and re.fullmatch(r"[A-Za-z0-9-]{8,80}", usb) is not None)
    physical_key = "usb:" + hashlib.sha256(usb.casefold().encode()).hexdigest() if known_usb else None
    name = connection_label(item.properties.get("display_name", ""))
    return {
        "id": item.connection_id, "connectionId": item.connection_id,
        "address": item.base_url, "deviceApi": item.device_url if item.kind == "device" else None,
        "kind": item.kind,
        "transport": item.properties.get("transport"),
        "online": item.properties.get("status") == "online", "selected": item.connection_id == selected,
        "connectionName": name,
        "displayName": name or ("USB 手机 · " + usb[-6:] if known_usb else item.base_url.removeprefix("http://")),
        "identitySource": "usb" if known_usb else "connection",
        "identityHint": "USB 标识 · " + usb[-6:] if known_usb else "仅识别连接，未确认物理设备",
        "preferenceKey": physical_key or item.connection_id,
    }

"""The sole supported current jailbreak product contract; never downgrade/guess."""
from __future__ import annotations
from typing import Any

DEVICE_PRODUCT_CONTRACT = {
    "contractVersion": 2, "settingsSchemaVersion": 2, "ipcProtocol": 2,
    "minimumOSVersion": "15.0", "productVersion": "1.29.2",
}

def device_contract_matches(value: Any) -> bool:
    return (isinstance(value, dict) and set(value) == set(DEVICE_PRODUCT_CONTRACT)
            and all(type(value[key]) is type(expected) and value[key] == expected
                    for key, expected in DEVICE_PRODUCT_CONTRACT.items()))

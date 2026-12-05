"""Diagnostics: connection state and the added lists – without token, address or the entries themselves."""

from __future__ import annotations

from typing import Any

from homeassistant.components.diagnostics import async_redact_data
from homeassistant.core import HomeAssistant

from .const import CONF_TOKEN, CONF_URL
from .coordinator import ShoppingConfigEntry

TO_REDACT = {CONF_TOKEN, CONF_URL, "unique_id", "title"}


async def async_get_config_entry_diagnostics(hass: HomeAssistant, entry: ShoppingConfigEntry) -> dict[str, Any]:
    """What helps to find a problem: is the event stream connected, which lists, how many entries."""
    coordinator = entry.runtime_data
    return {
        "entry": async_redact_data(entry.as_dict(), TO_REDACT),
        "event_stream_connected": coordinator.connected,
        "last_update_success": coordinator.last_update_success,
        "lists": [
            {
                "list_id": list_id,
                "type": data["type"],
                "archived": data.get("archived", False),
                "main_list": data.get("isMain", False),
                "items": len(data["items"]),
                "open_items": sum(1 for i in data["items"] if not i["checked"]),
            }
            if (data := coordinator.data.get(list_id))
            else {"list_id": list_id, "missing": True}
            for list_id in coordinator.chosen()
        ],
    }

"""Repairs: a list deleted in Shopping can be removed from Home Assistant with one click."""

from __future__ import annotations

from homeassistant.components.repairs import ConfirmRepairFlow, RepairsFlow, RepairsFlowResult
from homeassistant.core import HomeAssistant


class RemoveDeletedListFlow(ConfirmRepairFlow):
    """Confirm, then remove the list (its to-do entity, sensor and device go with it)."""

    def __init__(self, entry_id: str, subentry_id: str) -> None:
        super().__init__()
        self.entry_id = entry_id
        self.subentry_id = subentry_id

    async def async_step_confirm(self, user_input: dict[str, str] | None = None) -> RepairsFlowResult:
        if user_input is not None:
            entry = self.hass.config_entries.async_get_entry(self.entry_id)
            if entry and self.subentry_id in entry.subentries:
                self.hass.config_entries.async_remove_subentry(entry, self.subentry_id)
            return self.async_create_entry(data={})
        return await super().async_step_confirm(user_input)


async def async_create_fix_flow(
    hass: HomeAssistant, issue_id: str, data: dict[str, str | int | float | None] | None
) -> RepairsFlow:
    """The only fixable issue: a deleted list."""
    assert data is not None
    return RemoveDeletedListFlow(str(data["entry_id"]), str(data["subentry_id"]))

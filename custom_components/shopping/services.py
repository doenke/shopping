"""Actions: add items as text, apply templates, clear bought items."""

from __future__ import annotations

from collections.abc import Awaitable, Callable, Mapping
from typing import Any

try:  # Home Assistant 2026.x validates with probatio, older versions with voluptuous.
    import probatio as vol
except ImportError:  # pragma: no cover
    import voluptuous as vol  # type: ignore[no-redef]

from homeassistant.config_entries import ConfigEntryState
from homeassistant.core import HomeAssistant, ServiceCall, ServiceResponse, SupportsResponse
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError
import homeassistant.helpers.config_validation as cv

from .api import ShoppingClient, ShoppingError
from .const import (
    ATTR_CONFIG_ENTRY,
    ATTR_INCLUDE_OPTIONAL,
    ATTR_ITEMS,
    ATTR_LIST,
    ATTR_TEMPLATE,
    DOMAIN,
)
from .coordinator import ShoppingConfigEntry, ShoppingCoordinator

BASE: dict[Any, Any] = {vol.Optional(ATTR_CONFIG_ENTRY): cv.string, vol.Optional(ATTR_LIST, default="default"): cv.string}


def _coordinator(hass: HomeAssistant, call: ServiceCall) -> ShoppingCoordinator:
    """The account to act on: given explicitly, or the only one there is."""
    entries: list[ShoppingConfigEntry] = [e for e in hass.config_entries.async_entries(DOMAIN) if e.state is ConfigEntryState.LOADED]
    if entry_id := call.data.get(ATTR_CONFIG_ENTRY):
        entries = [e for e in entries if e.entry_id == entry_id]
    if len(entries) != 1:
        raise ServiceValidationError(translation_domain=DOMAIN, translation_key="account_required")
    return entries[0].runtime_data


Action = Callable[[ShoppingClient, Mapping[str, Any]], Awaitable[dict[str, Any]]]


def async_setup_services(hass: HomeAssistant) -> None:
    """Register add_items, apply_template and clear_checked."""

    async def run(call: ServiceCall, fn: Action) -> ServiceResponse:
        coordinator = _coordinator(hass, call)
        try:
            result = await fn(coordinator.client, call.data)
        except ShoppingError as err:
            raise HomeAssistantError(
                translation_domain=DOMAIN, translation_key="request_failed", translation_placeholders={"error": str(err)}
            ) from err
        await coordinator.async_request_refresh()
        return result if call.return_response else None

    async def add_items(call: ServiceCall) -> ServiceResponse:
        return await run(call, lambda c, d: c.add(d[ATTR_LIST], text="; ".join(d[ATTR_ITEMS])))

    async def apply_template(call: ServiceCall) -> ServiceResponse:
        return await run(call, lambda c, d: c.apply_template(d[ATTR_LIST], d[ATTR_TEMPLATE], d[ATTR_INCLUDE_OPTIONAL]))

    async def clear_checked(call: ServiceCall) -> ServiceResponse:
        return await run(call, lambda c, d: c.clear_checked(d[ATTR_LIST]))

    optional = SupportsResponse.OPTIONAL
    hass.services.async_register(
        DOMAIN, "add_items", add_items, vol.Schema({**BASE, vol.Required(ATTR_ITEMS): vol.All(cv.ensure_list, [cv.string])}), optional
    )
    hass.services.async_register(
        DOMAIN,
        "apply_template",
        apply_template,
        vol.Schema({**BASE, vol.Required(ATTR_TEMPLATE): cv.string, vol.Optional(ATTR_INCLUDE_OPTIONAL, default=False): cv.boolean}),
        optional,
    )
    hass.services.async_register(DOMAIN, "clear_checked", clear_checked, vol.Schema(BASE), optional)

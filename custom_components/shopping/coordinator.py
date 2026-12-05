"""Keeps the lists of one Shopping account up to date – pushed via server-sent events."""

from __future__ import annotations

import asyncio
from datetime import timedelta
import logging

from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import ConfigEntryAuthFailed
from homeassistant.helpers import issue_registry as ir
from homeassistant.helpers.debounce import Debouncer
from homeassistant.helpers.update_coordinator import DataUpdateCoordinator, UpdateFailed

from .api import ShoppingAuthError, ShoppingClient, ShoppingError, ShoppingList
from .const import CONF_LIST_ID, DOMAIN, SUBENTRY_LIST

_LOGGER = logging.getLogger(__name__)

type ShoppingConfigEntry = ConfigEntry[ShoppingCoordinator]

# Push keeps things current; polling is only the safety net.
FALLBACK_INTERVAL = timedelta(minutes=15)
RECONNECT_DELAYS = (2, 5, 10, 30, 60)


def deleted_issue_id(subentry_id: str) -> str:
    """Repair issue for a list that was deleted in Shopping."""
    return f"list_deleted_{subentry_id}"


class ShoppingCoordinator(DataUpdateCoordinator[dict[str, ShoppingList]]):
    """Data: list id -> list (with items)."""

    config_entry: ShoppingConfigEntry

    def __init__(self, hass: HomeAssistant, entry: ShoppingConfigEntry, client: ShoppingClient) -> None:
        super().__init__(
            hass,
            _LOGGER,
            config_entry=entry,
            name=DOMAIN,
            update_interval=FALLBACK_INTERVAL,
            # Several events in a row (e.g. a whole recipe) lead to one refresh.
            request_refresh_debouncer=Debouncer(hass, _LOGGER, cooldown=0.3, immediate=False),
        )
        self.client = client
        self.connected = False

    def chosen(self) -> dict[str, str]:
        """The lists added to Home Assistant: list id -> subentry id."""
        return {
            s.data[CONF_LIST_ID]: s.subentry_id for s in self.config_entry.subentries.values() if s.subentry_type == SUBENTRY_LIST
        }

    async def _async_update_data(self) -> dict[str, ShoppingList]:
        """Only the lists that were added; a list deleted in the app becomes unavailable (and a repair issue)."""
        try:
            # Archived lists too: they still exist and keep their entities.
            lists = await self.client.lists(archived=True)
            chosen = self.chosen()
            wanted = [l for l in lists if l["id"] in chosen]
            details = await asyncio.gather(*(self.client.get_list(l["id"]) for l in wanted))
        except ShoppingAuthError as err:
            raise ConfigEntryAuthFailed(translation_domain=DOMAIN, translation_key="auth_failed") from err
        except ShoppingError as err:
            raise UpdateFailed(translation_domain=DOMAIN, translation_key="update_failed", translation_placeholders={"error": str(err)}) from err
        self._sync_titles(details)
        self._sync_issues({l["id"] for l in lists})
        return {d["id"]: d for d in details}

    def _sync_titles(self, details: list[ShoppingList]) -> None:
        """A list renamed in the app is renamed here too."""
        chosen = self.chosen()
        for d in details:
            subentry = self.config_entry.subentries.get(chosen.get(d["id"], ""))
            if subentry and subentry.title != d["name"]:
                self.hass.config_entries.async_update_subentry(self.config_entry, subentry, title=d["name"])

    def _sync_issues(self, existing: set[str]) -> None:
        """A deleted list gets a repair issue (fix: remove it from Home Assistant); it goes away when the list is back."""
        for list_id, subentry_id in self.chosen().items():
            issue_id = deleted_issue_id(subentry_id)
            if list_id in existing:
                ir.async_delete_issue(self.hass, DOMAIN, issue_id)
                continue
            ir.async_create_issue(
                self.hass,
                DOMAIN,
                issue_id,
                is_fixable=True,
                is_persistent=False,
                severity=ir.IssueSeverity.WARNING,
                translation_key="list_deleted",
                translation_placeholders={"name": self.config_entry.subentries[subentry_id].title},
                data={"entry_id": self.config_entry.entry_id, "subentry_id": subentry_id},
            )

    async def listen(self) -> None:
        """Follows the event stream until the token is rejected; reconnects with backoff."""
        attempt = 0
        while True:
            try:
                async for event, _data in self.client.events():
                    if event == "ready":
                        attempt = 0
                        self.connected = True
                    await self.async_request_refresh()
            except ShoppingAuthError:
                _LOGGER.warning("Shopping rejects the API token, asking for a new one")
                self.connected = False
                self.config_entry.async_start_reauth(self.hass)
                return
            except ShoppingError as err:
                _LOGGER.debug("Event stream interrupted: %s", err)
            self.connected = False
            await asyncio.sleep(RECONNECT_DELAYS[min(attempt, len(RECONNECT_DELAYS) - 1)])
            attempt += 1
            # Catch up on everything missed while disconnected.
            await self.async_request_refresh()

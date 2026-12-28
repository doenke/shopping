"""Error paths, reconfigure, repairs, diagnostics and the event stream – the quality scale's checks."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from typing import Any
from unittest.mock import patch

import aiohttp
import pytest

from homeassistant.components.repairs import repairs_flow_manager
from homeassistant.components.todo import TodoItem
from homeassistant.config_entries import ConfigEntryState
from homeassistant.core import HomeAssistant
from homeassistant.data_entry_flow import FlowResultType
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError
from homeassistant.helpers import entity_registry as er, issue_registry as ir
from homeassistant.setup import async_setup_component
from pytest_homeassistant_custom_component.common import MockConfigEntry
from pytest_homeassistant_custom_component.test_util.aiohttp import AiohttpClientMocker

from custom_components.shopping import coordinator as coordinator_module
from custom_components.shopping.api import ShoppingAuthError, ShoppingClient, ShoppingError
from custom_components.shopping.const import CONF_LIST_ID, CONF_TOKEN, CONF_URL, DOMAIN, SUBENTRY_LIST
from custom_components.shopping.coordinator import deleted_issue_id
from custom_components.shopping.diagnostics import async_get_config_entry_diagnostics

from conftest import ShoppingServer
from test_integration import get_items, list_id, setup, wait_for

DEAD_URL = "http://127.0.0.1:1"


def other_user(shopping: ShoppingServer, name: str = "Bert") -> ShoppingServer:
    """A second Shopping account on the same server."""
    other = ShoppingServer(shopping.url)
    other.request("POST", "/auth/dev", {"name": name})
    return other


async def find(hass: HomeAssistant, entity_id: str, name: str) -> dict[str, Any]:
    """An item of a to-do list, once the change has arrived."""
    for _ in range(100):
        if hit := next((i for i in await get_items(hass, entity_id) if i["summary"] == name), None):
            return hit
        await asyncio.sleep(0.05)
    raise AssertionError(f"{name} not found")


def todo_entity(hass: HomeAssistant, entity_id: str) -> Any:
    return hass.data["todo"].get_entity(entity_id)


async def test_reconfigure(hass: HomeAssistant, shopping: ShoppingServer) -> None:
    entry = await setup(hass, shopping)
    result = await entry.start_reconfigure_flow(hass)
    assert result["type"] is FlowResultType.FORM
    assert result["step_id"] == "reconfigure"

    bad = await hass.config_entries.flow.async_configure(result["flow_id"], {CONF_URL: shopping.url, CONF_TOKEN: "shp_falsch"})
    assert bad["errors"] == {"base": "invalid_auth"}
    down = await hass.config_entries.flow.async_configure(result["flow_id"], {CONF_URL: DEAD_URL, CONF_TOKEN: "shp_x"})
    assert down["errors"] == {"base": "cannot_connect"}
    wrong = await hass.config_entries.flow.async_configure(result["flow_id"], {CONF_URL: shopping.url, CONF_TOKEN: other_user(shopping).new_token()})
    assert wrong["reason"] == "wrong_account"

    result = await entry.start_reconfigure_flow(hass)
    token = shopping.new_token()
    done = await hass.config_entries.flow.async_configure(result["flow_id"], {CONF_URL: f" {shopping.url}/ ", CONF_TOKEN: f" {token} "})
    assert done["reason"] == "reconfigure_successful"
    await hass.async_block_till_done()
    assert entry.data == {CONF_URL: shopping.url, CONF_TOKEN: token}
    assert entry.state is ConfigEntryState.LOADED
    assert await hass.config_entries.async_unload(entry.entry_id)


async def test_reauth_errors(hass: HomeAssistant, shopping: ShoppingServer) -> None:
    entry = await setup(hass, shopping)
    result = await entry.start_reauth_flow(hass)
    bad = await hass.config_entries.flow.async_configure(result["flow_id"], {CONF_TOKEN: "shp_falsch"})
    assert bad["errors"] == {"base": "invalid_auth"}
    wrong = await hass.config_entries.flow.async_configure(result["flow_id"], {CONF_TOKEN: other_user(shopping).new_token()})
    assert wrong["reason"] == "wrong_account"
    assert await hass.config_entries.async_unload(entry.entry_id)


async def test_same_account_only_once(hass: HomeAssistant, shopping: ShoppingServer) -> None:
    entry = await setup(hass, shopping)
    result = await hass.config_entries.flow.async_init(DOMAIN, context={"source": "user"})
    again = await hass.config_entries.flow.async_configure(result["flow_id"], {CONF_URL: shopping.url, CONF_TOKEN: shopping.new_token()})
    assert again["reason"] == "already_configured"
    assert await hass.config_entries.async_unload(entry.entry_id)


async def test_server_down(hass: HomeAssistant, shopping: ShoppingServer) -> None:
    """Not reachable at start: set up again later; adding a list says why it cannot."""
    entry = MockConfigEntry(domain=DOMAIN, version=2, unique_id=f"{DEAD_URL}#x", data={CONF_URL: DEAD_URL, CONF_TOKEN: "shp_x"})
    entry.add_to_hass(hass)
    assert not await hass.config_entries.async_setup(entry.entry_id)
    assert entry.state is ConfigEntryState.SETUP_RETRY

    result = await hass.config_entries.subentries.async_init((entry.entry_id, SUBENTRY_LIST), context={"source": "user"})
    assert result["reason"] == "cannot_connect"


async def test_deleted_list_becomes_a_repair(hass: HomeAssistant, shopping: ShoppingServer) -> None:
    assert await async_setup_component(hass, "repairs", {})
    shopping.request("POST", "/api/v1/lists", {"name": "Altpapier"})
    gone = list_id(shopping, "Altpapier")
    entry = await setup(hass, shopping, lists=("Einkauf", "Altpapier"))
    coordinator = entry.runtime_data
    subentry_id = coordinator.chosen()[gone]
    issues = ir.async_get(hass)

    # Archived is not deleted: still there, no notice.
    shopping.request("PATCH", f"/api/v1/lists/{gone}", {"archived": True})
    await coordinator.async_refresh()
    await hass.async_block_till_done()
    assert hass.states.get("todo.altpapier").state != "unavailable"
    assert issues.async_get_issue(DOMAIN, deleted_issue_id(subentry_id)) is None

    shopping.request("DELETE", f"/api/v1/lists/{gone}")
    await coordinator.async_refresh()
    await hass.async_block_till_done()
    assert hass.states.get("todo.altpapier").state == "unavailable"
    issue = issues.async_get_issue(DOMAIN, deleted_issue_id(subentry_id))
    assert issue is not None and issue.is_fixable
    assert issue.translation_placeholders == {"name": "Altpapier"}
    diag = await async_get_config_entry_diagnostics(hass, entry)
    assert {"list_id": gone, "missing": True} in diag["lists"]

    flows = repairs_flow_manager(hass)
    assert flows is not None
    form = await flows.async_init(DOMAIN, context={"issue_id": issue.issue_id})
    assert form["step_id"] == "confirm"
    done = await flows.async_configure(form["flow_id"], {})
    assert done["type"] is FlowResultType.CREATE_ENTRY
    await hass.async_block_till_done()
    assert subentry_id not in entry.runtime_data.config_entry.subentries
    assert issues.async_get_issue(DOMAIN, deleted_issue_id(subentry_id)) is None
    await wait_for(hass, lambda: hass.states.get("todo.altpapier") is None)

    # A notice for a list that exists (again) goes away by itself.
    main_sub = entry.runtime_data.chosen()[list_id(shopping, "Einkauf")]
    ir.async_create_issue(hass, DOMAIN, deleted_issue_id(main_sub), is_fixable=True, severity=ir.IssueSeverity.WARNING, translation_key="list_deleted")
    await entry.runtime_data.async_refresh()
    assert issues.async_get_issue(DOMAIN, deleted_issue_id(main_sub)) is None

    # Removing the account removes its notices.
    ir.async_create_issue(hass, DOMAIN, deleted_issue_id(main_sub), is_fixable=True, severity=ir.IssueSeverity.WARNING, translation_key="list_deleted")
    assert await hass.config_entries.async_remove(entry.entry_id)
    assert issues.async_get_issue(DOMAIN, deleted_issue_id(main_sub)) is None


async def test_diagnostics_hide_secrets(hass: HomeAssistant, shopping: ShoppingServer) -> None:
    token = shopping.new_token()
    entry = await setup(hass, shopping, token)
    await hass.services.async_call("todo", "add_item", {"item": "Brot"}, target={"entity_id": "todo.einkauf"}, blocking=True)
    diag = await async_get_config_entry_diagnostics(hass, entry)
    text = str(diag)
    assert token not in text and shopping.url not in text
    assert diag["entry"]["data"] == {CONF_URL: "**REDACTED**", CONF_TOKEN: "**REDACTED**"}
    (main,) = diag["lists"]
    assert main["type"] == "shopping" and main["main_list"] is True
    assert main["open_items"] >= 1
    assert await hass.config_entries.async_unload(entry.entry_id)


async def test_renamed_list_is_renamed_here(hass: HomeAssistant, shopping: ShoppingServer) -> None:
    shopping.request("POST", "/api/v1/lists", {"name": "Markt"})
    entry = await setup(hass, shopping, lists=("Markt",))
    shopping.request("PATCH", f"/api/v1/lists/{list_id(shopping, 'Markt')}", {"name": "Wochenmarkt"})
    await wait_for(hass, lambda: [s.title for s in entry.subentries.values()] == ["Wochenmarkt"])
    assert await hass.config_entries.async_unload(entry.entry_id)


async def test_action_errors(hass: HomeAssistant, shopping: ShoppingServer) -> None:
    entry = await setup(hass, shopping)
    with pytest.raises(ServiceValidationError) as err:
        await hass.services.async_call(DOMAIN, "clear_checked", {"config_entry_id": "nope"}, blocking=True)
    assert err.value.translation_key == "account_required"
    with pytest.raises(HomeAssistantError) as err2:
        await hass.services.async_call(DOMAIN, "add_items", {"items": ["Salz"], "list": "Gibt es nicht"}, blocking=True)
    assert err2.value.translation_key == "request_failed"
    assert await hass.config_entries.async_unload(entry.entry_id)


async def test_todo_edge_cases(hass: HomeAssistant, shopping: ShoppingServer) -> None:
    entry = await setup(hass, shopping)
    entity = "todo.einkauf"
    # A description on a grocery item goes through the parser together with the name.
    await hass.services.async_call("todo", "add_item", {"item": "Mehl", "description": "1 kg"}, target={"entity_id": entity}, blocking=True)
    mehl = await find(hass, entity, "Mehl")
    assert mehl["description"] == "1 kg"

    # Renamed, then the description cleared.
    await hass.services.async_call("todo", "update_item", {"item": mehl["uid"], "rename": "Dinkelmehl"}, target={"entity_id": entity}, blocking=True)
    await hass.services.async_call("todo", "update_item", {"item": mehl["uid"], "description": None}, target={"entity_id": entity}, blocking=True)
    item = next(i for i in shopping.request("GET", "/api/v1/lists/default?items=all")["items"] if i["id"] == mehl["uid"])  # type: ignore[index]
    assert item["name"] == "Dinkelmehl" and item["specification"] == ""

    # Gone in the app before Home Assistant noticed: the change fails with a clear message.
    shopping.request("DELETE", f"/api/v1/items/{mehl['uid']}")
    with pytest.raises(HomeAssistantError) as err:
        await hass.services.async_call("todo", "update_item", {"item": mehl["uid"], "status": "completed"}, target={"entity_id": entity}, blocking=True)
    assert err.value.translation_key == "request_failed"

    ent = todo_entity(hass, entity)
    with pytest.raises(ServiceValidationError) as err3:
        await ent.async_update_todo_item(TodoItem(uid="00000000-0000-0000-0000-000000000000", summary="x"))
    assert err3.value.translation_key == "item_not_found"
    with patch.object(entry.runtime_data.client, "delete_item", side_effect=ShoppingError("kaputt")), pytest.raises(HomeAssistantError):
        await ent.async_delete_todo_items(["x"])
    assert await hass.config_entries.async_unload(entry.entry_id)


async def test_task_note_changes(hass: HomeAssistant, shopping: ShoppingServer) -> None:
    shopping.request("POST", "/api/v1/lists", {"name": "Garten", "type": "todo"})
    entry = await setup(hass, shopping, lists=("Garten",))
    entity = "todo.garten"
    await hass.services.async_call("todo", "add_item", {"item": "Hecke schneiden"}, target={"entity_id": entity}, blocking=True)
    await wait_for(hass, lambda: hass.states.get(entity).state == "1")
    await hass.services.async_call("todo", "update_item", {"item": "Hecke schneiden", "description": "vorne"}, target={"entity_id": entity}, blocking=True)
    task = shopping.request("GET", "/api/v1/lists/Garten")["items"][0]  # type: ignore[index]
    assert task["note"] == "vorne"
    assert await hass.config_entries.async_unload(entry.entry_id)


async def test_event_stream_reconnects_and_asks_for_new_token(hass: HomeAssistant, shopping: ShoppingServer, monkeypatch: pytest.MonkeyPatch) -> None:
    entry = await setup(hass, shopping)
    coordinator = entry.runtime_data
    monkeypatch.setattr(coordinator_module, "RECONNECT_DELAYS", (0,))
    calls = 0

    async def events() -> AsyncIterator[tuple[str, Any]]:
        nonlocal calls
        calls += 1
        if calls == 1:
            yield "ready", {}
            raise ShoppingError("weg")
        raise ShoppingAuthError("token rejected")

    with patch.object(coordinator.client, "events", events):
        await coordinator.listen()
    await hass.async_block_till_done()
    assert calls == 2
    assert coordinator.connected is False
    assert any(f["context"]["source"] == "reauth" for f in hass.config_entries.flow.async_progress())
    assert await hass.config_entries.async_unload(entry.entry_id)


async def test_event_stream_errors(hass: HomeAssistant, shopping: ShoppingServer, aioclient_mock: AiohttpClientMocker) -> None:
    session = aioclient_mock.create_session(hass.loop)
    url = "http://shopping.test"
    aioclient_mock.get(f"{url}/api/v1/events", status=401)
    with pytest.raises(ShoppingAuthError):
        async for _ in ShoppingClient(session, url, "t").events():
            pass
    aioclient_mock.clear_requests()
    aioclient_mock.get(f"{url}/api/v1/events", status=502)
    with pytest.raises(ShoppingError):
        async for _ in ShoppingClient(session, url, "t").events():
            pass
    aioclient_mock.clear_requests()
    aioclient_mock.get(f"{url}/api/v1/events", exc=aiohttp.ClientError("reset"))
    with pytest.raises(ShoppingError):
        async for _ in ShoppingClient(session, url, "t").events():
            pass
    await session.close()


async def test_migration(hass: HomeAssistant, shopping: ShoppingServer) -> None:
    """A newer entry than this version knows is refused; other entities than to-do lists are left alone."""
    future = MockConfigEntry(domain=DOMAIN, version=3, data={CONF_URL: shopping.url, CONF_TOKEN: "x"})
    future.add_to_hass(hass)
    assert not await hass.config_entries.async_setup(future.entry_id)
    assert future.state is ConfigEntryState.MIGRATION_ERROR

    unique = f"{shopping.url}#{shopping.request('GET', '/api/v1/me')['id']}"  # type: ignore[index]
    old = MockConfigEntry(domain=DOMAIN, version=1, unique_id=unique, data={CONF_URL: shopping.url, CONF_TOKEN: shopping.new_token()})
    old.add_to_hass(hass)
    er.async_get(hass).async_get_or_create("sensor", DOMAIN, f"{unique}_x_open", config_entry=old)
    assert await hass.config_entries.async_setup(old.entry_id)
    await hass.async_block_till_done()
    assert old.version == 2 and not old.subentries
    assert await hass.config_entries.async_unload(old.entry_id)


async def test_list_choices(hass: HomeAssistant, shopping: ShoppingServer) -> None:
    """Every list type but notebooks can be added; the subentry stores the list id."""
    shopping.request("POST", "/api/v1/lists", {"name": "Filme", "type": "memo"})
    shopping.request("POST", "/api/v1/lists", {"name": "Ideen", "type": "note"})
    entry = await setup(hass, shopping, lists=())
    result = await hass.config_entries.subentries.async_init((entry.entry_id, SUBENTRY_LIST), context={"source": "user"})
    choices = result["data_schema"].schema[CONF_LIST_ID].container
    assert choices[list_id(shopping, "Einkauf")].startswith("🛒")  # main list first
    assert list(choices)[0] == list_id(shopping, "Einkauf")
    assert choices[list_id(shopping, "Filme")] == "📌 Filme"
    # Notebooks are no to-do lists.
    assert list_id(shopping, "Ideen") not in choices
    assert await hass.config_entries.async_unload(entry.entry_id)

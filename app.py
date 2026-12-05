"""Streamlit entry point for the Signal Relay workspace."""
import logging
import os
from pathlib import Path
import sqlite3
import time

import streamlit as st
from streamlit.components.v1 import declare_component
from streamlit.errors import StreamlitSecretNotFoundError

from relay_accounts import RelayAccounts

ROOT = Path(__file__).resolve().parent
COMPONENT_KEY = "signal_relay_workspace"
ACTION_LIMITS = {"signin": (12, 300), "signup": (5, 900), "contact": (8, 300)}

st.set_page_config(page_title="Signal Relay | TECH 120", page_icon="🎚️", layout="wide")


def setting(name, default=""):
    if name in os.environ:
        return os.environ[name]
    try:
        return st.secrets.get(name, default)
    except (FileNotFoundError, StreamlitSecretNotFoundError):
        return default


@st.cache_resource(show_spinner=False)
def account_store(path, email, password):
    return RelayAccounts(path, email, password)


def check_rate(action):
    if action not in ACTION_LIMITS:
        return
    limit, window = ACTION_LIMITS[action]
    now = time.monotonic()
    attempts = st.session_state.setdefault("relay_attempts", {})
    recent = [attempt for attempt in attempts.get(action, []) if now - attempt < window]
    if len(recent) >= limit:
        raise ValueError("Too many requests. Please try again in a few minutes.")
    attempts[action] = recent + [now]


def handle_request(store):
    request = st.session_state.get(COMPONENT_KEY)
    if not isinstance(request, dict):
        return
    request_id = request.get("id")
    if not isinstance(request_id, str) or len(request_id) != 36:
        return
    if request_id == st.session_state.get("relay_reply", {}).get("id"):
        return

    method = request.get("action")
    fields = request.get("fields")
    account_id = st.session_state.get("relay_account_id")
    reply = {"id": request_id}
    try:
        if not isinstance(method, str) or not isinstance(fields, dict):
            raise ValueError("Invalid request.")
        check_rate(method)
        if method == "signup":
            store.register(fields)
            reply["message"] = "If this email is new, your account request is awaiting approval."
            reply["route"] = "login"
        elif method == "signin":
            st.session_state.relay_account_id = store.authenticate(fields)
            reply["message"] = "You’re signed in."
            reply["route"] = "overview"
        elif method == "signout":
            st.session_state.pop("relay_account_id", None)
            reply["message"] = "You’re signed out."
            reply["route"] = "login"
        elif method == "contact":
            ticket_id = store.contact(fields)
            reply["message"] = f"Inquiry SR-{ticket_id:04d} received."
        elif method == "setAccount":
            store.account_status(account_id, fields.get("id"), fields.get("status"))
            reply["message"] = "Staff access updated."
        elif method == "resolve":
            store.resolve(account_id, fields.get("id"))
            reply["message"] = "Inquiry marked as resolved."
        elif method == "authorize":
            if not store.active_account(account_id):
                raise ValueError("Sign in with an active account to continue.")
        elif method != "refresh":
            raise ValueError("Invalid request.")
        reply["ok"] = True
    except ValueError as error:
        reply.update(ok=False, message=str(error))
    except sqlite3.Error:
        logging.exception("Signal Relay storage request failed")
        reply.update(ok=False, message="The workspace is temporarily unavailable. Please try again.")
    st.session_state.relay_reply = reply


st.html("""
<style>
[data-testid="stHeader"], [data-testid="stToolbar"] { display: none; }
[data-testid="stMainBlockContainer"] { max-width: none; padding: 0; }
iframe[title$=".signal_relay"] { display: block; border: 0; }
</style>
""")

try:
    store = account_store(
        setting("RELAY_DB_PATH", str(ROOT / ".relay-data" / "workspace.sqlite3")),
        setting("RELAY_ADMIN_EMAIL"),
        setting("RELAY_ADMIN_PASSWORD"),
    )
except (ValueError, OSError, sqlite3.Error):
    logging.exception("Signal Relay account storage could not start")
    st.error("The workspace could not start. Check the administrator settings and database path.")
    st.stop()

account = store.active_account(st.session_state.get("relay_account_id"))
if account is None:
    st.session_state.pop("relay_account_id", None)
admin = store.admin_view(account["id"]) if account and account["role"] == "admin" else None
signal_relay = declare_component("signal_relay", path=str(ROOT / "web"))
signal_relay(
    account=account,
    admin=admin,
    reply=st.session_state.get("relay_reply"),
    key=COMPONENT_KEY,
    default=None,
    on_change=lambda: handle_request(store),
)

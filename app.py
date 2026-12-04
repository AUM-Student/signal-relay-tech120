"""Streamlit entry point for the Signal Relay TECH 120 prototype."""
from pathlib import Path

import streamlit as st
from streamlit.components.v1 import declare_component

st.set_page_config(page_title="Signal Relay | TECH 120", page_icon="🎚️", layout="wide")
st.html("""
<style>
[data-testid="stHeader"], [data-testid="stToolbar"] { display: none; }
[data-testid="stMainBlockContainer"] { max-width: none; padding: 0; }
iframe[title="signal_relay.signal_relay"], iframe[title$=".signal_relay"] {
    display: block;
    border: 0;
}
</style>
""")

WORKSPACE = Path(__file__).resolve().parent / "web"
signal_relay = declare_component("signal_relay", path=str(WORKSPACE))
signal_relay(key="signal_relay_workspace", default=None)

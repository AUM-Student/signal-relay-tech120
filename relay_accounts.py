"""Server-side accounts and support inbox for the Signal Relay workspace."""
from contextlib import closing, contextmanager
from datetime import datetime, timezone
import hashlib
import hmac
from pathlib import Path
import re
import secrets
import sqlite3
import time

EMAIL = re.compile(r"[^\s@]+@[^\s@]+\.[^\s@]+")
TOPICS = {"Rentals", "Equipment", "Website feedback"}
SALT_BYTES = 16
DUMMY_PASSWORD = "invalid-account"


def text_field(fields, name, length, *, label=None):
    value = fields.get(name)
    if not isinstance(value, str) or not value.strip() or len(value.strip()) > length:
        raise ValueError(f"Enter {label or name} using 1–{length} characters.")
    return value.strip()


def email_value(fields):
    address = text_field(fields, "email", 120, label="an email address").lower()
    if not EMAIL.fullmatch(address):
        raise ValueError("Enter a valid email address.")
    return address


def password_value(fields, minimum=12):
    password = fields.get("password")
    if not isinstance(password, str) or not minimum <= len(password) <= 128 or not password.strip():
        raise ValueError(f"Enter a password with {minimum}–128 characters.")
    return password


def password_digest(password, salt):
    return hashlib.scrypt(password.encode("utf-8"), salt=salt, n=2**15, r=8, p=3, maxmem=64 * 1024 * 1024)


def timestamp():
    return datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")


class RelayAccounts:
    def __init__(self, path, admin_email="", admin_password=""):
        self.path = Path(path).expanduser()
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.dummy_salt = secrets.token_bytes(SALT_BYTES)
        self.dummy_digest = password_digest(DUMMY_PASSWORD, self.dummy_salt)
        with self.connect() as db:
            db.executescript("""
                CREATE TABLE IF NOT EXISTS accounts (
                    id INTEGER PRIMARY KEY,
                    name TEXT NOT NULL,
                    email TEXT UNIQUE NOT NULL,
                    salt BLOB NOT NULL,
                    digest BLOB NOT NULL,
                    role TEXT NOT NULL CHECK (role IN ('admin','staff')),
                    status TEXT NOT NULL CHECK (status IN ('pending','active','suspended')),
                    created TEXT NOT NULL,
                    failures INTEGER NOT NULL DEFAULT 0,
                    last_failure REAL NOT NULL DEFAULT 0
                );
                CREATE TABLE IF NOT EXISTS support (
                    id INTEGER PRIMARY KEY,
                    name TEXT NOT NULL,
                    email TEXT NOT NULL,
                    topic TEXT NOT NULL,
                    message TEXT NOT NULL,
                    created TEXT NOT NULL,
                    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved'))
                );
            """)
        if admin_email or admin_password:
            self.add_admin(admin_email, admin_password)

    @contextmanager
    def connect(self):
        with closing(sqlite3.connect(self.path, timeout=10)) as db, db:
            db.row_factory = sqlite3.Row
            yield db

    def add_admin(self, address, password):
        if password == "REPLACE_WITH_YOUR_OWN_PASSWORD":
            raise ValueError("Set a unique administrator password in the app secrets.")
        email = email_value({"email": address})
        password = password_value({"password": password})
        salt = secrets.token_bytes(SALT_BYTES)
        digest = password_digest(password, salt)
        with self.connect() as db:
            db.execute(
                """INSERT INTO accounts (name,email,salt,digest,role,status,created)
                   VALUES ('Administrator',?,?,?,'admin','active',?) ON CONFLICT(email) DO NOTHING""",
                (email, salt, digest, timestamp()),
            )
            if db.execute("SELECT role FROM accounts WHERE email = ?", (email,)).fetchone()["role"] != "admin":
                raise ValueError("Choose a setup email that has never been used for a staff account.")

    def register(self, fields):
        name = text_field(fields, "name", 80, label="your name")
        email = email_value(fields)
        password = password_value(fields)
        if password != fields.get("confirm"):
            raise ValueError("The passwords do not match.")
        salt = secrets.token_bytes(SALT_BYTES)
        digest = password_digest(password, salt)
        with self.connect() as db:
            db.execute(
                """INSERT INTO accounts (name,email,salt,digest,role,status,created)
                   VALUES (?,?,?,?,'staff','pending',?) ON CONFLICT(email) DO NOTHING""",
                (name, email, salt, digest, timestamp()),
            )

    def authenticate(self, fields):
        email = email_value(fields)
        password = password_value(fields, minimum=1)
        with self.connect() as db:
            account = db.execute("SELECT * FROM accounts WHERE email = ?", (email,)).fetchone()
        now = time.time()
        within_window = account is not None and now - account["last_failure"] < 300
        if within_window and account["failures"] >= 8:
            raise ValueError("Too many sign-in attempts. Try again in a few minutes.")
        salt = account["salt"] if account else self.dummy_salt
        digest = account["digest"] if account else self.dummy_digest
        verified = hmac.compare_digest(password_digest(password, salt), digest)
        if not account or not verified:
            if account:
                with self.connect() as db:
                    db.execute(
                        """UPDATE accounts SET failures = CASE WHEN last_failure > ? THEN failures + 1 ELSE 1 END,
                           last_failure = ? WHERE id = ?""",
                        (now - 300, now, account["id"]),
                    )
            raise ValueError("The email or password is incorrect.")
        if account["status"] != "active":
            detail = "Your account is awaiting administrator approval." if account["status"] == "pending" else "Your account has been suspended. Contact support."
            raise ValueError(detail)
        with self.connect() as db:
            db.execute("UPDATE accounts SET failures = 0, last_failure = 0 WHERE id = ?", (account["id"],))
        return account["id"]

    def active_account(self, account_id):
        with self.connect() as db:
            row = db.execute(
                "SELECT id, name, email, role FROM accounts WHERE id = ? AND status = 'active'", (account_id,)
            ).fetchone()
        return dict(row) if row else None

    def require_admin(self, account_id):
        account = self.active_account(account_id)
        if not account or account["role"] != "admin":
            raise ValueError("Administrator access is required.")

    def admin_view(self, account_id):
        self.require_admin(account_id)
        with self.connect() as db:
            accounts = db.execute(
                """SELECT id, name, email, role, status, created FROM accounts
                   ORDER BY status = 'pending' DESC, role = 'admin' DESC, id DESC"""
            )
            messages = db.execute("SELECT * FROM support ORDER BY status = 'open' DESC, id DESC")
            return {"accounts": [dict(row) for row in accounts], "messages": [dict(row) for row in messages]}

    def account_status(self, account_id, target, status):
        self.require_admin(account_id)
        if status not in ("active", "suspended") or type(target) is not int:
            raise ValueError("Invalid account update.")
        with self.connect() as db:
            updated = db.execute(
                "UPDATE accounts SET status = ? WHERE id = ? AND role = 'staff' AND status <> ?",
                (status, target, status),
            )
            if not updated.rowcount:
                raise ValueError("This staff account cannot be updated.")

    def contact(self, fields):
        name = text_field(fields, "name", 80, label="your name")
        email = email_value(fields)
        topic = text_field(fields, "topic", 40, label="a topic")
        message = text_field(fields, "message", 1000, label="your message")
        if topic not in TOPICS:
            raise ValueError("Choose a support topic.")
        with self.connect() as db:
            inserted = db.execute(
                "INSERT INTO support (name,email,topic,message,created) VALUES (?,?,?,?,?)",
                (name, email, topic, message, timestamp()),
            )
            return inserted.lastrowid

    def resolve(self, account_id, message_id):
        self.require_admin(account_id)
        if type(message_id) is not int:
            raise ValueError("Invalid support reference.")
        with self.connect() as db:
            updated = db.execute("UPDATE support SET status = 'resolved' WHERE id = ? AND status = 'open'", (message_id,))
            if not updated.rowcount:
                raise ValueError("This inquiry has already been resolved or removed.")

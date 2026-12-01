"""Portal accounts, managed by an admin: create users, reset passwords, grant data sources.

Passwords are hashed with scrypt (Python standard library) and a random per-user salt.
New accounts and reset accounts get a temporary password that must be changed at first login.
"""
import base64
import hashlib
import hmac
import re
import secrets
from datetime import datetime, timedelta, timezone

import pandas as pd

from .db import _now, _open_db, _source_ids

USERNAME_PATTERN = r"^[A-Za-z0-9][A-Za-z0-9._-]{1,63}$"
MIN_PASSWORD_LENGTH = 6
_SCRYPT = {"n": 2 ** 14, "r": 8, "p": 1}


# =====================================================================
# Passwords
# =====================================================================

def _hash_password(password):
    salt = secrets.token_bytes(16)
    digest = hashlib.scrypt(password.encode(), salt=salt, dklen=32, **_SCRYPT)
    b64 = lambda b: base64.b64encode(b).decode()
    return f"scrypt${_SCRYPT['n']}${_SCRYPT['r']}${_SCRYPT['p']}${b64(salt)}${b64(digest)}"


def _verify_password(password, stored):
    try:
        algo, n, r, p, salt, digest = stored.split("$")
        if algo != "scrypt":
            return False
        expected = base64.b64decode(digest)
        actual = hashlib.scrypt(password.encode(), salt=base64.b64decode(salt), dklen=len(expected),
                                n=int(n), r=int(r), p=int(p))
        return hmac.compare_digest(actual, expected)
    except (ValueError, TypeError):
        return False


def _check_new_password(password, username):
    if len(password) < MIN_PASSWORD_LENGTH:
        raise ValueError(f"Password must be at least {MIN_PASSWORD_LENGTH} characters.")
    if password.lower() == username.lower():
        raise ValueError("Password must not be the same as the username.")


def _temporary_password():
    return secrets.token_urlsafe(9)     # 12 characters


# =====================================================================
# Public: account management (admin)
# =====================================================================

def AddUser(db_path, username, admin=False):
    """Create an account and print its temporary password (changed by the user at first login).

    Non-admin users see nothing until data sources are granted with GrantSources.
    Returns the temporary password.
    """
    if not re.match(USERNAME_PATTERN, username or ""):
        raise ValueError(f"Invalid username {username!r}: 2-64 letters, digits, '.', '_' or '-'.")
    password = _temporary_password()
    con = _open_db(db_path)
    try:
        if con.execute("SELECT 1 FROM users WHERE username = ?", (username,)).fetchone():
            raise ValueError(f"User '{username}' already exists.")
        with con:
            con.execute("INSERT INTO users (username, password_hash, is_admin, created_at) VALUES (?, ?, ?, ?)",
                        (username, _hash_password(password), int(bool(admin)), _now()))
    finally:
        con.close()
    role = "admin" if admin else "user"
    print(f"Created {role} '{username}'. Temporary password: {password}")
    print("Send it to the user over a private channel; it must be changed at first login.")
    return password


def ResetPassword(db_path, username):
    """Give a user a new temporary password and log them out everywhere. Returns the password."""
    password = _temporary_password()
    con = _open_db(db_path)
    try:
        user_id = _user_id(con, username)
        with con:
            con.execute("UPDATE users SET password_hash = ?, must_change_password = 1 WHERE user_id = ?",
                        (_hash_password(password), user_id))
            con.execute("DELETE FROM sessions WHERE user_id = ?", (user_id,))
    finally:
        con.close()
    print(f"New temporary password for '{username}': {password}")
    return password


def GrantSources(db_path, username, sources):
    """Let a user see one or more data sources (a name or a list of names)."""
    _change_grants(db_path, username, sources, grant=True)


def RevokeSources(db_path, username, sources):
    """Stop a user from seeing one or more data sources."""
    _change_grants(db_path, username, sources, grant=False)


def SetUserActive(db_path, username, active):
    """Disable (active=False) or re-enable an account. Disabling also logs the user out."""
    con = _open_db(db_path)
    try:
        user_id = _user_id(con, username)
        with con:
            con.execute("UPDATE users SET is_active = ? WHERE user_id = ?", (int(bool(active)), user_id))
            if not active:
                con.execute("DELETE FROM sessions WHERE user_id = ?", (user_id,))
    finally:
        con.close()
    print(f"User '{username}' {'enabled' if active else 'disabled'}")


def DeleteUser(db_path, username):
    """Delete an account together with its data source grants and login sessions. Cannot be undone.

    To block an account but keep it, use SetUserActive(db_path, username, False) instead.
    The only active admin cannot be deleted; create another admin first.
    """
    con = _open_db(db_path)
    try:
        user_id = _user_id(con, username)
        is_admin, is_active = con.execute("SELECT is_admin, is_active FROM users WHERE user_id = ?", (user_id,)).fetchone()
        if is_admin and is_active:
            other_admins = con.execute("SELECT COUNT(*) FROM users WHERE is_admin = 1 AND is_active = 1 "
                                       "AND user_id != ?", (user_id,)).fetchone()[0]
            if other_admins == 0:
                raise ValueError(f"'{username}' is the only active admin. Create another admin first: "
                                 f"AddUser(db_path, '<name>', admin=True)")
        with con:
            # grants (user_sources) and sessions are removed by ON DELETE CASCADE
            con.execute("DELETE FROM users WHERE user_id = ?", (user_id,))
    finally:
        con.close()
    print(f"Deleted user '{username}'")


def ListUsers(db_path):
    """Table of accounts and the data sources each one can see."""
    con = _open_db(db_path)
    try:
        df = pd.read_sql(
            "SELECT u.username, u.is_admin, u.is_active, u.must_change_password, u.last_login, "
            "  CASE WHEN u.is_admin = 1 THEN '(all)' ELSE "
            "    (SELECT GROUP_CONCAT(d.name, ', ') FROM user_sources us "
            "     JOIN data_sources d USING (source_id) WHERE us.user_id = u.user_id) END AS sources "
            "FROM users u ORDER BY u.username", con)
    finally:
        con.close()
    for c in ("is_admin", "is_active", "must_change_password"):
        df[c] = df[c].astype(bool)
    df[["last_login", "sources"]] = df[["last_login", "sources"]].fillna("")
    return df


# =====================================================================
# Internal
# =====================================================================

def _user_id(con, username):
    row = con.execute("SELECT user_id FROM users WHERE username = ?", (username,)).fetchone()
    if row is None:
        raise ValueError(f"User '{username}' not found.")
    return row[0]


def _change_grants(db_path, username, sources, grant):
    names = [sources] if isinstance(sources, str) else list(sources)
    con = _open_db(db_path)
    try:
        user_id = _user_id(con, username)
        known = _source_ids(con)
        unknown = [n for n in names if n not in known]
        if unknown:
            raise ValueError(f"Unknown data source(s) {unknown}. Existing: {sorted(known)}")
        with con:
            if grant:
                con.executemany("INSERT OR IGNORE INTO user_sources (user_id, source_id) VALUES (?, ?)",
                                [(user_id, known[n]) for n in names])
            else:
                con.executemany("DELETE FROM user_sources WHERE user_id = ? AND source_id = ?",
                                [(user_id, known[n]) for n in names])
        is_admin = con.execute("SELECT is_admin FROM users WHERE user_id = ?", (user_id,)).fetchone()[0]
    finally:
        con.close()
    print(f"{'Granted' if grant else 'Revoked'} {names} {'to' if grant else 'from'} '{username}'")
    if is_admin:
        print("[NOTE] This user is an admin and sees every data source regardless of grants.")


# ---- Sessions (used by the web server) ----

def _token_hash(token):
    return hashlib.sha256(token.encode()).hexdigest()


def _create_session(con, user_id, hours):
    token = secrets.token_urlsafe(32)
    now = datetime.now(timezone.utc)
    with con:
        con.execute("DELETE FROM sessions WHERE expires_at < ?", (now.isoformat(timespec="seconds"),))
        con.execute("INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)",
                    (_token_hash(token), user_id, now.isoformat(timespec="seconds"),
                     (now + timedelta(hours=hours)).isoformat(timespec="seconds")))
        con.execute("UPDATE users SET last_login = ? WHERE user_id = ?", (now.isoformat(timespec="seconds"), user_id))
    return token


def _session_user(con, token):
    """User row (dict) for a valid, unexpired session of an active account; else None."""
    if not token:
        return None
    row = con.execute(
        "SELECT u.user_id, u.username, u.is_admin, u.must_change_password FROM sessions s "
        "JOIN users u USING (user_id) WHERE s.token_hash = ? AND s.expires_at > ? AND u.is_active = 1",
        (_token_hash(token), _now())).fetchone()
    if row is None:
        return None
    return {"user_id": row[0], "username": row[1], "is_admin": bool(row[2]), "must_change_password": bool(row[3])}

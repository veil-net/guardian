#!/usr/bin/env python3
"""Redacts a system-suite run's logs in place, before they leave the run.

    redact.py SECRETS_DIR STATE_JSON FILE...

The stack and its machines log nothing secret on purpose; this is the belt to
those braces, and it runs before any log becomes a CI artifact:

- the contents of every file under the run's secrets/ -- the realm credential
  and every generated secret -- each line of the env-style ones, and each
  unbroken line of 16 characters or more, so a key spread over lines (a PEM
  body) is caught where a log prefixes every line it prints;
- every string in the suite's state file: account passwords, TOTP secrets;
- a bearer or basic credential in a header;
- any unbroken base64 run of 120 characters or more, which is the shape of a
  manifest, a credential, a chain or a seed.
"""
import json
import os
import re
import sys

MASK = "<redacted>"
LONG_B64 = re.compile(r"[A-Za-z0-9+/_-]{120,}={0,2}")
AUTH = re.compile(r"(?i)\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,}")


def secrets_in(directory):
    found = set()
    for root, _dirs, files in os.walk(directory):
        for name in files:
            try:
                text = open(os.path.join(root, name), encoding="utf-8", errors="ignore").read()
            except OSError:
                continue
            text = text.strip()
            if len(text) >= 8:
                found.add(text)
            for line in text.splitlines():
                value = line.partition("=")[2].strip() if "=" in line else ""
                if len(value) >= 8:
                    found.add(value)
                line = line.strip()
                if len(line) >= 16 and not any(c.isspace() for c in line):
                    found.add(line)
    return found


def strings_in(node, out):
    if isinstance(node, str):
        if len(node) >= 8:
            out.add(node)
    elif isinstance(node, dict):
        for value in node.values():
            strings_in(value, out)
    elif isinstance(node, list):
        for value in node:
            strings_in(value, out)
    return out


def main():
    if len(sys.argv) < 3:
        sys.exit(__doc__)
    secrets_dir, state_path, files = sys.argv[1], sys.argv[2], sys.argv[3:]

    known = secrets_in(secrets_dir) if os.path.isdir(secrets_dir) else set()
    if os.path.exists(state_path):
        try:
            strings_in(json.load(open(state_path, encoding="utf-8")), known)
        except ValueError:
            pass
    # Longest first, so a secret containing another is replaced whole.
    ordered = sorted(known, key=len, reverse=True)

    for path in files:
        try:
            text = open(path, encoding="utf-8", errors="replace").read()
        except OSError:
            continue
        for secret in ordered:
            text = text.replace(secret, MASK)
        text = AUTH.sub(lambda m: f"{m.group(1)} {MASK}", text)
        text = LONG_B64.sub(MASK, text)
        with open(path, "w", encoding="utf-8") as fh:
            fh.write(text)


if __name__ == "__main__":
    main()

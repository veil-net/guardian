#!/usr/bin/env python3
"""Redacts a system-suite run's artifacts in place, before they leave the run.

    redact.py SECRETS_DIR STATE_JSON PATH...

Each PATH is a file, redacted as text, or a directory whose every text file is:
Playwright's report and test-results/, say. A file found in a directory with a
NUL byte near its start is binary and left alone: a screenshot, masked where it
was taken. The HTML report keeps its test data as a base64 zip inside
index.html, which the base64 rule below would replace whole; that zip is opened,
each of its files redacted, and put back. A file that cannot be redacted is
removed, rather than left to leave the run as it was.

The stack and its machines log nothing secret on purpose; this is the belt to
those braces, and it runs before anything becomes a CI artifact:

- the contents of every file under the run's secrets/ -- the realm credential
  and every generated secret -- each line of the env-style ones, and each
  unbroken line of 16 characters or more, so a key spread over lines (a PEM
  body) is caught where a log prefixes every line it prints;
- every string in the suite's state file: account passwords, TOTP secrets;
- a bearer or basic credential in a header;
- any unbroken base64 run of 120 characters or more, which is the shape of a
  manifest, a credential, a chain or a seed.
"""
import base64
import io
import json
import os
import re
import sys
import zipfile

MASK = "<redacted>"
LONG_B64 = re.compile(r"[A-Za-z0-9+/_-]{120,}={0,2}")
AUTH = re.compile(r"(?i)\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,}")
REPORT_DATA = re.compile(
    r'(<template id="playwrightReportBase64">data:application/zip;base64,)([A-Za-z0-9+/=\s]*)(</template>)'
)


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


def redact(text, ordered):
    for secret in ordered:
        text = text.replace(secret, MASK)
    text = AUTH.sub(lambda m: f"{m.group(1)} {MASK}", text)
    return LONG_B64.sub(MASK, text)


def binary(raw):
    return b"\0" in raw[:8192]


def redact_zip(data, ordered):
    out = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(data)) as src, zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as dst:
        for info in src.infolist():
            body = src.read(info)
            if not binary(body):
                body = redact(body.decode("utf-8", errors="replace"), ordered).encode("utf-8")
            dst.writestr(info.filename, body)
    return out.getvalue()


def redact_file(path, ordered, found):
    try:
        raw = open(path, "rb").read()
    except OSError:
        return
    if found and binary(raw):
        return
    text = raw.decode("utf-8", errors="replace")
    report = REPORT_DATA.search(text)
    if report:
        data = redact_zip(base64.b64decode("".join(report.group(2).split())), ordered)
        text = text[: report.start(2)] + base64.b64encode(data).decode("ascii") + text[report.end(2) :]
    else:
        text = redact(text, ordered)
    with open(path, "w", encoding="utf-8") as fh:
        fh.write(text)


def main():
    if len(sys.argv) < 3:
        sys.exit(__doc__)
    secrets_dir, state_path, paths = sys.argv[1], sys.argv[2], sys.argv[3:]

    known = secrets_in(secrets_dir) if os.path.isdir(secrets_dir) else set()
    if os.path.exists(state_path):
        try:
            strings_in(json.load(open(state_path, encoding="utf-8")), known)
        except ValueError:
            pass
    # Longest first, so a secret containing another is replaced whole.
    ordered = sorted(known, key=len, reverse=True)

    for path in paths:
        walked = os.path.isdir(path)
        files = [os.path.join(root, name) for root, _dirs, names in os.walk(path) for name in names] if walked else [path]
        for file in files:
            try:
                redact_file(file, ordered, found=walked)
            except Exception as e:  # noqa: BLE001 -- whatever it was, the file does not leave unredacted
                print(f"redact: removing {file}, which could not be redacted: {e}", file=sys.stderr)
                try:
                    os.remove(file)
                except OSError:
                    pass


if __name__ == "__main__":
    main()

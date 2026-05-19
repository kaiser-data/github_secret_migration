#!/usr/bin/env python3
# pip install requests PyNaCl   # then: python env-to-gh-secrets.py SUPABASE_URL --repo owner/name
"""Push selected KEY=VALUE pairs from a .env file to a GitHub repo's Actions secrets."""
from __future__ import annotations

import os
import re
import sys
from base64 import b64encode
from pathlib import Path
from typing import Optional

API = "https://api.github.com"
KEY_RE = re.compile(r"^([A-Za-z_][A-Za-z0-9_]*)=(.*)$")
REMOTE_RE = re.compile(
    r"(?:git@github\.com:|https?://(?:[^@/]+@)?github\.com/)([^/]+)/([^/.]+?)(?:\.git)?/?$"
)


def usage() -> None:
    print(
        "Usage: env-to-gh-secrets.py [KEYS...] [-f FILE] [-r OWNER/REPO] "
        "[-t TOKEN] [-y] [-n] [-h]\n\n"
        "  -f, --file PATH      env file path (default: .env)\n"
        "  -r, --repo SLUG      target repo (default: detect from .git/config)\n"
        "  -t, --token TOKEN    GitHub PAT (default: $GITHUB_TOKEN)\n"
        "  -y, --yes            skip confirmation\n"
        "  -n, --dry-run        preview only\n"
        "  -h, --help           this help"
    )


def die(msg: str, code: int = 1) -> None:
    print(msg, file=sys.stderr)
    sys.exit(code)


def parse_args(argv: list[str]) -> tuple[list[str], str, Optional[str], Optional[str], bool, bool]:
    file = ".env"
    repo: Optional[str] = None
    token: Optional[str] = None
    yes = False
    dry = False
    keys: list[str] = []
    i = 0
    while i < len(argv):
        a = argv[i]
        if a in ("-h", "--help"):
            usage(); sys.exit(0)
        elif a in ("-f", "--file"):
            file = argv[i + 1]; i += 2
        elif a in ("-r", "--repo"):
            repo = argv[i + 1]; i += 2
        elif a in ("-t", "--token"):
            token = argv[i + 1]; i += 2
        elif a in ("-y", "--yes"):
            yes = True; i += 1
        elif a in ("-n", "--dry-run"):
            dry = True; i += 1
        elif a == "--":
            keys.extend(argv[i + 1:]); break
        elif a.startswith("-"):
            die(f"unknown flag: {a}", 2)
        else:
            keys.append(a); i += 1
    return keys, file, repo, token, yes, dry


def detect_repo() -> Optional[str]:
    cfg = Path(".git/config")
    if not cfg.is_file():
        return None
    in_origin = False
    for raw in cfg.read_text().splitlines():
        s = raw.strip()
        if s.startswith("[") and s.endswith("]"):
            in_origin = s == '[remote "origin"]'
            continue
        if in_origin and s.startswith("url"):
            url = s.split("=", 1)[1].strip()
            m = REMOTE_RE.match(url)
            if m:
                return f"{m.group(1)}/{m.group(2)}"
    return None


def parse_env(path: Path) -> dict[str, str]:
    out: dict[str, str] = {}
    for raw in path.read_text().splitlines():
        line = raw.lstrip()
        if not line or line.startswith("#"):
            continue
        m = KEY_RE.match(line)
        if not m:
            continue
        name, val = m.group(1), m.group(2)
        if len(val) >= 2 and ((val[0] == val[-1] == '"') or (val[0] == val[-1] == "'")):
            val = val[1:-1]
        out[name] = val
    return out


def mask_token(t: str) -> str:
    return f"{t[:4]}***({len(t)} chars)" if t else "<empty>"


def encrypt(public_key_b64: str, value: str) -> str:
    from nacl import encoding, public
    pk = public.PublicKey(public_key_b64.encode(), encoding.Base64Encoder())
    sealed = public.SealedBox(pk).encrypt(value.encode())
    return b64encode(sealed).decode()


def gh_request(method: str, url: str, token: str, json: Optional[dict] = None):
    import requests
    r = requests.request(
        method,
        url,
        headers={
            "Authorization": f"Bearer {token}",
            "Accept": "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
        },
        json=json,
        timeout=30,
    )
    if r.status_code == 401:
        die("401 unauthorized — token may lack 'Secrets: read & write' scope")
    if not r.ok:
        die(f"GitHub API {method} {url} -> {r.status_code}: {r.text[:200]}")
    return r


def main() -> None:
    keys, file, repo, token, yes, dry = parse_args(sys.argv[1:])
    token = token or os.environ.get("GITHUB_TOKEN")
    if not token:
        die("no token; pass --token or set GITHUB_TOKEN")
    path = Path(file)
    if not path.is_file():
        die(f"env file not found: {file}")
    repo = repo or detect_repo()
    if not repo or "/" not in repo:
        die("could not determine repo; pass --repo owner/name")

    env = parse_env(path)
    if not keys:
        keys = list(env.keys())

    print(f"repo:     {repo}")
    print(f"env:      {file}")
    print(f"token:    {mask_token(token)}")
    print(f"keys:     {' '.join(keys) if keys else '<none>'}")
    if dry:
        print("mode:     DRY RUN")

    if not yes and not dry:
        reply = input(f"Push to {repo}? [y/N] ").strip()
        if reply not in ("y", "Y"):
            die("aborted")

    owner, name = repo.split("/", 1)
    key_info = gh_request("GET", f"{API}/repos/{owner}/{name}/actions/secrets/public-key", token).json()
    pub_key, key_id = key_info["key"], key_info["key_id"]

    missing = 0
    for k in keys:
        if k not in env:
            print(f"✗ {k} missing")
            missing += 1
            continue
        val = env[k]
        n = len(val.encode())
        if dry:
            print(f"· {k} would set ({n} bytes)")
            continue
        gh_request(
            "PUT",
            f"{API}/repos/{owner}/{name}/actions/secrets/{k}",
            token,
            json={"encrypted_value": encrypt(pub_key, val), "key_id": key_id},
        )
        print(f"✓ {k} set ({n} bytes)")

    print(f"Verify: gh secret list --repo {repo}")
    sys.exit(1 if missing else 0)


if __name__ == "__main__":
    main()

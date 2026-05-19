# github_secret_migration

Push selected `KEY=VALUE` pairs from a local `.env` file into a GitHub repository's
Actions secrets. Three interchangeable implementations with the same CLI contract.

## Variants

| File | Runtime | Dependencies |
| --- | --- | --- |
| `env-to-gh-secrets.sh` | Bash | `gh` CLI, logged in (`gh auth login`) |
| `env-to-gh-secrets.py` | Python 3 | `requests`, `PyNaCl` |
| `env-to-gh-secrets.ts` | Node 20+ via `tsx` | `@octokit/rest`, `libsodium-wrappers` |
| `env-to-gh-secrets-deno.ts` | Deno | none (libsodium pulled from `esm.sh`, pinned) |

## Common CLI

```
[KEYS...]               positional secret names; if omitted, push every key in the file
-f, --file PATH         env file path (default: .env)
-r, --repo OWNER/NAME   target repo (default: detect from .git/config or gh)
-t, --token TOKEN       GitHub PAT (Python/TS only; falls back to $GITHUB_TOKEN)
-y, --yes               skip confirmation prompt
-n, --dry-run           preview only, write nothing
-h, --help              usage
```

Per key: `✓ NAME set (N bytes)`, `· NAME would set (N bytes)` on dry-run, or
`✗ NAME missing` if not in the env file. Exits non-zero if any requested key
was missing.

## Safety

- Values are never printed, logged, or passed as shell arguments.
- Bash pipes via stdin to `gh secret set`.
- Python/TS encrypt locally via libsodium sealed-box and send only the
  ciphertext in the JSON request body.
- Token previews are masked (`ghp_***` style).

## Quick start

```bash
# Bash (simplest)
./env-to-gh-secrets.sh SUPABASE_URL GEMINI_API_KEY --repo owner/name

# Python
pip install requests PyNaCl
python env-to-gh-secrets.py SUPABASE_URL --repo owner/name

# TypeScript
npm install
npx tsx env-to-gh-secrets.ts SUPABASE_URL --repo owner/name

# Deno (no install step)
deno run --allow-read --allow-net=api.github.com --allow-env \
  env-to-gh-secrets-deno.ts SUPABASE_URL --repo owner/name
```

## Verify

```bash
gh secret list --repo owner/name
```

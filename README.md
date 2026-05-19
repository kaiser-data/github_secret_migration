# github_secret_migration

Push selected `KEY=VALUE` pairs from a local `.env` file into a GitHub
repository's **Actions secrets**. Four interchangeable implementations
behind a single CLI contract — pick whichever fits your environment.

```
┌─────────────────┐    parse + filter    ┌──────────────────┐
│   .env  file    │ ───────────────────► │  KEY → VALUE map │
└─────────────────┘                      └────────┬─────────┘
                                                  │
                              ┌───────────────────┴──────────────────┐
                              ▼                                      ▼
                  ┌────────────────────────┐         ┌──────────────────────────┐
                  │  Bash → gh secret set  │         │ Py / TS / Deno           │
                  │  (gh handles crypto)   │         │ 1. GET public-key        │
                  └───────────┬────────────┘         │ 2. sealed-box encrypt    │
                              │                      │ 3. PUT encrypted_value   │
                              │                      └─────────────┬────────────┘
                              ▼                                    ▼
                       ┌──────────────────────────────────────────────┐
                       │     GitHub Actions Secrets (per repo)        │
                       └──────────────────────────────────────────────┘
```

## Variants at a glance

| Variant | File | Lines | Dependencies | Install cost | Encryption |
|---|---|---:|---|---|---|
| Bash    | `env-to-gh-secrets.sh`       | 102 | `gh` CLI (logged in)                 | one binary           | delegated to `gh` |
| Python  | `env-to-gh-secrets.py`       | 190 | `requests`, `PyNaCl`                 | `pip install` (~5 MB)| `nacl.SealedBox`  |
| Node TS | `env-to-gh-secrets.ts`       | 165 | `@octokit/rest`, `libsodium-wrappers`| `npm install` (~46 MB)| `crypto_box_seal` |
| Deno    | `env-to-gh-secrets-deno.ts`  | 172 | none (pinned ESM import)             | zero                 | `crypto_box_seal` |

> All four share the same CLI flags, env-file parser, output format, exit
> codes, and safety guarantees. They are drop-in replacements for each other.

## How each variant talks to GitHub

```mermaid
flowchart LR
  subgraph Bash
    A1[.env] --> A2[parse] --> A3[gh secret set<br/>via stdin]
    A3 --> A4[(GitHub<br/>Secrets API)]
  end
  subgraph Python / Node / Deno
    B1[.env] --> B2[parse] --> B3[GET /public-key]
    B3 --> B4[libsodium<br/>crypto_box_seal]
    B4 --> B5[PUT /secrets/NAME<br/>encrypted_value + key_id]
    B5 --> A4
  end
```

The Python, Node, and Deno variants do the **sealed-box encryption locally**
before the value ever leaves the machine. Bash delegates this step to the
`gh` CLI, which performs the same encryption under the hood.

## Shared CLI contract

```
[KEYS...]               positional names; if omitted, push every key in the file
-f, --file PATH         env file path                       (default: .env)
-r, --repo OWNER/NAME   target repo                         (default: detect from .git or gh)
-t, --token TOKEN       GitHub PAT — Python/TS/Deno only    (default: $GITHUB_TOKEN)
-y, --yes               skip confirmation prompt
-n, --dry-run           preview only — write nothing
-h, --help              usage
```

### Per-key output

```
✓ NAME set (N bytes)          # written
· NAME would set (N bytes)    # dry run
✗ NAME missing                # not present in env file
```

Exit code is **non-zero** if any requested key was missing, even when all
other keys were written successfully.

## Env-file parser (identical across all four)

| Rule | Example | Result |
|---|---|---|
| Skip blank lines and `#` comments (leading whitespace OK) | `   # foo`     | ignored |
| Key must match `^[A-Za-z_][A-Za-z0-9_]*=`                 | `1BAD=x`       | ignored |
| Strip one layer of matching `"` or `'` quotes             | `K="hi there"` | `K=hi there` |
| Embedded `=` preserved                                    | `K=a=b=c`      | `K=a=b=c` |
| Empty value allowed                                       | `K=`           | `K=` (0 bytes) |
| Values are **never logged** — only key name + byte length |               | — |

## Safety guarantees

- Values are never printed, logged, written to a file, or passed as a shell
  argument. Only the key name and the UTF-8 byte length are ever shown.
- **Bash** pipes values via stdin to `gh secret set` so they don't appear in
  `ps` listings.
- **Python / Node / Deno** encrypt with libsodium sealed-box locally and
  send only the ciphertext in the JSON body. The request body is never
  logged.
- Token previews are masked: `ghp_***(40 chars)` — first 4 chars + length.
- On HTTP 401, the error message hints that the token may lack the
  *Secrets: read & write* scope.
- Idempotent: running twice just overwrites the existing secret.

## When to use which

| Situation | Pick |
|---|---|
| You already have `gh` installed and authenticated   | **Bash** — smallest, simplest |
| Python is your team's default scripting language    | **Python** |
| You're already in a Node project / want strict typing | **Node TS** |
| Single-file, zero-install, runs in CI without a package manager | **Deno** |

## Quick start

```bash
# Clone
git clone https://github.com/kaiser-data/github_secret_migration.git
cd github_secret_migration

# (A) Bash — uses gh's auth, no token handling needed
./env-to-gh-secrets.sh SUPABASE_URL GEMINI_API_KEY --repo owner/name

# (B) Python
pip install requests PyNaCl
export GITHUB_TOKEN=ghp_xxx
python env-to-gh-secrets.py SUPABASE_URL --repo owner/name

# (C) TypeScript via Node + tsx
npm install
export GITHUB_TOKEN=ghp_xxx
npx tsx env-to-gh-secrets.ts SUPABASE_URL --repo owner/name

# (D) Deno — no install step
export GITHUB_TOKEN=ghp_xxx
deno run --allow-read --allow-net=api.github.com --allow-env \
  env-to-gh-secrets-deno.ts SUPABASE_URL --repo owner/name
```

Always try `--dry-run` first to confirm the key list and target repo.

## Verify after pushing

```bash
gh secret list --repo owner/name
```

GitHub's API never exposes secret values — you can only confirm names,
update timestamps, and the existence of the key.

## Required permissions

| Variant | Auth | Scope needed |
|---|---|---|
| Bash | `gh auth login` | classic: `repo`, or fine-grained: *Secrets: read & write* |
| Python / Node TS / Deno | `$GITHUB_TOKEN` or `--token` | same as above |

## License

MIT (do whatever).

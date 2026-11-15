# github_secret_migration

> Push selected `KEY=VALUE` pairs from a local `.env` file into a GitHub
> repository's **Actions secrets**. Four interchangeable implementations
> behind a single CLI contract — pick whichever fits your environment.

```mermaid
%%{init: {'theme':'base','themeVariables':{'primaryColor':'#1f2937','primaryTextColor':'#f9fafb','primaryBorderColor':'#6366f1','lineColor':'#a78bfa','fontFamily':'ui-monospace, SFMono-Regular, Menlo, monospace'}}}%%
flowchart LR
    ENV[".env<br/>📄 KEY=VALUE pairs"]:::source
    P{{"parse · filter · validate"}}:::parser
    MAP["Map&lt;name, value&gt;"]:::data

    subgraph BASH["🟢 BASH PATH"]
      direction TB
      GH["gh secret set NAME<br/><i>(value via stdin)</i>"]:::bash
    end

    subgraph CRYPTO["🟣 PYTHON · NODE · DENO PATH"]
      direction TB
      PK["GET /public-key"]:::api
      SEAL["🔒 libsodium<br/>crypto_box_seal"]:::crypto
      PUT["PUT /secrets/NAME<br/>{ encrypted_value, key_id }"]:::api
      PK --> SEAL --> PUT
    end

    API[("☁️ GitHub Actions Secrets<br/>per-repo store")]:::store

    ENV --> P --> MAP
    MAP --> GH
    MAP --> PK
    GH --> API
    PUT --> API

    classDef source fill:#0f172a,stroke:#38bdf8,stroke-width:2px,color:#e0f2fe
    classDef parser fill:#1e293b,stroke:#fbbf24,stroke-width:2px,color:#fef3c7
    classDef data fill:#1e293b,stroke:#94a3b8,color:#e2e8f0
    classDef bash fill:#064e3b,stroke:#34d399,stroke-width:2px,color:#d1fae5
    classDef api fill:#1e1b4b,stroke:#a78bfa,stroke-width:2px,color:#ede9fe
    classDef crypto fill:#3b0764,stroke:#c084fc,stroke-width:2px,color:#f3e8ff
    classDef store fill:#0c0a09,stroke:#fbbf24,stroke-width:3px,color:#fef9c3
```

## ✦ Variants at a glance

| | Variant | File | Lines | Runtime deps | Install footprint | Encryption |
|:-:|---|---|---:|---|---:|---|
| 🟢 | **Bash**    | `env-to-gh-secrets.sh`       | **102** | `gh` CLI (logged in)                 | 1 binary  | delegated → `gh` |
| 🐍 | **Python**  | `env-to-gh-secrets.py`       | **190** | `requests`, `PyNaCl`                 | ~5 MB     | `nacl.SealedBox` |
| 🟦 | **Node TS** | `env-to-gh-secrets.ts`       | **165** | `@octokit/rest`, `libsodium-wrappers`| ~46 MB    | `crypto_box_seal` |
| 🦕 | **Deno**    | `env-to-gh-secrets-deno.ts`  | **172** | pinned ESM import (no installer)     | **0 MB**  | `crypto_box_seal` |

All four share the same CLI flags, env-file parser, output format, exit codes,
and safety guarantees. They are drop-in replacements for each other.

## ✦ Pick-your-poison map

```mermaid
%%{init: {'theme':'base','themeVariables':{'quadrant1Fill':'#1e1b4b','quadrant2Fill':'#0f172a','quadrant3Fill':'#1e293b','quadrant4Fill':'#3b0764','quadrant1TextFill':'#e0e7ff','quadrant2TextFill':'#cffafe','quadrant3TextFill':'#fef3c7','quadrant4TextFill':'#f3e8ff','quadrantTitleFill':'#f9fafb','quadrantXAxisTextFill':'#cbd5e1','quadrantYAxisTextFill':'#cbd5e1','quadrantPointFill':'#fbbf24','quadrantPointTextFill':'#0f172a'}}}%%
quadrantChart
  title Install cost vs. control
  x-axis "Zero install" --> "Heavy install"
  y-axis "Delegated crypto" --> "Hands-on crypto"
  quadrant-1 "Power tools"
  quadrant-2 "Best for CI / scripts"
  quadrant-3 "Smallest surface"
  quadrant-4 "Typed & explicit"
  "Bash (gh)": [0.15, 0.15]
  "Deno": [0.18, 0.78]
  "Python": [0.55, 0.72]
  "Node TS": [0.85, 0.82]
```

## ✦ What happens on the wire

```mermaid
%%{init: {'theme':'base','themeVariables':{'fontFamily':'ui-monospace, SFMono-Regular, Menlo, monospace','actorBkg':'#1e1b4b','actorBorder':'#a78bfa','actorTextColor':'#ede9fe','signalColor':'#c084fc','signalTextColor':'#f3e8ff','noteBkgColor':'#064e3b','noteTextColor':'#d1fae5','noteBorderColor':'#34d399'}}}%%
sequenceDiagram
  autonumber
  participant U as You
  participant S as Script
  participant L as libsodium
  participant G as GitHub API

  U->>S: ./env-to-gh-secrets … KEY1 KEY2
  S->>S: parse .env  ·  filter requested keys
  S->>U: header + masked token + key list
  U->>S: y  (confirmation)
  S->>G: GET /repos/{o}/{r}/actions/secrets/public-key
  G-->>S: { key, key_id }
  loop per requested key
    S->>L: crypto_box_seal(value, key)
    L-->>S: ciphertext (base64)
    S->>G: PUT /secrets/{name} { encrypted_value, key_id }
    G-->>S: 201/204
    S->>U: ✓ NAME set (N bytes)
  end
  Note over S,G: Bash variant collapses steps 5–9<br/>into a single `gh secret set` call.
```

## ✦ Shared CLI contract

```
   ┌──────────────────────────────────────────────────────────────────┐
   │  $ tool  [KEYS...]  -f FILE  -r OWNER/REPO  -t TOKEN  -y -n -h   │
   └──────────────────────────────────────────────────────────────────┘

   KEYS              positional names; omit to push every key
   -f, --file        env file path                  (default: .env)
   -r, --repo        target repo                    (default: detect)
   -t, --token       GitHub PAT (Py/TS/Deno only)   (default: $GITHUB_TOKEN)
   -y, --yes         skip confirmation
   -n, --dry-run     preview only
   -h, --help        usage
```

**Per-key output**

```
   ✓ NAME set (N bytes)         ← written
   · NAME would set (N bytes)   ← dry run
   ✗ NAME missing               ← not in env file
```

Exit code is **non-zero** if any requested key was missing, even when all
others were written successfully.

## ✦ Env-file parser (identical across all four)

```mermaid
%%{init: {'theme':'base','themeVariables':{'primaryColor':'#1e293b','primaryBorderColor':'#fbbf24','primaryTextColor':'#fef3c7','lineColor':'#fbbf24','fontFamily':'ui-monospace, SFMono-Regular, Menlo, monospace'}}}%%
flowchart TD
  L["raw line"] --> T{leading<br/>whitespace<br/>only or<br/># comment?}
  T -- yes --> SKIP1((skip)):::skip
  T -- no --> R{matches<br/>^[A-Za-z_]\w*=… ?}
  R -- no --> SKIP2((skip)):::skip
  R -- yes --> Q{value wrapped<br/>in matching<br/>'...' or &quot;...&quot; ?}
  Q -- yes --> STRIP[strip 1 quote layer]:::ok
  Q -- no --> KEEP[keep value verbatim]:::ok
  STRIP --> OUT(["KEY → VALUE<br/>logged only as<br/>name + byte length"]):::store
  KEEP --> OUT

  classDef skip fill:#0f172a,stroke:#64748b,color:#94a3b8
  classDef ok fill:#064e3b,stroke:#34d399,color:#d1fae5
  classDef store fill:#3b0764,stroke:#c084fc,color:#f3e8ff,stroke-width:2px
```

| Rule | Example | Result |
|---|---|---|
| Skip blank lines and `#` comments (leading whitespace OK) | `   # foo`     | ignored |
| Key must match `^[A-Za-z_][A-Za-z0-9_]*=`                 | `1BAD=x`       | ignored |
| Strip one layer of matching `"` or `'` quotes             | `K="hi there"` | `K=hi there` |
| Embedded `=` preserved                                    | `K=a=b=c`      | `K=a=b=c` |
| Empty value allowed                                       | `K=`           | `K=` (0 bytes) |

## ✦ Safety guarantees

```
┌──────────────────────────────────────────────────────────────────┐
│  🔒  Values never touch stdout, stderr, log files, or argv       │
│  🔒  Bash pipes via stdin  →  values never appear in `ps`        │
│  🔒  Py/TS/Deno encrypt locally  →  only ciphertext on the wire  │
│  🔒  Tokens previewed as  ghp_***(40 chars)                      │
│  🔒  401 → hint about missing  "Secrets: read & write"  scope    │
│  🔒  Idempotent  →  re-running just overwrites                   │
└──────────────────────────────────────────────────────────────────┘
```

## ✦ When to use which

| Situation | Pick |
|---|---|
| You already have `gh` installed and authenticated   | 🟢 **Bash** — smallest, simplest |
| Python is your team's default scripting language    | 🐍 **Python** |
| You're already in a Node project / want strict typing | 🟦 **Node TS** |
| Single-file, zero-install, runs in CI without a package manager | 🦕 **Deno** |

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

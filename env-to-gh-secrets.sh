#!/usr/bin/env bash
# usage: ./env-to-gh-secrets.sh KEY1 KEY2 --repo owner/name   (requires: gh CLI, logged in)
set -euo pipefail

usage() {
  cat <<'EOF'
Usage: env-to-gh-secrets.sh [KEYS...] [-f FILE] [-r OWNER/REPO] [-y] [-n] [-h]

Pushes selected KEY=VALUE pairs from a .env file into a GitHub repo's
Actions secrets via the gh CLI. With no KEYS, pushes every well-formed
key in the file.

  -f, --file PATH      env file path (default: .env)
  -r, --repo SLUG      target repo (default: detect from current git repo)
  -y, --yes            skip confirmation
  -n, --dry-run        preview only
  -h, --help           this help
EOF
}

file=".env"
repo=""
assume_yes=0
dry_run=0
keys=()

while [[ $# -gt 0 ]]; do
  case "$1" in
    -f|--file) file="${2:?--file needs a path}"; shift 2 ;;
    -r|--repo) repo="${2:?--repo needs owner/name}"; shift 2 ;;
    -y|--yes) assume_yes=1; shift ;;
    -n|--dry-run) dry_run=1; shift ;;
    -h|--help) usage; exit 0 ;;
    --) shift; while [[ $# -gt 0 ]]; do keys+=("$1"); shift; done ;;
    -*) echo "unknown flag: $1" >&2; exit 2 ;;
    *) keys+=("$1"); shift ;;
  esac
done

command -v gh >/dev/null 2>&1 || { echo "gh CLI not installed" >&2; exit 1; }
gh auth status >/dev/null 2>&1 || { echo "gh not authenticated; run: gh auth login" >&2; exit 1; }
[[ -f "$file" ]] || { echo "env file not found: $file" >&2; exit 1; }

if [[ -z "$repo" ]]; then
  repo="$(gh repo view --json nameWithOwner -q .nameWithOwner 2>/dev/null || true)"
fi
[[ -n "$repo" ]] || { echo "could not determine repo; pass --repo owner/name" >&2; exit 1; }

names=(); vals=()
while IFS= read -r line || [[ -n "$line" ]]; do
  trimmed="${line#"${line%%[![:space:]]*}"}"
  [[ -z "$trimmed" || "$trimmed" == \#* ]] && continue
  [[ "$trimmed" =~ ^([A-Za-z_][A-Za-z0-9_]*)=(.*)$ ]] || continue
  name="${BASH_REMATCH[1]}"
  val="${BASH_REMATCH[2]}"
  if [[ ${#val} -ge 2 ]]; then
    first="${val:0:1}"; last="${val: -1}"
    if [[ ( "$first" == '"' && "$last" == '"' ) || ( "$first" == "'" && "$last" == "'" ) ]]; then
      val="${val:1:${#val}-2}"
    fi
  fi
  names+=("$name"); vals+=("$val")
done < "$file"

if [[ ${#keys[@]} -eq 0 ]]; then
  if [[ ${#names[@]} -gt 0 ]]; then keys=("${names[@]}"); fi
fi

echo "repo:     $repo"
echo "env:      $file"
if [[ ${#keys[@]} -gt 0 ]]; then echo "keys:     ${keys[*]}"; else echo "keys:     <none>"; fi
[[ "$dry_run" -eq 1 ]] && echo "mode:     DRY RUN"

if [[ "$assume_yes" -eq 0 && "$dry_run" -eq 0 ]]; then
  printf 'Push to %s? [y/N] ' "$repo"
  read -r reply
  [[ "$reply" == "y" || "$reply" == "Y" ]] || { echo "aborted"; exit 1; }
fi

missing=0
for key in "${keys[@]}"; do
  idx=-1
  for i in "${!names[@]}"; do
    if [[ "${names[$i]}" == "$key" ]]; then idx=$i; break; fi
  done
  if [[ "$idx" -lt 0 ]]; then
    echo "✗ $key missing"
    missing=$((missing+1))
    continue
  fi
  val="${vals[$idx]}"
  bytes=${#val}
  if [[ "$dry_run" -eq 1 ]]; then
    echo "· $key would set ($bytes bytes)"
  else
    printf '%s' "$val" | gh secret set "$key" --repo "$repo" >/dev/null
    echo "✓ $key set ($bytes bytes)"
  fi
done

echo "Verify: gh secret list --repo $repo"
[[ "$missing" -eq 0 ]] || exit 1

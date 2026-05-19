// deno run --allow-read --allow-net=api.github.com --allow-env env-to-gh-secrets-deno.ts SUPABASE_URL --repo owner/name
import sodium from "https://esm.sh/libsodium-wrappers@0.7.15";

const API = "https://api.github.com";
const KEY_RE = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/;
const REMOTE_RE = /(?:git@github\.com:|https?:\/\/(?:[^@/]+@)?github\.com\/)([^/]+)\/([^/.]+?)(?:\.git)?\/?$/;

interface Args {
  keys: string[];
  file: string;
  repo: string | null;
  token: string | null;
  yes: boolean;
  dry: boolean;
}

function usage(): void {
  console.log(
    "Usage: deno run --allow-read --allow-net=api.github.com --allow-env env-to-gh-secrets-deno.ts \\\n" +
      "         [KEYS...] [-f FILE] [-r OWNER/REPO] [-t TOKEN] [-y] [-n] [-h]\n\n" +
      "  -f, --file PATH      env file path (default: .env)\n" +
      "  -r, --repo SLUG      target repo (default: detect from .git/config)\n" +
      "  -t, --token TOKEN    GitHub PAT (default: $GITHUB_TOKEN)\n" +
      "  -y, --yes            skip confirmation\n" +
      "  -n, --dry-run        preview only\n" +
      "  -h, --help           this help",
  );
}

function die(msg: string, code = 1): never {
  console.error(msg);
  Deno.exit(code);
}

function parseArgs(av: string[]): Args {
  const a: Args = { keys: [], file: ".env", repo: null, token: null, yes: false, dry: false };
  for (let i = 0; i < av.length; i++) {
    const x = av[i];
    if (x === "-h" || x === "--help") { usage(); Deno.exit(0); }
    else if (x === "-f" || x === "--file") a.file = av[++i] ?? die("--file needs a path", 2);
    else if (x === "-r" || x === "--repo") a.repo = av[++i] ?? die("--repo needs owner/name", 2);
    else if (x === "-t" || x === "--token") a.token = av[++i] ?? die("--token needs a value", 2);
    else if (x === "-y" || x === "--yes") a.yes = true;
    else if (x === "-n" || x === "--dry-run") a.dry = true;
    else if (x === "--") { a.keys.push(...av.slice(i + 1)); break; }
    else if (x.startsWith("-")) die(`unknown flag: ${x}`, 2);
    else a.keys.push(x);
  }
  return a;
}

async function detectRepo(): Promise<string | null> {
  let cfg: string;
  try { cfg = await Deno.readTextFile(".git/config"); } catch { return null; }
  let inOrigin = false;
  for (const raw of cfg.split("\n")) {
    const s = raw.trim();
    if (s.startsWith("[") && s.endsWith("]")) { inOrigin = s === '[remote "origin"]'; continue; }
    if (inOrigin && s.startsWith("url")) {
      const eq = s.indexOf("=");
      if (eq < 0) continue;
      const url = s.slice(eq + 1).trim();
      const m = REMOTE_RE.exec(url);
      if (m) return `${m[1]}/${m[2]}`;
    }
  }
  return null;
}

async function parseEnv(file: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const text = await Deno.readTextFile(file);
  for (const raw of text.split("\n")) {
    const line = raw.replace(/^\s+/, "");
    if (!line || line.startsWith("#")) continue;
    const m = KEY_RE.exec(line);
    if (!m) continue;
    let val = m[2];
    if (val.length >= 2) {
      const f = val[0], l = val[val.length - 1];
      if ((f === '"' && l === '"') || (f === "'" && l === "'")) val = val.slice(1, -1);
    }
    out.set(m[1], val);
  }
  return out;
}

function maskToken(t: string): string {
  return t ? `${t.slice(0, 4)}***(${t.length} chars)` : "<empty>";
}

async function prompt(q: string): Promise<string> {
  await Deno.stdout.write(new TextEncoder().encode(q));
  const buf = new Uint8Array(64);
  const n = await Deno.stdin.read(buf);
  if (n === null) return "";
  return new TextDecoder().decode(buf.subarray(0, n)).trim();
}

async function gh(method: string, url: string, token: string, body?: unknown): Promise<Response> {
  const r = await fetch(url, {
    method,
    headers: {
      "Authorization": `Bearer ${token}`,
      "Accept": "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  if (r.status === 401) die("401 unauthorized — token may lack 'Secrets: read & write' scope");
  if (!r.ok) {
    const text = await r.text();
    die(`GitHub API ${method} ${url} -> ${r.status}: ${text.slice(0, 200)}`);
  }
  return r;
}

async function main(): Promise<void> {
  const a = parseArgs(Deno.args);
  const token = a.token ?? Deno.env.get("GITHUB_TOKEN") ?? null;
  if (!token) die("no token; pass --token or set GITHUB_TOKEN");

  let envMap: Map<string, string>;
  try { envMap = await parseEnv(a.file); }
  catch { return die(`env file not found: ${a.file}`); }

  const repo = a.repo ?? (await detectRepo());
  if (!repo || !repo.includes("/")) die("could not determine repo; pass --repo owner/name");

  const keys = a.keys.length > 0 ? a.keys : [...envMap.keys()];

  console.log(`repo:     ${repo}`);
  console.log(`env:      ${a.file}`);
  console.log(`token:    ${maskToken(token)}`);
  console.log(`keys:     ${keys.length ? keys.join(" ") : "<none>"}`);
  if (a.dry) console.log("mode:     DRY RUN");

  if (!a.yes && !a.dry) {
    const reply = await prompt(`Push to ${repo}? [y/N] `);
    if (reply !== "y" && reply !== "Y") die("aborted");
  }

  await sodium.ready;
  const [owner, name] = repo.split("/", 2);

  const pkResp = await gh("GET", `${API}/repos/${owner}/${name}/actions/secrets/public-key`, token);
  const pkInfo = await pkResp.json() as { key: string; key_id: string };
  const pkBytes = sodium.from_base64(pkInfo.key, sodium.base64_variants.ORIGINAL);

  let missing = 0;
  for (const k of keys) {
    const val = envMap.get(k);
    if (val === undefined) { console.log(`✗ ${k} missing`); missing++; continue; }
    const bytes = new TextEncoder().encode(val).length;
    if (a.dry) { console.log(`· ${k} would set (${bytes} bytes)`); continue; }
    const ciphertext = sodium.crypto_box_seal(sodium.from_string(val), pkBytes);
    const encrypted_value = sodium.to_base64(ciphertext, sodium.base64_variants.ORIGINAL);
    await gh(
      "PUT",
      `${API}/repos/${owner}/${name}/actions/secrets/${k}`,
      token,
      { encrypted_value, key_id: pkInfo.key_id },
    );
    console.log(`✓ ${k} set (${bytes} bytes)`);
  }

  console.log(`Verify: gh secret list --repo ${repo}`);
  Deno.exit(missing > 0 ? 1 : 0);
}

main().catch((e: unknown) => die(e instanceof Error ? e.message : String(e)));

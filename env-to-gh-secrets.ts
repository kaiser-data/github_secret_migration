// npm i @octokit/rest libsodium-wrappers @types/libsodium-wrappers   # then: tsx env-to-gh-secrets.ts SUPABASE_URL --repo owner/name
import { readFile } from "node:fs/promises";
import { createInterface } from "node:readline/promises";
import { stdin, stdout, argv, env, exit } from "node:process";
import { Octokit } from "@octokit/rest";
import sodium from "libsodium-wrappers";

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
    "Usage: env-to-gh-secrets.ts [KEYS...] [-f FILE] [-r OWNER/REPO] [-t TOKEN] [-y] [-n] [-h]\n\n" +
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
  exit(code);
}

function parseArgs(av: string[]): Args {
  const a: Args = { keys: [], file: ".env", repo: null, token: null, yes: false, dry: false };
  for (let i = 0; i < av.length; i++) {
    const x = av[i];
    if (x === "-h" || x === "--help") { usage(); exit(0); }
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
  try { cfg = await readFile(".git/config", "utf8"); } catch { return null; }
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
  const text = await readFile(file, "utf8");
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

function isApiError(e: unknown): e is { status: number; message: string } {
  return typeof e === "object" && e !== null && "status" in e && "message" in e;
}

async function main(): Promise<void> {
  const a = parseArgs(argv.slice(2));
  const token = a.token ?? env.GITHUB_TOKEN ?? null;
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
    const rl = createInterface({ input: stdin, output: stdout });
    const reply = (await rl.question(`Push to ${repo}? [y/N] `)).trim();
    rl.close();
    if (reply !== "y" && reply !== "Y") die("aborted");
  }

  await sodium.ready;
  const [owner, name] = repo.split("/", 2);
  const octokit = new Octokit({ auth: token });

  let pubKey: string, keyId: string;
  try {
    const { data } = await octokit.rest.actions.getRepoPublicKey({ owner, repo: name });
    pubKey = data.key; keyId = data.key_id;
  } catch (e: unknown) {
    if (isApiError(e) && e.status === 401) die("401 unauthorized — token may lack 'Secrets: read & write' scope");
    if (isApiError(e)) die(`GitHub API ${e.status}: ${e.message}`);
    throw e;
  }

  const pkBytes = sodium.from_base64(pubKey, sodium.base64_variants.ORIGINAL);

  let missing = 0;
  for (const k of keys) {
    const val = envMap.get(k);
    if (val === undefined) { console.log(`✗ ${k} missing`); missing++; continue; }
    const bytes = Buffer.byteLength(val, "utf8");
    if (a.dry) { console.log(`· ${k} would set (${bytes} bytes)`); continue; }
    const ciphertext = sodium.crypto_box_seal(sodium.from_string(val), pkBytes);
    const encrypted_value = sodium.to_base64(ciphertext, sodium.base64_variants.ORIGINAL);
    try {
      await octokit.rest.actions.createOrUpdateRepoSecret({
        owner, repo: name, secret_name: k, encrypted_value, key_id: keyId,
      });
      console.log(`✓ ${k} set (${bytes} bytes)`);
    } catch (e: unknown) {
      if (isApiError(e) && e.status === 401) die("401 unauthorized — token may lack 'Secrets: read & write' scope");
      if (isApiError(e)) die(`GitHub API ${e.status}: ${e.message}`);
      throw e;
    }
  }

  console.log(`Verify: gh secret list --repo ${repo}`);
  exit(missing > 0 ? 1 : 0);
}

main().catch((e: unknown) => die(e instanceof Error ? e.message : String(e)));

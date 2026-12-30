#!/usr/bin/env node
// Command line access for scripts and coding agents. Prints JSON on stdout.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { check, fail, readJson, run, sha256, writeJson } from "./util.mjs";

const HELP = `Managr: send finished videos to your channels.

  managr setup                 First run: create .env, check tools, save an API key
  managr connect URL           Save a key for a running Managr (reads the key from stdin)
  managr doctor                Check the connection
  managr channels              List channels
  managr send FILE [options]   Send a finished MP4, MOV or WebM
  managr status VIDEO_ID       Show a video's posts and links

Options for send:
  --context TEXT         Facts the copy should use
  --context-file FILE    The same, read from a file
  --title TEXT
  --description TEXT     With a title, used instead of writing the copy
  --tags a,b
  --channels a,b         Names or IDs. Default: channels that take unassigned videos
  --publish-at TIME      ISO 8601. Default: the next free slot
  --external-id ID       Your own ID. Sending it twice never posts twice

MANAGR_URL and MANAGR_KEY override the saved connection.
Results are JSON on stdout. Errors go to stderr with exit code 1.
`;

const root = path.join(import.meta.dirname, "..");
const configFile = path.join(
  process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"),
  "managr",
  "cli.json",
);
const print = (data) => console.log(JSON.stringify(data, null, 2));

function connection() {
  const saved = readJson(configFile, {});
  const url = process.env.MANAGR_URL || saved.url;
  // A saved key only ever goes to the address it was saved for.
  const key = process.env.MANAGR_KEY || (url === saved.url ? saved.key : "");
  check(url && key, "Not connected. Run `managr setup`, or set MANAGR_URL and MANAGR_KEY.");
  return { url, key };
}
async function call(route, options = {}, { url, key } = connection()) {
  let res;
  try {
    res = await fetch(new URL("/api/v1/" + route, url), {
      ...options,
      headers: { Authorization: "Bearer " + key },
    });
  } catch (e) {
    throw fail(`Cannot reach Managr at ${url} (${e.cause?.code || e.message}). Is it running?`);
  }
  const body = await res.json().catch(() => null);
  check(res.ok && body, body?.error || "Managr answered with HTTP " + res.status + ".");
  return body;
}

async function setup() {
  process.chdir(root);
  check(fs.existsSync("node_modules/express"), "Run `npm install` in " + path.resolve(root) + " first.");
  for (const tool of ["ffmpeg", "ffprobe"])
    await run(tool, ["-version"]).catch(() => {
      throw fail(tool + " is missing. Install ffmpeg, then run this again.");
    });
  if (!fs.existsSync(".env")) {
    fs.copyFileSync(".env.example", ".env");
    fs.chmodSync(".env", 0o600);
  }
  process.loadEnvFile(".env");
  const env = process.env;
  const host = !env.HOST || env.HOST === "0.0.0.0" ? "127.0.0.1" : env.HOST;
  const url = `http://${host}:${env.PORT || 4000}`;
  const authFile = path.resolve(env.DATA_DIR || "data", "auth.json");
  const auth = readJson(authFile, {});
  const saved = readJson(configFile, {});
  const works = saved.url === url && auth.keys?.some((k) => k.hash === sha256(saved.key));
  if (!works) {
    check(
      !saved.key || saved.url === url,
      `${configFile} already connects to ${saved.url}. Move it away to connect to this install instead.`,
    );
    // A running server holds the keys in memory and would overwrite a new one.
    const running = await fetch(url, { signal: AbortSignal.timeout(3000) }).then(() => true, () => false);
    check(
      !running,
      `Something is already running at ${url}. If it is Managr, stop it and run setup again, or create a key under Sources and run \`managr connect ${url}\`.`,
    );
    const { newKey } = await import("./auth.mjs");
    const { token, record } = newKey("Command line");
    writeJson(authFile, { ...auth, keys: [...(auth.keys || []), record] });
    writeJson(configFile, { url, key: token });
  }
  print({
    ok: true,
    url,
    connection: configFile,
    writes_copy: !!env.ANTHROPIC_API_KEY,
    makes_subtitles: !!env.TRANSCRIBE_URL,
    next: `Start Managr with \`npm start\` in ${path.resolve(root)}, then open ${env.PUBLIC_URL || url}`,
  });
}

async function connect(address) {
  check(URL.canParse(address || ""), "Give Managr's address, like https://managr.example.com.");
  const url = new URL(address).origin;
  if (process.stdin.isTTY) console.error("Paste the API key and press Enter:");
  let key = "";
  for await (const chunk of process.stdin) {
    key += chunk;
    if (key.includes("\n")) break;
  }
  key = key.trim();
  check(key, "No key received.");
  const channels = await call("channels", {}, { url, key });
  writeJson(configFile, { url, key });
  print({ ok: true, url, connection: configFile, channels });
}

async function send(file, o) {
  check(file, "Name the video file to send.");
  check(fs.statSync(file, { throwIfNoEntry: false })?.isFile(), "No such file: " + file);
  check(!(o.context && o["context-file"]), "Use --context or --context-file, not both.");
  check(!o.description || o.title, "Add --title when you use --description.");
  const context = o["context-file"] ? fs.readFileSync(o["context-file"], "utf8") : o.context;
  const form = new FormData();
  const fields = {
    context,
    title: o.title,
    description: o.description,
    tags: o.tags,
    channels: o.channels,
    publish_at: o["publish-at"],
    external_id: o["external-id"],
  };
  for (const [name, value] of Object.entries(fields)) if (value) form.set(name, value);
  form.set("video", await fs.openAsBlob(file), path.basename(file));
  print(await call("videos", { method: "POST", body: form }));
}

const text = { type: "string" };
try {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: "boolean", short: "h" },
      context: text,
      "context-file": text,
      title: text,
      description: text,
      tags: text,
      channels: text,
      "publish-at": text,
      "external-id": text,
    },
  });
  const [command, target, ...extra] = positionals;
  check(!extra.length, "Unexpected argument: " + extra[0] + ". Quote text that has spaces.");
  if (values.help || !command) console.log(HELP);
  else if (command === "setup") await setup();
  else if (command === "connect") await connect(target);
  else if (command === "doctor") {
    const channels = await call("channels");
    print({ ok: true, url: connection().url, channels });
  } else if (command === "channels") print(await call("channels"));
  else if (command === "send") await send(target, values);
  else if (command === "status") {
    check(target, "Name the video ID.");
    print(await call("videos/" + encodeURIComponent(target)));
  } else throw fail("Unknown command: " + command + ". Try --help.");
} catch (e) {
  console.error("Error: " + e.message);
  process.exitCode = 1;
}

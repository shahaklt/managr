import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile, execFileSync } from "node:child_process";
import { DateTime } from "luxon";
import { openStore } from "../src/store.mjs";
import { pipeline } from "../src/pipeline.mjs";
import { createApp } from "../src/app.mjs";
import { watchInbox } from "../src/inbox.mjs";
import { newChannel, updateChannel } from "../src/channels.mjs";
import { nextSlot } from "../src/schedule.mjs";
import { plainText, tidy, writeCopy } from "../src/captions.mjs";
import { chunks } from "../src/tiktok.mjs";
import { youtube } from "../src/youtube.mjs";
import * as media from "../src/media.mjs";

const PASSWORD = "correct horse battery";
const folder = () => fs.mkdtempSync(path.join(os.tmpdir(), "managr-test-"));
let made = 0;
function clip(dir, name = "clip.mp4") {
  const file = path.join(dir, name);
  // A new color each time, so every file is a different video.
  const color = "0x" + (++made * 1234567 % 0xffffff).toString(16).padStart(6, "0");
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", `color=${color}:s=90x160:d=1`, "-pix_fmt", "yuv420p", file]);
  return file;
}
async function rig({ publish, writeCopy: write } = {}) {
  const dir = folder();
  fs.mkdirSync(path.join(dir, "tmp"));
  const store = openStore(dir);
  const calls = [];
  const platforms = {
    youtube: {
      publish: async (a) => {
        calls.push(a.post.title);
        return publish ? publish(a) : (a.sending(), { status: "posted", remoteId: "abc", url: "https://youtu.be/abc" });
      },
      subtitles: async () => calls.push("subtitles"),
      edit: async (a) => calls.push("edit " + a.copy.title),
      authorize: (app, redirect, state) => "https://example.com/?state=" + state,
      connect: async () => ({ accountId: "UC1", name: "Main", auth: { refresh: "hidden-token" } }),
    },
  };
  const work = pipeline(store, {
    platforms,
    log: () => {},
    tools: {
      ...media,
      transcribe: async () => "1\n00:00:00,000 --> 00:00:01,000\nHello there",
      writeCopy: write || (async ({ channel }) => ({ title: "Copy for " + channel.name, description: "Text", tags: ["one"] })),
    },
  });
  const channel = (over) => {
    const c = { ...newChannel("youtube", { accountId: "x", name: "Main", auth: { refresh: "hidden-token" } }, "UTC"), ...over };
    store.db.channels.push(c);
    return c;
  };
  const send = async (extra) => {
    const out = await work.add({ file: clip(path.join(dir, "tmp")), filename: "clip.mp4", source: "test", ...extra });
    await work.settled();
    return out.video;
  };
  return { dir, store, work, platforms, calls, channel, send };
}

test("review mode waits, then approval posts at the slot", async () => {
  const { work, calls, channel, send } = await rig();
  channel();
  const [post] = (await send()).posts;
  assert.equal(post.status, "review");
  assert.equal(post.title, "Copy for Main");
  work.approve(post.id);
  assert.equal(post.status, "scheduled");
  await work.tick();
  assert.deepEqual(calls, [], "nothing goes out before its time");
  work.approve(post.id, { now: true });
  await work.tick();
  assert.equal(post.status, "posted");
  await work.tick();
  assert.equal(calls.length, 1, "posted once");
  await work.edit(post.id, { title: "Better", description: "", tags: "" });
  assert.equal(calls.at(-1), "edit Better");
});

test("automatic mode takes separate slots", async () => {
  const { channel, send } = await rig();
  channel({ mode: "auto" });
  const a = await send(), b = await send();
  assert.equal(a.posts[0].status, "scheduled");
  assert.ok(b.posts[0].at > a.posts[0].at);
});

test("automatic mode never posts when the copy failed", async () => {
  const { channel, send } = await rig({ writeCopy: async () => { throw Error("down"); } });
  channel({ mode: "auto" });
  const [post] = (await send()).posts;
  assert.equal(post.status, "review");
  assert.match(post.error, /Write this one yourself/);
});

test("copy supplied by the generator is used with the footer", async () => {
  const { channel, send } = await rig({ writeCopy: async () => assert.fail("not needed") });
  channel({ footer: "Follow", tags: ["always"] });
  const [post] = (await send({ copy: { title: "Mine", description: "Own words", tags: ["a"] } })).posts;
  assert.equal(post.description, "Own words\n\nFollow");
  assert.deepEqual(post.tags, ["a", "always"]);
});

test("a failure before sending can be retried, one after cannot", async () => {
  let sent = false;
  const { work, channel, send } = await rig({ publish: ({ sending }) => { if (sent) sending(); throw Error("cut"); } });
  channel();
  const [a] = (await send()).posts;
  work.approve(a.id, { now: true });
  await work.tick();
  assert.equal(a.status, "failed");
  sent = true;
  work.approve(a.id, { now: true });
  await work.tick();
  assert.equal(a.status, "uncertain");
  assert.throws(() => work.approve(a.id, { now: true }));
  work.settle(a.id, false);
  assert.equal(a.status, "review");
});

test("a paused channel holds its posts", async () => {
  const { work, calls, channel, send } = await rig();
  const c = channel({ paused: true });
  const [post] = (await send()).posts;
  work.approve(post.id, { now: true });
  await work.tick();
  assert.equal(calls.length, 0);
  c.paused = false;
  await work.tick();
  assert.equal(post.status, "posted");
});

test("an upload cut off by a restart is never repeated", async () => {
  const { dir, store, channel, send } = await rig();
  channel();
  const [post] = (await send()).posts;
  post.status = "uploading";
  store.save();
  assert.equal(openStore(dir).db.videos[0].posts[0].status, "uncertain");
});

test("the same video is taken once, unreadable files are reported", async () => {
  const { dir, store, work, channel } = await rig();
  channel();
  const file = clip(dir), again = path.join(dir, "again");
  fs.copyFileSync(file, again);
  const results = await Promise.all([file, again].map((f) => work.add({ file: f, filename: "clip.mp4", source: "t" })));
  assert.deepEqual(results.map((r) => r.duplicate).sort(), [false, true]);
  assert.ok(!fs.existsSync(again));
  const text = path.join(dir, "fake");
  fs.writeFileSync(text, "not a video");
  await work.add({ file: text, filename: "fake.mp4", source: "t" });
  await work.settled();
  assert.equal(store.db.videos[0].status, "failed");
});

test("the folder waits for finished files and keeps originals", async () => {
  const { dir, store, work, channel } = await rig();
  channel();
  channel({ name: "Second", takesAll: false });
  const inbox = path.join(dir, "inbox");
  const scan = watchInbox({ dir: inbox, tmp: path.join(dir, "tmp"), store, add: work.add });
  fs.writeFileSync(path.join(inbox, "a.json"), '{"title":"From folder","channels":["Second"]}');
  clip(inbox, "a.mp4");
  await scan();
  assert.equal(store.db.videos.length, 0);
  await scan();
  await scan();
  assert.equal(store.db.videos.length, 1);
  assert.equal(store.db.videos[0].posts[0].channelName, "Second");
  assert.ok(fs.existsSync(path.join(inbox, "a.mp4")));
  await work.settled();
});

test("next slot follows time zone, days and taken times", () => {
  const c = { timezone: "America/New_York", days: [1], slots: ["18:00", "09:00"] };
  const now = Date.parse("2026-03-06T12:00:00Z");
  const first = nextSlot(c, [], now);
  assert.equal(DateTime.fromMillis(first, { zone: c.timezone }).toISO(), "2026-03-09T09:00:00.000-04:00");
  assert.equal(nextSlot(c, [first], now) - first, 9 * 3600000);
  assert.throws(() => nextSlot({ ...c, slots: [] }, [], now));
});

test("copy fits platform limits", () => {
  const t = tidy({ title: "<b>" + "x".repeat(200), description: "é".repeat(4000), tags: ["#a", "A", ...Array.from({ length: 90 }, (_, i) => "long tag " + i)] });
  assert.equal(t.title.length, 100);
  assert.ok(Buffer.byteLength(t.description) <= 4900);
  assert.equal(t.tags[0], "a");
  assert.ok(t.tags.map((x) => `"${x}"`).join(",").length <= 500);
  assert.equal(plainText("1\n00:00:00,000 --> 00:00:01,000\nHi\n\n2\n00:00:01,000 --> 00:00:02,000\nyou"), "Hi you");
});

test("Claude's copy is only used when it finished", async () => {
  const video = { duration: 5, width: 1, height: 2, title: "t", context: "" };
  const args = (reply) => ({ channel: { platform: "youtube", name: "n", brief: "" }, video, stills: [], client: { messages: { create: async () => reply } } });
  const content = [{ type: "text", text: '{"title":"T","description":"D","tags":["x"]}' }];
  assert.equal((await writeCopy(args({ stop_reason: "end_turn", content }))).title, "T");
  await assert.rejects(writeCopy(args({ stop_reason: "refusal", content: [] })));
});

test("TikTok pieces cover the whole file", () => {
  assert.deepEqual(chunks(5), { chunk_size: 5, total_chunk_count: 1 });
  assert.deepEqual(chunks(105 * 1024 * 1024), { chunk_size: 10 * 1024 * 1024, total_chunk_count: 10 });
});

test("channel settings are checked", () => {
  const c = newChannel("youtube", { name: "a", auth: { refresh: "r" } }, "UTC");
  for (const bad of [{ auth: {} }, { slots: ["25:00"] }, { timezone: "Mars" }, { mode: "auto", slots: [] }, { __proto__: null, constructor: 1 }])
    assert.throws(() => updateChannel(c, bad));
  updateChannel(c, { mode: "auto", slots: ["09:30"] });
  assert.equal(c.mode, "auto");
});

test("YouTube upload reports when the video is forced private", async (t) => {
  const dir = folder(), file = clip(dir), real = globalThis.fetch, seen = [];
  t.after(() => (globalThis.fetch = real));
  globalThis.fetch = async (url, o) => {
    url = String(url);
    seen.push([url, o]);
    if (url.includes("oauth2")) return Response.json({ access_token: "t" });
    if (o.method === "POST") return new Response("", { headers: { location: "https://upload.example/1" } });
    for await (const _ of o.body);
    return Response.json({ id: "vid", status: { privacyStatus: "private" } });
  };
  let sent = 0;
  const channel = { ...newChannel("youtube", { auth: { id: "i", secret: "s", refresh: "r" } }, "UTC"), privacy: "public" };
  const out = await youtube.publish({ channel, post: { title: "T", description: "", tags: [] }, file, sending: () => sent++ });
  assert.equal(out.url, "https://youtu.be/vid");
  assert.match(out.note, /private, not public/);
  assert.equal(sent, 1);
  assert.equal(JSON.parse(seen[1][1].body).status.privacyStatus, "public");
});

test("HTTP: setup, sessions, keys, ingest and connect", async (t) => {
  const { dir, store, work, platforms } = await rig();
  let code;
  const app = createApp({ store, work, publicUrl: "http://localhost", platforms, log: (l) => (code = l.split(" ").at(-1)) });
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  t.after(() => server.close());
  const base = "http://127.0.0.1:" + server.address().port;
  let cookie = "";
  const call = (method, url, body, headers = {}) =>
    fetch(base + url, {
      method,
      redirect: "manual",
      headers: { cookie, "X-Managr": "1", ...(body && !(body instanceof FormData) ? { "Content-Type": "application/json" } : {}), ...headers },
      body: body instanceof FormData ? body : body && JSON.stringify(body),
    });
  assert.equal((await call("GET", "/")).status, 200);
  for (const url of ["/api/state", "/media/x/video", "/oauth/youtube", "/api/v1/channels"])
    assert.equal((await call("GET", url)).status, 401, url);
  assert.equal((await call("POST", "/auth/setup", { code: "nope", password: PASSWORD })).status, 401);
  assert.equal((await call("POST", "/auth/setup", { code, password: "short" })).status, 400);
  const setup = await call("POST", "/auth/setup", { code, password: PASSWORD });
  assert.equal(setup.status, 200);
  assert.match(setup.headers.get("set-cookie"), /HttpOnly.*SameSite=Lax/i);
  assert.equal((await call("POST", "/auth/setup", { code, password: PASSWORD })).status, 409);
  cookie = setup.headers.get("set-cookie").split(";")[0];
  assert.equal((await fetch(base + "/api/keys", { method: "POST", headers: { cookie } })).status, 403, "cross-site");

  await call("PUT", "/api/apps/youtube", { id: "i", secret: "very-secret" });
  const { url } = await (await call("POST", "/api/connect/youtube", { timezone: "Europe/London" })).json();
  const callback = "/oauth/youtube?code=c&state=" + new URL(url).searchParams.get("state");
  assert.match((await call("GET", callback)).headers.get("location"), /connected=1/);
  assert.match((await call("GET", callback)).headers.get("location"), /error=/, "state works once");
  assert.equal(store.db.channels[0].timezone, "Europe/London");

  const { key } = await (await call("POST", "/api/keys", { name: "gen" })).json();
  const form = () => {
    const f = new FormData();
    f.set("video", new Blob([bytes]), "new.mp4");
    f.set("external_id", "job-1");
    return f;
  };
  const bytes = fs.readFileSync(clip(dir));
  const bearer = { cookie: "", "X-Managr": "", Authorization: "Bearer " + key };
  const first = await call("POST", "/api/v1/videos", form(), bearer);
  assert.equal(first.status, 201);
  const made = await first.json();
  assert.equal((await call("POST", "/api/v1/videos", form(), bearer)).status, 200);
  await work.settled();
  assert.equal((await (await call("GET", "/api/v1/videos/" + made.id, null, bearer)).json()).posts[0].status, "review");
  assert.equal((await call("GET", `/media/${made.id}/video`, null, { Range: "bytes=0-9" })).status, 206);
  assert.equal((await call("GET", `/media/${made.id}/constructor`)).status, 404);
  assert.deepEqual(fs.readdirSync(path.join(dir, "tmp")), []);
  assert.equal((await call("GET", "/api/state", null, bearer)).status, 401, "keys cannot manage channels");

  const text = await (await call("GET", "/api/state")).text();
  for (const hidden of ["hidden-token", "very-secret", key]) assert.ok(!text.includes(hidden));
  assert.equal((await call("DELETE", "/api/videos/" + made.id)).status, 200);
  assert.ok(!fs.existsSync(path.join(dir, "videos", made.id)));
  await call("POST", "/auth/logout");
  assert.equal((await call("GET", "/api/state")).status, 401);
});

test("command line: setup, connect, send and status", async (t) => {
  const home = folder(), data = folder();
  const cli = (args, { env = {}, input = "" } = {}) =>
    new Promise((resolve) => {
      const child = execFile(
        process.execPath,
        [path.join(import.meta.dirname, "../src/cli.mjs"), ...args],
        { env: { PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: home, ...env } },
        (e, out, err) => resolve({ code: e ? e.code : 0, out, err }),
      );
      child.stdin.end(input);
    });
  // A copy, so setup cannot touch this checkout's .env.
  const copy = folder(), root = path.join(import.meta.dirname, "..");
  fs.cpSync(path.join(root, "src"), path.join(copy, "src"), { recursive: true });
  for (const f of [".env.example", "package.json"]) fs.copyFileSync(path.join(root, f), path.join(copy, f));
  fs.symlinkSync(path.join(root, "node_modules"), path.join(copy, "node_modules"));
  const { dir, store, work, channel } = await rig();
  const probe = createApp({ store, work, publicUrl: "http://localhost", log: () => {} }).listen(0, "127.0.0.1");
  await new Promise((r) => probe.once("listening", r));
  const port = String(probe.address().port);
  const setup = () =>
    new Promise((resolve) =>
      execFile(process.execPath, [path.join(copy, "src/cli.mjs"), "setup"],
        { env: { PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: home, DATA_DIR: dir, PORT: port } },
        (e, out, err) => resolve({ code: e ? e.code : 0, out, err })));
  const blocked = await setup();
  assert.equal(blocked.code, 1);
  assert.match(blocked.err, /already running/);
  await new Promise((r) => { probe.close(r); probe.closeAllConnections(); });

  const ready = await setup();
  assert.equal(ready.code, 0, ready.err);
  assert.ok(fs.existsSync(path.join(copy, ".env")));
  const config = path.join(home, "managr", "cli.json");
  const { url, key } = JSON.parse(fs.readFileSync(config, "utf8"));
  assert.equal(fs.statSync(config).mode & 0o777, 0o600);
  assert.ok(!ready.out.includes(key));
  assert.equal((await setup()).code, 0);
  assert.equal(JSON.parse(fs.readFileSync(config, "utf8")).key, key, "setup again keeps the key");

  channel();
  const server = createApp({ store, work, publicUrl: "http://localhost", log: () => {} }).listen(Number(port), "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  t.after(() => { server.close(); server.closeAllConnections(); });
  const doctor = JSON.parse((await cli(["doctor"])).out);
  assert.equal(doctor.channels[0].mode, "review");
  const file = clip(data);
  const sent = JSON.parse((await cli(["send", file, "--context", "A color", "--external-id", "j1", "--channels", "main"])).out);
  assert.equal(sent.duplicate, false);
  assert.equal(store.db.videos[0].context, "A color");
  await work.settled();
  assert.equal(JSON.parse((await cli(["send", file])).out).duplicate, true);
  assert.equal(JSON.parse((await cli(["status", sent.id])).out).posts[0].status, "review");
  const wrong = await cli(["send", file, "--channels", "nope"]);
  assert.equal(wrong.code, 1);
  assert.match(wrong.err, /No channel called nope/);
  const other = await cli(["doctor"], { env: { MANAGR_URL: "http://127.0.0.1:1" } });
  assert.match(other.err, /Not connected/, "the saved key stays with its address");
  assert.equal((await cli(["connect", url], { input: "bad\n" })).code, 1);
  fs.rmSync(config);
  assert.equal((await cli(["connect", url], { input: key + "\n" })).code, 0);
  assert.equal((await cli(["doctor"])).code, 0);
});

import fs from "node:fs";
import path from "node:path";
import express from "express";
import multer from "multer";
import { check, secret } from "./util.mjs";
import { installAuth } from "./auth.mjs";
import { newChannel, updateChannel } from "./channels.mjs";
import { nextSlot } from "./schedule.mjs";
import { request } from "./inbox.mjs";
import { TYPES } from "./pipeline.mjs";
import { youtube } from "./youtube.mjs";
import { tiktok } from "./tiktok.mjs";

const WEEK = 7 * 86400000;

export function createApp({
  store,
  work,
  publicUrl,
  inbox = "",
  maxBytes = 4096 * 1024 * 1024,
  platforms = { youtube, tiktok },
  log,
}) {
  const { db, save, dir } = store;
  const secure = publicUrl.startsWith("https:");
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", "loopback");
  app.use((req, res, next) => {
    res.set({
      "Content-Security-Policy":
        "default-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Cross-Origin-Resource-Policy": "same-origin",
      ...(secure ? { "Strict-Transport-Security": "max-age=31536000" } : {}),
    });
    if (/^\/(api|auth|oauth|media)\//.test(req.path))
      res.set("Cache-Control", "no-store");
    // Another website cannot send this header, so it cannot act as the owner.
    check(
      req.method === "GET" ||
        req.method === "HEAD" ||
        req.path.startsWith("/api/v1/") ||
        req.get("X-Managr"),
      "Request blocked.",
      403,
    );
    next();
  });
  app.use(express.json({ limit: "200kb" }));
  app.use(express.static(path.join(import.meta.dirname, "../web")));

  const auth = installAuth(app, { dir, secure, log });
  const { owner, apiKey } = auth;

  const tmp = path.join(dir, "tmp");
  const receive = multer({
    dest: tmp,
    limits: { fileSize: maxBytes, files: 1, fields: 20, fieldSize: 100000 },
    fileFilter: (req, file, done) =>
      done(null, TYPES.includes(path.extname(file.originalname).toLowerCase())),
  }).single("video");
  const addVideo = (source) => async (req, res) => {
    check(req.file, "Attach an MP4, MOV or WebM file in a field named video.");
    const { video, duplicate } = await work.add({
      ...request(req.body),
      file: req.file.path,
      filename: req.file.originalname,
      source: source(req),
    });
    res.status(duplicate ? 200 : 201).json({ ...describe(video), duplicate });
  };
  const iso = (t) => (t ? new Date(t).toISOString() : null);
  const describe = (v) => ({
    id: v.id,
    external_id: v.externalId || null,
    title: v.title,
    status: v.status,
    warning: v.warning || null,
    posts: v.posts.map((p) => ({
      id: p.id,
      channel: p.channelName,
      platform: p.platform,
      status: p.status,
      title: p.title,
      publish_at: iso(p.at),
      url: p.url || null,
      error: p.error || null,
    })),
  });

  // For video generators.
  app.post("/api/v1/videos", apiKey, receive, addVideo((req) => req.apiKey.name));
  app.get("/api/v1/videos/:id", apiKey, (req, res) =>
    res.json(describe(work.findVideo(req.params.id))),
  );
  app.get("/api/v1/channels", apiKey, (req, res) =>
    res.json(
      db.channels.map((c) => ({
        id: c.id,
        name: c.name,
        platform: c.platform,
        mode: c.mode,
        paused: c.paused,
        takes_unassigned: c.takesAll,
      })),
    ),
  );

  // For the owner.
  app.use(["/api", "/oauth", "/media"], owner);

  // Every posting time in the coming week, filled or not.
  function slots(channel) {
    const out = [];
    let at = Date.now();
    try {
      while (out.length < 100) {
        at = nextSlot(channel, out);
        if (at > Date.now() + WEEK) break;
        out.push(at);
      }
    } catch {
      /* No posting times set. */
    }
    return out;
  }
  app.get("/api/state", (req, res) =>
    res.json({
      channels: db.channels.map(({ auth: _, ...c }) => ({ ...c, week: slots(c) })),
      videos: db.videos.map(({ hash, srt, ...v }) => ({ ...v, subtitles: !!srt })),
      apps: Object.fromEntries(
        Object.keys(platforms).map((p) => [
          p,
          { ready: !!db.apps[p], redirect: publicUrl + "/oauth/" + p },
        ]),
      ),
      keys: auth.keys(),
      inbox,
      inboxErrors: Object.entries(db.seen)
        .filter(([, s]) => s.error)
        .map(([name, s]) => ({ name, error: s.error })),
      publicUrl,
      writer: !!process.env.ANTHROPIC_API_KEY,
      transcriber: !!process.env.TRANSCRIBE_URL,
    }),
  );

  app.put("/api/apps/:platform", (req, res) => {
    const { platform } = req.params;
    check(Object.hasOwn(platforms, platform), "Unknown platform.");
    const clean = (v) => String(v ?? "").trim().slice(0, 500);
    const next = { id: clean(req.body.id), secret: clean(req.body.secret) };
    check(next.id && next.secret, "Enter both the client ID and the secret.");
    db.apps[platform] = next;
    save();
    res.json({});
  });
  const pending = new Map();
  app.post("/api/connect/:platform", (req, res) => {
    const { platform } = req.params;
    const keys = Object.hasOwn(platforms, platform) && db.apps[platform];
    check(keys, "Add the app's client ID and secret first.");
    check(platform !== "tiktok" || secure, "TikTok needs Managr on an HTTPS address.");
    for (const [k, p] of pending) if (p.expires < Date.now()) pending.delete(k);
    const state = secret();
    pending.set(state, {
      platform,
      keys,
      timezone: String(req.body?.timezone || "UTC"),
      expires: Date.now() + 600000,
    });
    res.json({
      url: platforms[platform].authorize(keys, publicUrl + "/oauth/" + platform, state),
    });
  });
  app.get("/oauth/:platform", async (req, res) => {
    const { platform } = req.params;
    const p = pending.get(req.query.state);
    pending.delete(req.query.state);
    let result = "connected=1";
    try {
      check(
        p && p.platform === platform && p.expires > Date.now() && req.query.code,
        "The connection was canceled or expired. Start again.",
      );
      const account = await platforms[platform].connect(
        p.keys,
        publicUrl + "/oauth/" + platform,
        String(req.query.code),
      );
      const known = db.channels.find(
        (c) => c.platform === platform && c.accountId === account.accountId,
      );
      if (known) {
        known.auth = account.auth;
        known.error = "";
        platforms[platform].forget?.(known);
      } else {
        const channel = newChannel(platform, account, "UTC");
        try {
          updateChannel(channel, { timezone: p.timezone });
        } catch {
          /* Unknown time zone from the browser: stay on UTC. */
        }
        db.channels.push(channel);
      }
      save();
    } catch (e) {
      if (!e.status) console.error(e);
      result =
        "error=" +
        encodeURIComponent(e.status ? e.message : "Could not connect the channel.");
    }
    res.redirect("/?" + result + "#channels");
  });

  app.patch("/api/channels/:id", (req, res) => {
    const channel = db.channels.find((c) => c.id === req.params.id);
    check(channel, "That channel no longer exists.", 404);
    updateChannel(channel, req.body || {});
    save();
    res.json({});
  });
  app.delete("/api/channels/:id", (req, res) => {
    work.removeChannel(req.params.id);
    res.json({});
  });

  app.post("/api/videos", receive, addVideo(() => "upload"));
  app.delete("/api/videos/:id", (req, res) => {
    work.removeVideo(req.params.id);
    res.json({});
  });
  app.post("/api/videos/:id/posts", (req, res) => {
    work.addPost(req.params.id, req.body.channelId);
    res.json({});
  });
  const act = (fn) => async (req, res) => {
    await fn(req.params.id, req.body || {});
    res.json({});
  };
  app.patch("/api/posts/:id", act(work.edit));
  app.delete("/api/posts/:id", act(work.removePost));
  app.post("/api/posts/:id/approve", act(work.approve));
  app.post("/api/posts/:id/hold", act(work.hold));
  app.post("/api/posts/:id/rewrite", act(work.rewrite));
  app.post("/api/posts/:id/settle", act((p, b) => work.settle(p, b.live === true)));

  app.post("/api/keys", (req, res) => res.json({ key: auth.addKey(req.body.name) }));
  app.delete("/api/keys/:id", act((k) => auth.removeKey(k)));

  app.get("/media/:id/:kind", (req, res) => {
    const v = work.findVideo(req.params.id);
    const names = new Map([["video", v.file], ["still", "still-1.jpg"]]);
    const name = names.get(req.params.kind);
    check(name, "Not found.", 404);
    res.sendFile(name, { root: path.resolve(store.videoDir(v)) });
  });

  app.use((req, res) => res.status(404).json({ error: "Not found." }));
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    if (req.file) fs.rmSync(req.file.path, { force: true });
    if (err instanceof multer.MulterError) err.status = 400;
    const status = err.status || err.statusCode || 500;
    if (status >= 500 && !err.status) console.error(err);
    res.status(status).json({
      error: status === 500 ? "Something went wrong. Details are in the server log." : err.message,
    });
  });
  return app;
}

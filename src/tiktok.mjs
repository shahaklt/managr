import fs from "node:fs";
import { check, fail } from "./util.mjs";

const API = "https://open.tiktokapis.com/v2/";
const MB = 1024 * 1024;

// One piece up to 64 MB, then 10 MB pieces with the remainder on the last.
export const chunks = (size) =>
  size <= 64 * MB
    ? { chunk_size: size, total_chunk_count: 1 }
    : { chunk_size: 10 * MB, total_chunk_count: Math.floor(size / (10 * MB)) };

async function call(path, token, body) {
  const r = await fetch(API + path, {
    method: body ? "POST" : "GET",
    headers: {
      Authorization: "Bearer " + token,
      ...(body ? { "Content-Type": "application/json; charset=UTF-8" } : {}),
    },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(30000),
  });
  const out = await r.json().catch(() => ({}));
  const code = out.error?.code;
  if (!r.ok || (code && code !== "ok"))
    throw Object.assign(
      fail("TikTok: " + (out.error?.message || code || r.status), 502),
      { code },
    );
  return out.data || {};
}
async function token(form) {
  const r = await fetch(API + "oauth/token/", {
    method: "POST",
    body: new URLSearchParams(form),
    signal: AbortSignal.timeout(20000),
  });
  const out = await r.json().catch(() => ({}));
  if (!r.ok || !out.access_token)
    throw fail(
      "TikTok sign-in failed: " + (out.error_description || r.status),
      502,
    );
  return out;
}

// TikTok replaces the refresh token as it goes, so only one refresh may run
// at a time per channel.
const live = new Map();
function bearer(channel, save) {
  const now = live.get(channel.id);
  if (now && now.until > Date.now()) return now.token;
  const entry = { until: Date.now() + 60000 };
  entry.token = token({
    client_key: channel.auth.id,
    client_secret: channel.auth.secret,
    grant_type: "refresh_token",
    refresh_token: channel.auth.refresh,
  }).then(
    (t) => {
      channel.auth.refresh = t.refresh_token || channel.auth.refresh;
      save();
      entry.until = Date.now() + (t.expires_in - 300) * 1000;
      return t.access_token;
    },
    (e) => {
      live.delete(channel.id);
      throw e;
    },
  );
  live.set(channel.id, entry);
  return entry.token;
}

export const tiktok = {
  authorize: (app, redirect, state) =>
    "https://www.tiktok.com/v2/auth/authorize/?" +
    new URLSearchParams({
      client_key: app.id,
      redirect_uri: redirect,
      response_type: "code",
      scope: "user.info.basic,video.upload,video.publish",
      state,
    }),

  async connect(app, redirect, code) {
    const t = await token({
      client_key: app.id,
      client_secret: app.secret,
      redirect_uri: redirect,
      code,
      grant_type: "authorization_code",
    });
    const { user } = await call(
      "user/info/?fields=open_id,display_name",
      t.access_token,
    );
    return {
      accountId: user.open_id,
      name: user.display_name || "TikTok",
      auth: { id: app.id, secret: app.secret, refresh: t.refresh_token },
    };
  },
  forget: (channel) => live.delete(channel.id),

  async publish({ channel, post, file, save, sending }) {
    const t = await bearer(channel, save);
    const size = fs.statSync(file).size;
    const source_info = {
      source: "FILE_UPLOAD",
      video_size: size,
      ...chunks(size),
    };
    let init;
    if (channel.delivery === "direct") {
      const who = await call("post/publish/creator_info/query/", t, {});
      const wanted =
        channel.privacy === "public" ? "PUBLIC_TO_EVERYONE" : "SELF_ONLY";
      check(
        who.privacy_level_options?.includes(wanted),
        "TikTok does not allow this audience for the account.",
      );
      init = await call("post/publish/video/init/", t, {
        post_info: {
          title: [...post.description].slice(0, 2200).join(""),
          privacy_level: wanted,
          disable_duet: !!who.duet_disabled,
          disable_stitch: !!who.stitch_disabled,
          disable_comment: !!who.comment_disabled,
          is_aigc: channel.aiContent,
        },
        source_info,
      });
    } else
      init = await call("post/publish/inbox/video/init/", t, { source_info });

    sending();
    const type = { ".mov": "video/quicktime", ".webm": "video/webm" };
    const { chunk_size, total_chunk_count } = source_info;
    const fd = fs.openSync(file, "r");
    try {
      for (let i = 0; i < total_chunk_count; i++) {
        const start = i * chunk_size;
        const end = i === total_chunk_count - 1 ? size : start + chunk_size;
        const part = Buffer.alloc(end - start);
        fs.readSync(fd, part, 0, part.length, start);
        const r = await fetch(init.upload_url, {
          method: "PUT",
          headers: {
            "Content-Type": type[file.slice(file.lastIndexOf("."))] || "video/mp4",
            "Content-Range": `bytes ${start}-${end - 1}/${size}`,
          },
          body: part,
          signal: AbortSignal.timeout(600000),
        });
        check(r.ok, "TikTok refused part of the video (" + r.status + ").");
      }
    } finally {
      fs.closeSync(fd);
    }
    return { status: "processing", remoteId: init.publish_id };
  },

  async progress({ channel, post, save }) {
    const out = await call(
      "post/publish/status/fetch/",
      await bearer(channel, save),
      { publish_id: post.remoteId },
    );
    if (out.status === "PUBLISH_COMPLETE") return { status: "posted" };
    if (out.status === "SEND_TO_USER_INBOX")
      return {
        status: "posted",
        note: "In your TikTok inbox. Paste the caption and tap Post there.",
      };
    if (out.status === "FAILED")
      return {
        status: "failed",
        error: "TikTok: " + (out.fail_reason || "processing failed"),
      };
    return null;
  },
};

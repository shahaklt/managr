import fs from "node:fs";
import { check, fail } from "./util.mjs";

const API = "https://www.googleapis.com/youtube/v3/";
const UPLOAD = "https://www.googleapis.com/upload/youtube/v3/";

async function call(url, options = {}) {
  const r = await fetch(url, {
    signal: AbortSignal.timeout(30000),
    ...options,
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok)
    throw fail(
      "YouTube: " +
        (data.error?.message || data.error_description || r.status)
          .toString()
          .replace(/<[^>]*>/g, ""),
      502,
    );
  return data;
}
const token = (form) =>
  call("https://oauth2.googleapis.com/token", {
    method: "POST",
    body: new URLSearchParams(form),
  });

async function headers(channel) {
  const { access_token } = await token({
    client_id: channel.auth.id,
    client_secret: channel.auth.secret,
    refresh_token: channel.auth.refresh,
    grant_type: "refresh_token",
  });
  return { Authorization: "Bearer " + access_token };
}
const json = (h) => ({ ...h, "Content-Type": "application/json" });

export const youtube = {
  authorize: (app, redirect, state) =>
    "https://accounts.google.com/o/oauth2/v2/auth?" +
    new URLSearchParams({
      client_id: app.id,
      redirect_uri: redirect,
      response_type: "code",
      // force-ssl is what allows editing videos and adding subtitles.
      scope:
        "https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.force-ssl",
      access_type: "offline",
      prompt: "consent select_account",
      state,
    }),

  async connect(app, redirect, code) {
    const t = await token({
      client_id: app.id,
      client_secret: app.secret,
      redirect_uri: redirect,
      code,
      grant_type: "authorization_code",
    });
    check(t.refresh_token, "Google did not grant lasting access. Try again.");
    const { items } = await call(API + "channels?part=snippet&mine=true", {
      headers: { Authorization: "Bearer " + t.access_token },
    });
    check(items?.[0], "This Google account has no YouTube channel.");
    return {
      accountId: items[0].id,
      name: items[0].snippet.title,
      auth: { id: app.id, secret: app.secret, refresh: t.refresh_token },
    };
  },

  // `sending` runs right before the first byte leaves. After that point a
  // failure may still have created the video, so it must not be retried blindly.
  async publish({ channel, post, file, sending }) {
    const h = await headers(channel);
    const size = fs.statSync(file).size;
    const init = await fetch(
      UPLOAD + "videos?uploadType=resumable&part=snippet,status",
      {
        method: "POST",
        headers: {
          ...json(h),
          "X-Upload-Content-Type": "video/*",
          "X-Upload-Content-Length": String(size),
        },
        body: JSON.stringify({
          snippet: {
            title: post.title,
            description: post.description,
            tags: post.tags,
            categoryId: channel.category,
          },
          status: {
            privacyStatus: channel.privacy,
            selfDeclaredMadeForKids: channel.madeForKids,
            containsSyntheticMedia: channel.aiContent,
          },
        }),
        signal: AbortSignal.timeout(30000),
      },
    );
    const location = init.headers.get("location");
    if (!init.ok || !location) {
      const e = await init.json().catch(() => ({}));
      throw fail("YouTube: " + (e.error?.message || init.status), 502);
    }
    sending();
    const done = await call(location, {
      method: "PUT",
      headers: {
        ...h,
        "Content-Type": "video/*",
        "Content-Length": String(size),
      },
      body: fs.createReadStream(file),
      duplex: "half",
      signal: AbortSignal.timeout(3600000),
    });
    check(done.id, "YouTube did not confirm the upload.");
    // YouTube makes uploads from unaudited API projects private.
    const got = done.status?.privacyStatus;
    return {
      status: "posted",
      remoteId: done.id,
      url: "https://youtu.be/" + done.id,
      note:
        got && got !== channel.privacy
          ? `YouTube set this video to ${got}, not ${channel.privacy}.`
          : "",
    };
  },

  async subtitles({ channel, post, srt, language }) {
    const boundary = "slipway" + Date.now();
    const meta = {
      snippet: { videoId: post.remoteId, language, name: "" },
    };
    await call(UPLOAD + "captions?uploadType=multipart&part=snippet", {
      method: "POST",
      headers: {
        ...(await headers(channel)),
        "Content-Type": "multipart/related; boundary=" + boundary,
      },
      body: [
        "--" + boundary,
        "Content-Type: application/json; charset=UTF-8",
        "",
        JSON.stringify(meta),
        "--" + boundary,
        "Content-Type: application/octet-stream",
        "",
        srt,
        "--" + boundary + "--",
        "",
      ].join("\r\n"),
    });
  },

  async edit({ channel, post, copy }) {
    const h = await headers(channel);
    const { items } = await call(API + "videos?part=snippet&id=" + post.remoteId, {
      headers: h,
    });
    check(items?.[0], "This video is no longer on YouTube.");
    // The update replaces the whole snippet, so start from the current one.
    const s = items[0].snippet;
    await call(API + "videos?part=snippet", {
      method: "PUT",
      headers: json(h),
      body: JSON.stringify({
        id: post.remoteId,
        snippet: {
          categoryId: s.categoryId,
          defaultLanguage: s.defaultLanguage,
          defaultAudioLanguage: s.defaultAudioLanguage,
          ...copy,
        },
      }),
    });
  },

  async stats({ channel, ids }) {
    const h = await headers(channel);
    const videos = {};
    for (let i = 0; i < ids.length; i += 50) {
      const { items = [] } = await call(
        API + "videos?part=statistics&id=" + ids.slice(i, i + 50).join(","),
        { headers: h },
      );
      for (const { id, statistics: s } of items)
        videos[id] = {
          views: +s.viewCount || 0,
          likes: +s.likeCount || 0,
          comments: +s.commentCount || 0,
        };
    }
    const { items } = await call(API + "channels?part=statistics&mine=true", {
      headers: h,
    });
    const s = items?.[0]?.statistics || {};
    return {
      videos,
      channel: { followers: +s.subscriberCount || 0, views: +s.viewCount || 0 },
    };
  },
};

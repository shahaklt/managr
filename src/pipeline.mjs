// A video arrives, gets read and captioned, then becomes one post per channel.
import fs from "node:fs";
import path from "node:path";
import { check, fail, hashFile, id, queue } from "./util.mjs";
import * as media from "./media.mjs";
import * as captions from "./captions.mjs";
import { nextSlot } from "./schedule.mjs";
import { youtube } from "./youtube.mjs";
import { tiktok } from "./tiktok.mjs";

export const TYPES = [".mp4", ".mov", ".webm"];
const HOUR = 3600000;

export function pipeline(
  store,
  {
    platforms = { youtube, tiktok },
    tools = { ...media, ...captions },
    log = console.error,
  } = {},
) {
  const { db, save, videoDir } = store;
  const processing = queue();
  const uploads = queue();

  const channelOf = (post) => db.channels.find((c) => c.id === post.channelId);
  const fileOf = (v) => path.join(videoDir(v), v.file);
  const posts = () => db.videos.flatMap((v) => v.posts);
  function find(postId) {
    for (const video of db.videos) {
      const post = video.posts.find((p) => p.id === postId);
      if (post) return { video, post, channel: channelOf(post) };
    }
    throw fail("That post no longer exists.", 404);
  }
  const findVideo = (videoId) => {
    const video = db.videos.find((v) => v.id === videoId);
    check(video, "That video no longer exists.", 404);
    return video;
  };
  const message = (e) => {
    if (!e.status) log(e);
    return e.status ? e.message : "Something went wrong. Details are in the server log.";
  };

  function resolveChannels(wanted) {
    if (!wanted?.length) return db.channels.filter((c) => c.takesAll);
    return [
      ...new Set(
        wanted.map((w) => {
          const matches = db.channels.filter(
            (c) =>
              c.id === w || c.name.toLowerCase() === String(w).toLowerCase(),
          );
          check(matches.length, "No channel called " + String(w).slice(0, 80) + ".");
          check(
            matches.length === 1,
            "Several channels are called " + String(w).slice(0, 80) + ". Use the channel ID.",
          );
          return matches[0];
        }),
      ),
    ];
  }
  const newPost = (channel) => ({
    id: id(),
    channelId: channel.id,
    channelName: channel.name,
    platform: channel.platform,
    status: "writing",
    title: "",
    description: "",
    tags: [],
    at: null,
  });

  // Takes ownership of `file`: it is moved into the library or deleted.
  async function add({ file, filename, source, title = "", context = "", channels, externalId = "", copy, publishAt }) {
    try {
      const ext = path.extname(filename).toLowerCase();
      check(TYPES.includes(ext), "Send an MP4, MOV or WebM video.");
      check(
        [title, context, externalId].every((s) => typeof s === "string"),
        "Title, context and external ID must be text.",
      );
      check(title.length <= 200, "Keep the title under 200 characters.");
      check(context.length <= 20000, "Keep the context under 20,000 characters.");
      check(externalId.length <= 200, "Keep the external ID under 200 characters.");
      let at = null;
      if (publishAt) {
        at = Date.parse(publishAt);
        check(at, "Write publish_at as an ISO 8601 time.");
      }
      const targets = resolveChannels(channels);
      const hash = await hashFile(file);
      // No awaits between this check and the push, so two copies cannot race.
      const known = db.videos.find(
        (v) => v.hash === hash || (externalId && v.externalId === externalId),
      );
      if (known) return { video: known, duplicate: true };
      const video = {
        id: id(),
        hash,
        externalId,
        source,
        file: "video" + ext,
        filename: path.basename(filename).slice(0, 200),
        title: title || path.basename(filename, path.extname(filename)).slice(0, 200),
        context,
        copy: copy?.title ? captions.tidy(copy) : null,
        created: Date.now(),
        status: "processing",
        warning: "",
        srt: "",
        posts: targets.map((c) => ({ ...newPost(c), at })),
      };
      fs.mkdirSync(videoDir(video), { recursive: true, mode: 0o700 });
      fs.renameSync(file, fileOf(video));
      db.videos.unshift(video);
      save();
      void processing(() => prepare(video));
      return { video, duplicate: false };
    } finally {
      fs.rmSync(file, { force: true });
    }
  }

  const stillsOf = (v) =>
    [0, 1, 2, 3]
      .map((i) => path.join(videoDir(v), `still-${i}.jpg`))
      .filter((f) => fs.existsSync(f));

  async function prepare(video) {
    if (!db.videos.includes(video)) return;
    video.status = "processing";
    delete video.resume;
    video.warning = "";
    try {
      const dir = videoDir(video);
      Object.assign(video, await tools.probe(fileOf(video)));
      await tools.stills(fileOf(video), dir, video.duration);
      if (video.audio && !video.srt)
        try {
          video.srt = await tools.transcribe(fileOf(video), dir);
        } catch (e) {
          video.warning = "No subtitles: " + message(e);
        }
      video.status = "ready";
      save();
      for (const post of video.posts)
        if (post.status === "writing") await write(video, post);
    } catch (e) {
      video.status = "failed";
      video.warning = message(e);
    }
    save();
  }

  async function write(video, post) {
    const channel = channelOf(post);
    if (!channel) return;
    post.error = "";
    let written = true;
    try {
      const copy =
        video.copy ||
        (await tools.writeCopy({ channel, video, stills: stillsOf(video) }));
      Object.assign(
        post,
        captions.tidy({
          title: copy.title,
          description: [copy.description, channel.footer]
            .filter(Boolean)
            .join("\n\n"),
          tags: [...copy.tags, ...channel.tags],
        }),
      );
    } catch (e) {
      written = false;
      post.title ||= captions.tidy({ title: video.title }).title;
      post.error = "Write this one yourself: " + message(e);
    }
    post.status = "review";
    // Never post a bare file name unattended.
    if (channel.mode === "auto" && written)
      try {
        schedule(post, channel);
      } catch (e) {
        post.error = message(e);
      }
    save();
  }

  function schedule(post, channel, at = post.at) {
    const taken = posts()
      .filter(
        (p) =>
          p !== post &&
          p.channelId === channel.id &&
          ["scheduled", "uploading"].includes(p.status),
      )
      .map((p) => p.at);
    post.at = at && at > Date.now() ? at : nextSlot(channel, taken);
    post.status = "scheduled";
  }

  async function upload(video, post, channel) {
    // It may have been changed while it waited in the queue.
    if (post.status !== "scheduled" || channel.paused) return;
    let sent = false;
    post.status = "uploading";
    post.error = post.note = "";
    save();
    try {
      const result = await platforms[channel.platform].publish({
        channel,
        post,
        file: fileOf(video),
        save,
        sending: () => (sent = true),
      });
      Object.assign(post, result, { postedAt: Date.now() });
      save();
      if (channel.platform === "youtube" && video.srt)
        try {
          await platforms.youtube.subtitles({
            channel,
            post,
            srt: video.srt,
            language: channel.language,
          });
          post.subtitles = true;
        } catch (e) {
          post.note = [post.note, "Subtitles were not added: " + message(e)]
            .filter(Boolean)
            .join(" ");
        }
    } catch (e) {
      post.status = sent ? "uncertain" : "failed";
      post.error =
        message(e) +
        (sent ? " The video may still be up. Check the channel before you retry." : "");
    }
    save();
  }

  let checking = false;
  async function follow() {
    if (checking) return;
    checking = true;
    try {
      for (const post of posts()) {
        if (post.status !== "processing") continue;
        const channel = channelOf(post);
        if (!channel) continue;
        try {
          const news = await platforms[channel.platform].progress({ channel, post, save });
          if (news) Object.assign(post, news);
        } catch (e) {
          message(e);
        }
        if (post.status === "processing" && Date.now() - post.postedAt > 6 * HOUR) {
          post.status = "uncertain";
          post.error = "The platform never confirmed this post. Check the channel.";
        }
        save();
      }
    } finally {
      checking = false;
    }
  }

  const queued = new Set();
  function tick() {
    const jobs = [];
    for (const video of db.videos)
      for (const post of video.posts) {
        const channel = channelOf(post);
        if (
          post.status !== "scheduled" ||
          post.at > Date.now() ||
          !channel ||
          channel.paused ||
          queued.has(post.id)
        )
          continue;
        queued.add(post.id);
        jobs.push(
          uploads(() => upload(video, post, channel)).finally(() =>
            queued.delete(post.id),
          ),
        );
      }
    jobs.push(follow());
    return Promise.all(jobs);
  }

  async function refreshStats() {
    for (const channel of db.channels) {
      if (channel.platform !== "youtube") continue;
      const recent = posts().filter(
        (p) =>
          p.channelId === channel.id &&
          p.status === "posted" &&
          p.postedAt > Date.now() - 90 * 24 * HOUR,
      );
      try {
        const out = await platforms.youtube.stats({
          channel,
          ids: recent.map((p) => p.remoteId),
        });
        for (const p of recent) p.stats = out.videos[p.remoteId] || p.stats;
        channel.stats = out.channel;
        channel.error = "";
      } catch (e) {
        channel.error = message(e);
      }
      save();
    }
  }

  const idle = ["writing", "review", "scheduled", "failed"];
  return {
    add,
    tick,
    refreshStats,
    findVideo,
    fileOf,
    settled: () => processing(() => {}),
    resume() {
      for (const v of db.videos)
        if (v.resume || v.posts.some((p) => p.status === "writing"))
          void processing(() => prepare(v));
    },
    addPost(videoId, channelId) {
      const video = findVideo(videoId);
      const channel = db.channels.find((c) => c.id === channelId);
      check(channel, "Choose a channel.");
      check(video.status !== "failed", "This video could not be read.");
      check(
        !video.posts.some((p) => p.channelId === channelId),
        "This video already has a post for that channel.",
      );
      const post = newPost(channel);
      video.posts.push(post);
      save();
      void processing(() =>
        video.status === "ready" && post.status === "writing"
          ? write(video, post)
          : null,
      );
    },
    removeVideo(videoId) {
      const video = findVideo(videoId);
      check(video.status !== "processing", "Wait until this video has been read.");
      check(
        !video.posts.some((p) => ["uploading", "processing"].includes(p.status)),
        "Wait for the upload to finish first.",
      );
      db.videos.splice(db.videos.indexOf(video), 1);
      save();
      fs.rmSync(videoDir(video), { recursive: true, force: true });
    },
    removePost(postId) {
      const { video, post } = find(postId);
      check(idle.includes(post.status), "This post can no longer be removed.");
      video.posts.splice(video.posts.indexOf(post), 1);
      save();
    },
    approve(postId, { at, now } = {}) {
      const { post, channel } = find(postId);
      check(channel, "Connect this channel again first.");
      check(
        ["review", "scheduled", "failed"].includes(post.status),
        "This post cannot be scheduled right now.",
      );
      check(post.title, "Give the post a title first.");
      if (now) {
        post.at = Date.now();
        post.status = "scheduled";
      } else {
        const time = at ? Date.parse(at) : post.at;
        check(!at || time > Date.now(), "Choose a time in the future.");
        schedule(post, channel, time);
      }
      post.error = "";
      save();
    },
    hold(postId) {
      const { post } = find(postId);
      check(post.status === "scheduled", "This post is not scheduled.");
      post.status = "review";
      post.at = null;
      save();
    },
    // The owner looked at the channel and knows what happened.
    settle(postId, live) {
      const { post } = find(postId);
      check(post.status === "uncertain", "This post does not need checking.");
      post.status = live ? "posted" : "review";
      post.postedAt = live ? post.postedAt || Date.now() : null;
      post.at = live ? post.at : null;
      post.error = "";
      save();
    },
    rewrite(postId) {
      const { video, post } = find(postId);
      check(["review", "failed"].includes(post.status), "Move this post back to review first.");
      check(video.status === "ready", "This video is not ready.");
      video.copy = null;
      post.status = "writing";
      save();
      void processing(() => write(video, post));
    },
    async edit(postId, copy) {
      const { post, channel } = find(postId);
      const next = captions.tidy(copy);
      check(next.title, "Give the post a title.");
      if (post.status === "posted") {
        check(
          channel?.platform === "youtube" && post.remoteId,
          "Edit this post in the app where it was published.",
        );
        await platforms.youtube.edit({ channel, post, copy: next });
      } else
        check(
          ["review", "scheduled", "failed"].includes(post.status),
          "This post cannot be edited right now.",
        );
      Object.assign(post, next);
      save();
    },
    removeChannel(channelId) {
      const channel = db.channels.find((c) => c.id === channelId);
      check(channel, "That channel no longer exists.", 404);
      check(
        !posts().some(
          (p) =>
            p.channelId === channelId &&
            ["uploading", "processing"].includes(p.status),
        ),
        "Wait for the upload to finish first.",
      );
      for (const v of db.videos)
        v.posts = v.posts.filter(
          (p) => p.channelId !== channelId || !idle.includes(p.status),
        );
      db.channels.splice(db.channels.indexOf(channel), 1);
      platforms.tiktok?.forget?.(channel);
      save();
    },
  };
}

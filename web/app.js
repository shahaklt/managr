const root = document.getElementById("root");
const toast = document.getElementById("toast");
let state;

// Builds elements. Text always goes in as text, never as HTML.
function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "class") el.className = v;
    else if (k in el && k !== "list") el[k] = v;
    else el.setAttribute(k, v);
  }
  el.append(...kids.flat(9).filter((x) => x !== null && x !== undefined && x !== false && x !== ""));
  return el;
}
let toastTimer;
function say(text) {
  toast.textContent = text;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (toast.textContent = ""), 7000);
}
async function api(method, url, body) {
  const r = await fetch(url, {
    method,
    headers: { "X-Slipway": "1", ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body && JSON.stringify(body),
  });
  const data = await r.json().catch(() => ({}));
  if (r.status === 401 && !url.startsWith("/auth")) location.reload();
  if (!r.ok) throw Error(data.error || "The server did not answer.");
  return data;
}
// Runs an action from a button, then shows the new state.
const act = (fn, done) => async (e) => {
  e.preventDefault();
  const button = e.submitter || e.currentTarget;
  button.disabled = true;
  try {
    await fn(e);
    if (done) say(done);
    await refresh(true);
  } catch (err) {
    say(err.message);
  } finally {
    button.disabled = false;
  }
};

const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const when = (t) =>
  new Date(t).toLocaleString([], { weekday: "short", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
const platform = { youtube: "YouTube", tiktok: "TikTok" };
const count = (n) => Intl.NumberFormat([], { notation: "compact" }).format(n);
const field = (label, input, hint) => h("label", {}, label, input, hint && h("small", {}, hint));
const option = (value, label, current) => h("option", { value, selected: value === current }, label);
const select = (name, current, options) =>
  h("select", { name }, options.map(([v, l]) => option(v, l, current)));
const tick = (name, label, checked) =>
  h("label", { class: "tick" }, h("input", { type: "checkbox", name, checked }), label);

/* Sign in */
function gate(setup) {
  const form = h(
    "form",
    {
      onsubmit: async (e) => {
        e.preventDefault();
        const f = new FormData(form);
        try {
          await api("POST", setup ? "/auth/setup" : "/auth/login", Object.fromEntries(f));
          location.reload();
        } catch (err) {
          say(err.message);
        }
      },
    },
    h("h2", {}, setup ? "Set up Slipway" : "Sign in to Slipway"),
    setup && field("Setup code", h("input", { name: "code", required: true, autocomplete: "off" }), "Printed in the server log when Slipway starts."),
    field(
      setup ? "New password" : "Password",
      h("input", { name: "password", type: "password", required: true, minLength: setup ? 12 : 0, autocomplete: setup ? "new-password" : "current-password" }),
      setup && "12 or more characters.",
    ),
    h("button", { class: "main" }, setup ? "Create password" : "Sign in"),
  );
  root.replaceChildren(h("div", { class: "gate panel" }, form));
}

/* Posts */
const labels = {
  writing: "Writing copy",
  review: "Needs review",
  scheduled: "Scheduled",
  uploading: "Uploading",
  processing: "Processing on the platform",
  posted: "Posted",
  failed: "Failed",
  uncertain: "Check the channel",
};
const editing = new Set();

function postView(p) {
  const channel = state.channels.find((c) => c.id === p.channelId);
  const url = "/api/posts/" + p.id;
  const canEdit =
    ["review", "scheduled", "failed"].includes(p.status) ||
    (p.status === "posted" && p.platform === "youtube" && p.remoteId && channel);
  const head = h(
    "div",
    { class: "row" },
    h("strong", {}, p.channelName),
    h("span", { class: "soft" }, platform[p.platform]),
    h(
      "span",
      { class: "state push " + (["failed", "uncertain"].includes(p.status) ? "bad" : p.status === "posted" ? "good" : "soft") },
      p.status === "scheduled" ? (channel?.paused ? "Channel paused" : "Posts " + when(p.at)) : p.status === "posted" ? "Posted " + when(p.postedAt) : labels[p.status],
    ),
  );
  if (editing.has(p.id) && canEdit) {
    const form = h(
      "form",
      {
        class: "post",
        onsubmit: act(async () => {
          await api("PATCH", url, Object.fromEntries(new FormData(form)));
          editing.delete(p.id);
        }, "Saved"),
      },
      head,
      field("Title", h("input", { name: "title", value: p.title, maxLength: 100, required: true })),
      field(p.platform === "tiktok" ? "Caption" : "Description", h("textarea", { name: "description", value: p.description, rows: 5 })),
      p.platform === "youtube" && field("Tags", h("input", { name: "tags", value: p.tags.join(", ") }), "Separate with commas."),
      h(
        "div",
        { class: "row" },
        h("button", { class: "main" }, p.status === "posted" ? "Save to YouTube" : "Save"),
        h("button", { type: "button", onclick: () => (editing.delete(p.id), render()) }, "Cancel"),
      ),
    );
    return form;
  }
  const at = h("input", { type: "datetime-local", "aria-label": "Post at a set time" });
  const buttons = [];
  const add = (label, fn, cls, done) => buttons.push(h("button", { class: cls, onclick: act(fn, done) }, label));
  if (["review", "failed"].includes(p.status) && channel) {
    add(p.at > Date.now() ? "Approve for " + when(p.at) : "Approve for next slot", () => api("POST", url + "/approve", {}), "main");
    add("Post now", () => confirm("Post this to " + p.channelName + " now?") && api("POST", url + "/approve", { now: true }));
    buttons.push(
      h("details", {}, h("summary", {}, "Pick a time"), h("div", { class: "row" }, at, h("button", {
        onclick: act(() => {
          if (!at.value) throw Error("Choose a date and time.");
          return api("POST", url + "/approve", { at: new Date(at.value).toISOString() });
        }),
      }, "Schedule"))),
    );
    if (state.writer) add("Rewrite", () => api("POST", url + "/rewrite"), "plain");
  }
  if (p.status === "scheduled") add("Move back to review", () => api("POST", url + "/hold"));
  if (p.status === "uncertain") {
    add("It is live", () => api("POST", url + "/settle", { live: true }));
    add("It is not there", () => api("POST", url + "/settle", { live: false }));
  }
  if (canEdit) buttons.push(h("button", { class: "plain", onclick: () => (editing.add(p.id), render()) }, "Edit"));
  if (["review", "failed"].includes(p.status)) add("Skip channel", () => api("DELETE", url), "plain");
  return h(
    "div",
    { class: "post", id: "post-" + p.id },
    head,
    p.error && h("p", { class: "bad" }, p.error),
    p.note && h("p", {}, p.note),
    p.title && p.platform !== "tiktok" && h("p", { class: "title" }, p.title),
    p.description && h("p", { class: "text" }, p.description),
    p.tags.length > 0 && p.platform === "youtube" && p.status !== "posted" && h("p", { class: "hint" }, p.tags.join(", ")),
    p.stats && h("p", { class: "soft" }, `${count(p.stats.views)} views, ${count(p.stats.likes)} likes, ${count(p.stats.comments)} comments`),
    p.url && h("a", { href: p.url, target: "_blank", rel: "noopener" }, "Open on " + platform[p.platform]),
    buttons.length > 0 && h("div", { class: "row" }, buttons),
  );
}

function videoView(v) {
  const free = state.channels.filter((c) => !v.posts.some((p) => p.channelId === c.id));
  const pick = h("select", { "aria-label": "Channel", style: "width:auto" }, free.map((c) => option(c.id, c.name + " (" + platform[c.platform] + ")")));
  return h(
    "article",
    { class: "video" },
    h("div", { class: "media" }, h("video", { src: `/media/${v.id}/video`, poster: v.status === "ready" ? `/media/${v.id}/still` : undefined, controls: true, preload: "none", playsInline: true })),
    h(
      "div",
      { class: "body" },
      h(
        "div",
        { class: "row" },
        h("h3", {}, v.title),
        h("span", { class: "soft" }, [v.duration && Math.round(v.duration) + " s", v.subtitles && "subtitles ready", "from " + v.source].filter(Boolean).join(", ")),
        h("button", {
          class: "plain push",
          onclick: act(async () => confirm("Delete this video from Slipway? Published posts stay online.") && api("DELETE", "/api/videos/" + v.id)),
        }, "Delete"),
      ),
      v.status === "processing" && h("p", { class: "soft" }, "Reading the video…"),
      v.warning && h("p", { class: "bad" }, v.warning),
      v.posts.map(postView),
      v.status === "ready" && free.length > 0 && h("div", { class: "row" }, pick, h("button", { onclick: act(() => api("POST", `/api/videos/${v.id}/posts`, { channelId: pick.value })) }, "Add channel")),
    ),
  );
}

function weekView() {
  const days = [...Array(7)].map((_, i) => new Date(Date.now() + i * 86400000));
  const key = (t) => new Date(t).toDateString();
  return h(
    "div",
    { class: "week" },
    h(
      "table",
      {},
      h("thead", {}, h("tr", {}, h("th", {}, "Channel"), days.map((d) => h("th", {}, d.toLocaleDateString([], { weekday: "short", day: "numeric" }))))),
      h(
        "tbody",
        {},
        state.channels.map((c) => {
          const booked = state.videos.flatMap((v) => v.posts).filter((p) => p.channelId === c.id && p.status === "scheduled");
          const times = [...new Set([...c.week, ...booked.map((p) => p.at)])].sort((a, b) => a - b);
          return h(
            "tr",
            {},
            h("th", { scope: "row" }, c.name, h("small", {}, c.paused ? "Paused" : c.mode === "auto" ? "Automatic" : "Review first")),
            days.map((d) =>
              h(
                "td",
                {},
                times
                  .filter((t) => key(t) === key(d))
                  .map((t) => {
                    const post = booked.find((p) => p.at === t);
                    const time = new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
                    return post
                      ? h("a", { class: "slot full", href: "#videos", title: post.title, onclick: () => setTimeout(() => document.getElementById("post-" + post.id)?.scrollIntoView({ block: "center" })) }, time)
                      : h("span", { class: "slot" }, time);
                  }),
              ),
            ),
          );
        }),
      ),
    ),
  );
}

let uploader;
function uploadView() {
  // Kept between renders so a refresh never interrupts an upload.
  if (uploader) return uploader;
  const file = h("input", { type: "file", name: "video", accept: ".mp4,.mov,.webm", required: true });
  const bar = h("progress", { max: 1, value: 0, hidden: true });
  const go = h("button", { class: "main" }, "Upload video");
  const form = h(
    "form",
    {
      class: "drop",
      ondragover: (e) => (e.preventDefault(), form.classList.add("over")),
      ondragleave: () => form.classList.remove("over"),
      ondrop: (e) => {
        e.preventDefault();
        form.classList.remove("over");
        file.files = e.dataTransfer.files;
      },
      onsubmit: (e) => {
        e.preventDefault();
        const x = new XMLHttpRequest();
        x.open("POST", "/api/videos");
        x.setRequestHeader("X-Slipway", "1");
        x.upload.onprogress = (p) => (bar.value = p.loaded / p.total);
        x.onloadend = () => {
          bar.hidden = true;
          go.disabled = false;
          let out = {};
          try {
            out = JSON.parse(x.responseText);
          } catch {}
          if (x.status >= 400 || !x.status) return say(out.error || "The upload did not finish. Try again.");
          say(out.duplicate ? "Slipway already has this video." : "Video added");
          form.reset();
          refresh(true);
        };
        x.send(new FormData(form));
        bar.hidden = false;
        go.disabled = true;
      },
    },
    h("div", { class: "grid" }, field("Video", file, "MP4, MOV or WebM. You can drop one here."), field("About this video", h("input", { name: "context", maxLength: 20000 }), "Optional facts the copy should use.")),
    bar,
    h("div", { class: "row" }, go),
  );
  return (uploader = form);
}

function videosPage() {
  const group = (v) => {
    const s = v.posts.map((p) => p.status);
    if (v.status !== "ready" || !s.length || s.some((x) => ["review", "failed", "uncertain", "writing"].includes(x))) return 0;
    return s.some((x) => x !== "posted") ? 1 : 2;
  };
  const names = ["To review", "On the way", "Posted"];
  if (!state.channels.length)
    return [h("section", {}, h("h2", {}, "Connect a channel first"), h("p", { class: "soft" }, "Slipway needs somewhere to publish. Then point your video generator at it."), h("div", {}, h("button", { class: "main", onclick: () => (location.hash = "channels") }, "Go to Channels")))];
  return [
    h("section", {}, h("h2", {}, "Next 7 days"), h("p", { class: "hint" }, "Times are shown in your time zone, " + zone + "."), weekView()),
    h("section", {}, uploadView()),
    state.inboxErrors.length > 0 && h("section", {}, h("h2", {}, "Files Slipway could not take"), h("div", { class: "list panel" }, state.inboxErrors.map((f) => h("div", {}, h("code", {}, f.name), h("span", { class: "bad" }, f.error))))),
    names.map((name, i) => {
      const list = state.videos.filter((v) => group(v) === i);
      if (!list.length) return null;
      return h("section", {}, h("h2", {}, name), list.slice(0, i === 2 ? 50 : 500).map(videoView));
    }),
    !state.videos.length && h("p", { class: "soft" }, "No videos yet. Upload one, or connect your generator under Sources."),
  ];
}

/* Channels */
const dayNames = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
function channelView(c) {
  const yt = c.platform === "youtube";
  const url = "/api/channels/" + c.id;
  const form = h(
    "form",
    {
      class: "panel",
      onsubmit: act(async () => {
        const f = new FormData(form);
        const words = (k) => f.get(k).split(",").map((s) => s.trim()).filter(Boolean);
        await api("PATCH", url, {
          name: f.get("name"),
          mode: f.get("mode"),
          takesAll: f.has("takesAll"),
          slots: words("slots"),
          days: f.getAll("day").map(Number),
          timezone: f.get("timezone"),
          privacy: f.get("privacy"),
          brief: f.get("brief"),
          footer: f.get("footer"),
          aiContent: f.has("aiContent"),
          ...(yt
            ? { tags: words("tags"), language: f.get("language"), category: f.get("category"), madeForKids: f.has("madeForKids") }
            : { delivery: f.get("delivery") }),
        });
      }, "Channel saved"),
    },
    h(
      "div",
      { class: "row" },
      h("h3", {}, c.name),
      h("span", { class: "soft" }, platform[c.platform] + (c.stats ? `, ${count(c.stats.followers)} subscribers, ${count(c.stats.views)} views` : "")),
      h("button", { type: "button", class: "push", onclick: act(() => api("PATCH", url, { paused: !c.paused })) }, c.paused ? "Resume posting" : "Pause posting"),
    ),
    c.error && h("p", { class: "bad" }, c.error),
    h(
      "div",
      { class: "grid" },
      field("Name", h("input", { name: "name", value: c.name, required: true })),
      field("When a video is ready", select("mode", c.mode, [["review", "Wait for my review"], ["auto", "Schedule it automatically"]])),
      field("Posting times", h("input", { name: "slots", value: c.slots.join(", "), placeholder: "12:00, 18:00" }), "24-hour, separated by commas."),
      field("Time zone", h("input", { name: "timezone", value: c.timezone })),
      field("Who can watch", select("privacy", c.privacy, yt ? [["public", "Everyone"], ["unlisted", "Anyone with the link"], ["private", "Only me"]] : [["public", "Everyone"], ["private", "Only me"]]), !yt && "Used when posting directly."),
      !yt && field("Delivery", select("delivery", c.delivery, [["inbox", "Send to my TikTok inbox"], ["direct", "Post directly"]]), "Direct posts stay private until TikTok approves your app."),
    ),
    h("div", { class: "row", role: "group", "aria-label": "Posting days" }, dayNames.map((d, i) => h("label", { class: "tick" }, h("input", { type: "checkbox", name: "day", value: String(i + 1), checked: c.days.includes(i + 1) }), d))),
    field("Brief for the copy", h("textarea", { name: "brief", value: c.brief, placeholder: "Who the channel is for, how it sounds, which language, what to avoid." })),
    h(
      "details",
      {},
      h("summary", {}, "More settings"),
      h(
        "div",
        { class: "grid" },
        field("Added to every description", h("textarea", { name: "footer", value: c.footer })),
        yt && field("Tags on every video", h("input", { name: "tags", value: c.tags.join(", ") })),
        yt && field("Subtitle language", h("input", { name: "language", value: c.language }), "A code such as en or es."),
        yt && field("Category number", h("input", { name: "category", value: c.category }), "22 is People & Blogs, 20 is Gaming, 24 is Entertainment."),
        h("div", { class: "section" }, tick("takesAll", "Takes videos sent without a channel", c.takesAll), tick("aiContent", "Label videos as AI-made", c.aiContent), yt && tick("madeForKids", "Made for kids", c.madeForKids)),
      ),
    ),
    h("div", { class: "row" }, h("button", { class: "main" }, "Save channel"), h("button", {
      type: "button",
      class: "plain push",
      onclick: act(async () => confirm("Remove " + c.name + "? Its unpublished posts are removed too.") && api("DELETE", url)),
    }, "Remove channel")),
  );
  return form;
}
function connectView(p) {
  const app = state.apps[p];
  const form = h(
    "form",
    { class: "grid", onsubmit: act(() => api("PUT", "/api/apps/" + p, Object.fromEntries(new FormData(form))), "App saved") },
    field(p === "tiktok" ? "Client key" : "Client ID", h("input", { name: "id", required: true, autocomplete: "off" })),
    field("Client secret", h("input", { name: "secret", type: "password", required: true, autocomplete: "off" })),
    h("div", { class: "row" }, h("button", {}, "Save app")),
  );
  return h(
    "div",
    { class: "panel" },
    h("div", { class: "row" }, h("h3", {}, platform[p]), app.ready && h("button", {
      class: "main push",
      onclick: act(async () => {
        location.href = (await api("POST", "/api/connect/" + p, { timezone: zone })).url;
      }),
    }, "Connect a channel")),
    h("details", { open: !app.ready }, h("summary", {}, app.ready ? "Change the developer app" : "Add your developer app"), h("p", { class: "hint" }, "Allow this redirect address in the app: ", h("code", {}, app.redirect)), form),
  );
}
const channelsPage = () => [
  state.channels.length > 0 && h("section", {}, h("h2", {}, "Your channels"), state.channels.map(channelView)),
  h("section", {}, h("h2", {}, "Add a channel"), Object.keys(state.apps).map(connectView)),
];

/* Sources */
let fresh = "";
function sourcesPage() {
  const form = h(
    "form",
    {
      class: "row",
      onsubmit: act(async () => {
        fresh = (await api("POST", "/api/keys", Object.fromEntries(new FormData(form)))).key;
      }),
    },
    h("input", { name: "name", required: true, maxLength: 60, placeholder: "Name of your generator", "aria-label": "Key name", style: "flex:1 1 220px;width:auto" }),
    h("button", { class: "main" }, "Create key"),
  );
  const example = `curl ${state.publicUrl}/api/v1/videos \\
  -H "Authorization: Bearer ${fresh || "YOUR_KEY"}" \\
  -F video=@finished.mp4 \\
  -F context="What happens in this video"`;
  return [
    h(
      "section",
      {},
      h("h2", {}, "Send videos from your generator"),
      h("div", { class: "panel" }, h("p", {}, "Have your generator make this request when a video is finished. Slipway captions it and posts it to your channels."), h("pre", {}, h("code", {}, example)), h("p", { class: "hint" }, "Optional fields: title, description, tags, channels, publish_at, external_id. Sending a title and description skips the automatic copy.")),
    ),
    h(
      "section",
      {},
      h("h2", {}, "API keys"),
      h(
        "div",
        { class: "panel" },
        fresh && h("p", {}, "Copy this key now. It is not shown again. ", h("code", {}, fresh)),
        form,
        state.keys.length > 0 && h("div", { class: "list" }, state.keys.map((k) => h("div", {}, h("strong", {}, k.name), h("span", { class: "soft" }, k.used ? "last used " + when(k.used) : "not used yet"), h("button", {
          class: "plain push",
          onclick: act(async () => confirm("Revoke the key for " + k.name + "?") && api("DELETE", "/api/keys/" + k.id)),
        }, "Revoke")))),
      ),
    ),
    h("section", {}, h("h2", {}, "Or save files to a folder"), h("div", { class: "panel" }, h("p", {}, "Finished videos saved here are picked up on their own. The originals are left alone."), h("code", {}, state.inbox), h("p", { class: "hint" }, "To add details, save clip.json before clip.mp4, with the same fields as above."))),
    h(
      "section",
      {},
      h("h2", {}, "Automatic writing"),
      h("div", { class: "list panel" },
        h("div", {}, h("strong", {}, "Titles, descriptions and tags"), h("span", { class: state.writer ? "good" : "soft" }, state.writer ? "On" : "Off. Set ANTHROPIC_API_KEY on the server.")),
        h("div", {}, h("strong", {}, "Subtitles"), h("span", { class: state.transcriber ? "good" : "soft" }, state.transcriber ? "On" : "Off. Set TRANSCRIBE_URL on the server."))),
    ),
  ];
}

/* Shell */
const pages = { videos: ["Videos", videosPage], channels: ["Channels", channelsPage], sources: ["Sources", sourcesPage] };
const page = () => (pages[location.hash.slice(1)] ? location.hash.slice(1) : "videos");
function render() {
  const now = page();
  root.replaceChildren(
    h("header", {}, h("div", {},
      h("h1", { class: "brand" }, h("img", { src: "/icon.svg", alt: "" }), "Slipway"),
      h("nav", {}, Object.entries(pages).map(([k, [name]]) => h("a", { href: "#" + k, "aria-current": k === now ? "page" : undefined }, name))),
      h("button", { class: "plain", onclick: async () => { await api("POST", "/auth/logout"); location.reload(); } }, "Sign out"))),
    h("main", {}, pages[now][1]().flat(9).filter(Boolean)),
  );
}
let last = "";
async function refresh(force) {
  const next = await api("GET", "/api/state");
  const text = JSON.stringify(next);
  if (!force && text === last) return;
  // Never redraw under someone who is typing, watching or choosing.
  const busy =
    editing.size ||
    page() === "channels" ||
    document.activeElement?.matches("input, textarea, select") ||
    document.querySelector("article details[open]") ||
    [...document.querySelectorAll("video")].some((v) => !v.paused);
  if (!force && busy) return;
  last = text;
  state = next;
  render();
}

const status = await api("GET", "/auth/status");
if (!status.signedIn) gate(status.setup);
else {
  await refresh(true);
  const q = new URLSearchParams(location.search);
  if (q.has("error")) say(q.get("error"));
  if (q.has("connected")) say("Channel connected");
  if (location.search) history.replaceState(null, "", location.pathname + location.hash);
  addEventListener("hashchange", () => (fresh = "", render(), scrollTo(0, 0)));
  setInterval(() => refresh().catch(() => {}), 5000);
}

import fs from "node:fs";
import path from "node:path";
import { openStore } from "./store.mjs";
import { pipeline } from "./pipeline.mjs";
import { watchInbox } from "./inbox.mjs";
import { createApp } from "./app.mjs";

const env = process.env;
const port = Number(env.PORT || 4000);
const host = env.HOST || "127.0.0.1";
const publicUrl = new URL(env.PUBLIC_URL || "http://localhost:" + port).origin;
const dir = path.resolve(env.DATA_DIR || "data");
const inbox = path.resolve(env.INBOX_DIR || "inbox");
const tmp = path.join(dir, "tmp");
fs.rmSync(tmp, { recursive: true, force: true });
fs.mkdirSync(tmp, { recursive: true, mode: 0o700 });

const store = openStore(dir);
const work = pipeline(store);
const scan = watchInbox({ dir: inbox, tmp, store, add: work.add });
const app = createApp({
  store,
  work,
  publicUrl,
  inbox,
  maxBytes: Number(env.MAX_UPLOAD_MB || 4096) * 1024 * 1024,
});
const server = app.listen(port, host, (e) => {
  if (e) throw e;
  console.log("Slipway is at " + publicUrl);
});
// Large videos on slow lines take longer than Node's five minute default.
server.requestTimeout = 0;

work.resume();
const every = (ms, fn) => {
  const go = () => Promise.resolve().then(fn).catch(console.error);
  go();
  setInterval(go, ms);
};
every(15000, work.tick);
every(5000, scan);
every(3600000, work.refreshStats);

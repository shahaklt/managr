import path from "node:path";
import { readJson, writeJson } from "./util.mjs";

export function openStore(dir) {
  const file = path.join(dir, "state.json");
  const db = {
    apps: {},
    channels: [],
    videos: [],
    seen: {},
    ...readJson(file, {}),
  };
  const save = () => writeJson(file, db);
  // Work that was cut off by a restart.
  for (const v of db.videos) {
    if (v.status === "processing") v.resume = true;
    for (const p of v.posts)
      if (p.status === "uploading") {
        p.status = "uncertain";
        p.error =
          "Slipway stopped during this upload. Check the channel before you retry.";
      }
  }
  save();
  return { db, save, dir, videoDir: (v) => path.join(dir, "videos", v.id) };
}

// Watches a folder. Originals are copied, never changed or deleted.
import fs from "node:fs";
import path from "node:path";
import { check, id } from "./util.mjs";
import { TYPES } from "./pipeline.mjs";

export function watchInbox({ dir, tmp, store, add }) {
  const { db, save } = store;
  fs.mkdirSync(dir, { recursive: true });
  const last = new Map();
  let busy = false;
  return async function scan() {
    if (busy) return;
    busy = true;
    try {
      const present = new Set();
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const { name } = entry;
        if (!entry.isFile() || name.startsWith(".")) continue;
        if (!TYPES.includes(path.extname(name).toLowerCase())) continue;
        present.add(name);
        const file = path.join(dir, name);
        const stat = fs.statSync(file);
        const stamp = stat.size + ":" + stat.mtimeMs;
        if (db.seen[name]?.stamp === stamp) continue;
        // Unchanged since the last look means the generator finished writing.
        if (last.get(name) !== stamp || !stat.size) {
          last.set(name, stamp);
          continue;
        }
        let error = "";
        try {
          const note = path.join(dir, path.basename(name, path.extname(name)) + ".json");
          let meta = {};
          if (fs.existsSync(note))
            try {
              meta = JSON.parse(fs.readFileSync(note, "utf8"));
            } catch {
              check(false, "Its JSON file is not valid.");
            }
          const copyTo = path.join(tmp, id());
          await fs.promises.copyFile(file, copyTo);
          await add({ ...request(meta), file: copyTo, filename: name, source: "folder" });
        } catch (e) {
          if (!e.status) console.error(e);
          error = e.status ? e.message : "Could not copy this file.";
        }
        db.seen[name] = { stamp, error };
        save();
      }
      let gone = false;
      for (const name of Object.keys(db.seen))
        if (!present.has(name)) {
          delete db.seen[name];
          gone = true;
        }
      if (gone) save();
    } finally {
      busy = false;
    }
  };
}

// The same fields work in the API and in a JSON file next to a video.
export function request(body) {
  const list = (v) =>
    Array.isArray(v)
      ? v
      : String(v ?? "")
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
  return {
    title: body.title ?? "",
    context: body.context ?? "",
    channels: list(body.channels),
    externalId: String(body.external_id ?? ""),
    publishAt: body.publish_at,
    // Sending a description means the caller wrote the copy itself.
    copy: body.description
      ? { title: body.title, description: body.description, tags: list(body.tags) }
      : null,
  };
}

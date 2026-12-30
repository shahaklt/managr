import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { promisify } from "node:util";

export const run = promisify(execFile);
export const sha256 = (s) => createHash("sha256").update(s).digest("hex");
export const id = () => randomBytes(8).toString("hex");
export const secret = () => randomBytes(32).toString("base64url");

// Errors made here are safe to show to the person using the app.
export function fail(message, status = 400) {
  return Object.assign(Error(message), { status });
}
export function check(ok, message, status) {
  if (!ok) throw fail(message, status);
}

export function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    if (e.code === "ENOENT") return fallback;
    throw e;
  }
}
// Write then rename, so a crash never leaves half a file.
export function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = file + "." + process.pid + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

export async function hashFile(file) {
  const hash = createHash("sha256");
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

// Runs tasks one after another.
export function queue() {
  let tail = Promise.resolve();
  return (task) => {
    const result = tail.then(task);
    tail = result.catch(() => {});
    return result;
  };
}

import fs from "node:fs/promises";
import path from "node:path";
import { check, run } from "./util.mjs";

export async function probe(file) {
  let info;
  try {
    const { stdout } = await run(
      "ffprobe",
      // Only local files: a crafted playlist must not reach the network.
      ["-v", "error", "-protocol_whitelist", "file", "-show_streams", "-show_format", "-of", "json", file],
      { timeout: 60000, maxBuffer: 8e6 },
    );
    info = JSON.parse(stdout);
  } catch (e) {
    check(e.code !== "ENOENT", "Install ffmpeg on the server first.", 500);
    check(false, "This file is not a video Slipway can read.");
  }
  const video = info.streams.find(
    (s) => s.codec_type === "video" && !s.disposition?.attached_pic,
  );
  const duration = +info.format.duration;
  check(video && duration > 0, "This file has no video in it.");
  const turned = video.side_data_list?.some(
    (d) => Math.abs(d.rotation) % 180 === 90,
  );
  return {
    duration,
    width: turned ? video.height : video.width,
    height: turned ? video.width : video.height,
    audio: info.streams.some((s) => s.codec_type === "audio"),
  };
}

// Stills across the video. The second one doubles as the thumbnail.
export async function stills(file, dir, duration) {
  const out = [];
  for (const [i, at] of [0.05, 0.3, 0.6, 0.9].entries()) {
    const name = path.join(dir, `still-${i}.jpg`);
    await run(
      "ffmpeg",
      ["-v", "error", "-y", "-protocol_whitelist", "file", "-ss", String(duration * at), "-i", file, "-frames:v", "1", "-vf", "scale=w=768:h=768:force_original_aspect_ratio=decrease", "-q:v", "4", name],
      { timeout: 120000 },
    );
    if (await fs.stat(name).catch(() => null)) out.push(name);
  }
  return out;
}

export const speech = (file, out) =>
  run(
    "ffmpeg",
    ["-v", "error", "-y", "-protocol_whitelist", "file", "-i", file, "-vn", "-ac", "1", "-ar", "16000", "-b:a", "48k", out],
    { timeout: 900000 },
  );

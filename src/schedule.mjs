import { DateTime } from "luxon";
import { check } from "./util.mjs";

// The next posting time on this channel that no other post has taken.
export function nextSlot(channel, taken, now = Date.now()) {
  const start = DateTime.fromMillis(now, { zone: channel.timezone });
  const used = new Set(taken);
  for (let day = 0; day < 730; day++) {
    const date = start.plus({ days: day });
    if (!channel.days.includes(date.weekday)) continue;
    for (const time of [...channel.slots].sort()) {
      const [hour, minute] = time.split(":").map(Number);
      const at = date
        .set({ hour, minute, second: 0, millisecond: 0 })
        .toMillis();
      if (at > now + 60000 && !used.has(at)) return at;
    }
  }
  check(false, "Add a posting time to this channel first.");
}

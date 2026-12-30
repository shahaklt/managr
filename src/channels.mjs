import { IANAZone } from "luxon";
import { check, id } from "./util.mjs";

export const newChannel = (platform, account, timezone) => ({
  id: id(),
  platform,
  ...account,
  paused: false,
  takesAll: true,
  mode: "review",
  slots: ["12:00", "18:00"],
  days: [1, 2, 3, 4, 5, 6, 7],
  timezone,
  privacy: platform === "youtube" ? "private" : "public",
  delivery: "inbox",
  category: "22",
  madeForKids: false,
  aiContent: false,
  brief: "",
  footer: "",
  tags: [],
  language: "en",
});

const oneOf = (list) => (v) => list.includes(v);
const text = (n) => (v) => typeof v === "string" && v.length <= n;
const flag = (v) => typeof v === "boolean";
const list = (test) => (v) =>
  Array.isArray(v) && v.length <= 50 && new Set(v).size === v.length && v.every(test);
const rules = {
  name: [(v) => text(80)(v) && v.trim(), "Name the channel."],
  paused: [flag, "Invalid pause setting."],
  takesAll: [flag, "Invalid routing setting."],
  mode: [oneOf(["review", "auto"]), "Choose review or automatic."],
  slots: [
    list((s) => /^([01]\d|2[0-3]):[0-5]\d$/.test(s)),
    "Write posting times like 09:30, each one once.",
  ],
  days: [list((d) => Number.isInteger(d) && d >= 1 && d <= 7), "Choose valid days."],
  timezone: [(v) => IANAZone.isValidZone(v), "Use a time zone like Europe/London."],
  privacy: [oneOf(["public", "unlisted", "private"]), "Choose who can watch."],
  delivery: [oneOf(["inbox", "direct"]), "Choose inbox or direct."],
  category: [(v) => /^\d{1,2}$/.test(v), "Use a YouTube category number."],
  madeForKids: [flag, "Invalid audience setting."],
  aiContent: [flag, "Invalid AI content setting."],
  brief: [text(4000), "Keep the brief under 4,000 characters."],
  footer: [text(1000), "Keep the footer under 1,000 characters."],
  tags: [list(text(100)), "Keep each tag under 100 characters."],
  language: [(v) => /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/.test(v), "Use a language code like en."],
};

export function updateChannel(channel, changes) {
  const next = {};
  for (const [key, value] of Object.entries(changes)) {
    check(Object.hasOwn(rules, key), "Unknown setting: " + key.slice(0, 40));
    const [valid, message] = rules[key];
    check(valid(value), message);
    next[key] = value;
  }
  const merged = { ...channel, ...next };
  check(
    merged.mode !== "auto" || (merged.slots.length && merged.days.length),
    "Automatic posting needs at least one time and one day.",
  );
  Object.assign(channel, next);
}

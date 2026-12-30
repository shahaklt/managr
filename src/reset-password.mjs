// Clears the password and signs everyone out. API keys and channels stay.
import path from "node:path";
import { readJson, writeJson } from "./util.mjs";
const file = path.join(process.env.DATA_DIR || "data", "auth.json");
const auth = readJson(file, {});
writeJson(file, { ...auth, password: "", sessions: [] });
console.log("Password cleared. Restart Slipway to get a new setup code.");

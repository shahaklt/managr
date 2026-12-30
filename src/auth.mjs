// One owner password with browser sessions, plus API keys for video generators.
import path from "node:path";
import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { check, id, readJson, secret, sha256, writeJson } from "./util.mjs";

const DAY = 86400000;
const SESSION = 30 * DAY;
const COST = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

export function hashPassword(password) {
  check(
    typeof password === "string" &&
      password.length >= 12 &&
      password.length <= 1024,
    "Use a password of 12 or more characters.",
  );
  const salt = randomBytes(16);
  return (
    salt.toString("base64") +
    "$" +
    scryptSync(password.normalize("NFKC"), salt, 64, COST).toString("base64")
  );
}
export function verifyPassword(password, stored) {
  if (typeof password !== "string" || password.length > 1024 || !stored)
    return false;
  const [salt, hash] = stored.split("$").map((x) => Buffer.from(x, "base64"));
  return timingSafeEqual(
    scryptSync(password.normalize("NFKC"), salt, 64, COST),
    hash,
  );
}

export function newKey(name) {
  name = String(name ?? "").trim().slice(0, 60);
  check(name, "Name the key after the tool that will use it.");
  const token = "managr_" + secret();
  return {
    token,
    record: { id: id(), name, hash: sha256(token), created: Date.now(), used: 0 },
  };
}

const cookies = (header = "") =>
  Object.fromEntries(
    header.split(";").map((part) => {
      const i = part.indexOf("=");
      return [part.slice(0, i).trim(), part.slice(i + 1).trim()];
    }),
  );

export function installAuth(app, { dir, secure, log = console.log }) {
  const file = path.join(dir, "auth.json");
  const auth = { password: "", sessions: [], keys: [], ...readJson(file, {}) };
  const save = () => writeJson(file, auth);
  const COOKIE = secure ? "__Host-managr" : "managr";
  // Only someone who can read the server's console can claim a new install.
  const setupCode = auth.password ? "" : randomBytes(6).toString("hex");
  if (setupCode) log("Setup code: " + setupCode);

  let misses = [];
  const guard = (ip) => {
    misses = misses.filter((m) => m.at > Date.now() - 15 * 60000);
    check(
      misses.filter((m) => m.ip === ip).length < 8 && misses.length < 100,
      "Too many attempts. Wait 15 minutes.",
      429,
    );
  };
  const miss = (ip) => misses.push({ ip, at: Date.now() });

  function start(res) {
    const token = secret();
    auth.sessions = auth.sessions.filter((s) => s.expires > Date.now());
    auth.sessions.push({ hash: sha256(token), expires: Date.now() + SESSION });
    save();
    res.cookie(COOKIE, token, {
      httpOnly: true,
      sameSite: "lax",
      secure,
      path: "/",
      maxAge: SESSION,
    });
  }
  const session = (req) => {
    const token = cookies(req.headers.cookie)[COOKIE];
    const hash = token && sha256(token);
    return auth.sessions.find(
      (s) => s.hash === hash && s.expires > Date.now(),
    );
  };

  app.get("/auth/status", (req, res) =>
    res.json({ setup: !auth.password, signedIn: !!session(req) }),
  );
  app.post("/auth/setup", (req, res) => {
    check(!auth.password, "Managr already has a password.", 409);
    guard(req.ip);
    if (String(req.body?.code ?? "").trim() !== setupCode) {
      miss(req.ip);
      check(false, "That setup code is wrong. Look in the server log.", 401);
    }
    auth.password = hashPassword(req.body.password);
    start(res);
    res.json({});
  });
  app.post("/auth/login", (req, res) => {
    guard(req.ip);
    if (!verifyPassword(req.body?.password, auth.password)) {
      miss(req.ip);
      check(false, "Wrong password.", 401);
    }
    start(res);
    res.json({});
  });
  app.post("/auth/logout", (req, res) => {
    const s = session(req);
    auth.sessions = auth.sessions.filter((x) => x !== s);
    save();
    res.clearCookie(COOKIE, { path: "/", secure });
    res.json({});
  });

  return {
    owner(req, res, next) {
      check(session(req), "Sign in again.", 401);
      next();
    },
    apiKey(req, res, next) {
      const token = /^Bearer (\S+)$/.exec(req.get("authorization") || "")?.[1];
      const hash = token && sha256(token);
      const key = auth.keys.find((k) => k.hash === hash);
      check(key, "Send a valid API key as a Bearer token.", 401);
      if (Date.now() - (key.used || 0) > 60000) {
        key.used = Date.now();
        save();
      }
      req.apiKey = key;
      next();
    },
    keys: () => auth.keys.map(({ hash, ...k }) => k),
    addKey(name) {
      const { token, record } = newKey(name);
      auth.keys.push(record);
      save();
      return token;
    },
    removeKey(keyId) {
      auth.keys = auth.keys.filter((k) => k.id !== keyId);
      save();
    },
  };
}

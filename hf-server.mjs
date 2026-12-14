import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { WebSocketServer } from "ws";

// ── LOAD .env IF PRESENT (LOCAL DEV/PREVIEW) ─────────────────────────────────
function loadDotEnv(filePath) {
  if (!fs.existsSync(filePath)) return;
  const lines = fs.readFileSync(filePath, "utf8").split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIdx = line.indexOf("=");
    if (eqIdx === -1) continue;
    const k = line.slice(0, eqIdx).trim();
    let v = line.slice(eqIdx + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    if (k && !process.env[k]) {
      process.env[k] = v;
    }
  }
}
loadDotEnv(path.resolve(".env"));

// ── IMPORT NEON DB ENGINE + NITRO SSR MIDDLEWARE ─────────────────────────────
const neon = await import("./.output/neon-db.mjs");
neon.registerNeonBridgeOnGlobal();

const nitroMod = await import("./.output/server/index.mjs");
const nitroMiddleware = nitroMod.middleware;

const PUBLIC_DIR = path.resolve(".output/public");
const API_DIR = path.resolve(".output/api");
const PORT = Number(process.env["PORT"] || 7860);

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};

function setCors(res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Client-Info, apikey");
}

function sendJson(res, status, obj) {
  if (res.writableEnded) return;
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify(obj));
}

async function readRawBody(req) {
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function readJsonBody(req) {
  const raw = await readRawBody(req);
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    return { _raw: raw };
  }
}

const apiHandlerCache = new Map();
async function loadApiHandler(name) {
  const safeName = name.replace(/[^a-zA-Z0-9_-]/g, "");
  if (!safeName) return null;
  if (apiHandlerCache.has(safeName)) return apiHandlerCache.get(safeName);
  const full = path.join(API_DIR, `${safeName}.mjs`);
  if (!fs.existsSync(full)) return null;
  const mod = await import(`file://${full.replace(/\\/g, "/")}`);
  const fn = mod.default || mod;
  apiHandlerCache.set(safeName, fn);
  return fn;
}

function createReqResShim(req, res, parsedUrl, bodyObj, rawBody) {
  const queryObj = {};
  for (const [k, v] of parsedUrl.searchParams.entries()) {
    queryObj[k] = v;
  }
  req.query = queryObj;
  req.body = bodyObj && Object.keys(bodyObj).length > 0 ? bodyObj : rawBody || {};
  req.json = async () => bodyObj || {};

  let statusCode = 200;
  const shimRes = {
    setHeader: (k, v) => res.setHeader(k, v),
    getHeader: (k) => res.getHeader(k),
    status(code) {
      statusCode = code;
      res.statusCode = code;
      return shimRes;
    },
    json(data) {
      if (!res.writableEnded) {
        res.statusCode = statusCode;
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.end(JSON.stringify(data));
      }
      return shimRes;
    },
    send(data) {
      if (!res.writableEnded) {
        res.statusCode = statusCode;
        if (Buffer.isBuffer(data) || typeof data === "string") {
          res.end(data);
        } else {
          res.setHeader("Content-Type", "application/json; charset=utf-8");
          res.end(JSON.stringify(data));
        }
      }
      return shimRes;
    },
    end(data) {
      if (!res.writableEnded) {
        res.statusCode = statusCode;
        res.end(data);
      }
      return shimRes;
    },
  };
  return { req, shimRes };
}

function getPublicOrigin(req) {
  if (process.env["SITE_URL"]) return process.env["SITE_URL"].replace(/\/+$/, "");
  const proto = req.headers["x-forwarded-proto"] || "http";
  const host = req.headers["x-forwarded-host"] || req.headers["host"] || `localhost:${PORT}`;
  return `${proto}://${host}`;
}

function tryServeStatic(req, res, pathname) {
  if (req.method !== "GET" && req.method !== "HEAD") return false;
  let rel = decodeURIComponent(pathname).replace(/^\/+/, "");
  if (!rel) return false;
  const candidate = path.resolve(PUBLIC_DIR, rel);
  if (!candidate.startsWith(PUBLIC_DIR)) return false;
  if (!fs.existsSync(candidate) || !fs.statSync(candidate).isFile()) return false;

  const ext = path.extname(candidate).toLowerCase();
  res.statusCode = 200;
  res.setHeader("Content-Type", MIME_TYPES[ext] || "application/octet-stream");
  if (rel.startsWith("assets/")) {
    res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
  }
  if (req.method === "HEAD") {
    res.end();
  } else {
    fs.createReadStream(candidate).pipe(res);
  }
  return true;
}

const server = http.createServer(async (req, res) => {
  try {
    const parsedUrl = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
    const pathname = parsedUrl.pathname;

    if (pathname.startsWith("/api/") || pathname === "/healthz") {
      setCors(res);
    }

    if (req.method === "OPTIONS" && pathname.startsWith("/api/")) {
      res.statusCode = 200;
      return res.end();
    }

    // 1. Health check
    if (pathname === "/healthz") {
      return sendJson(res, 200, {
        ok: true,
        db: "neon-postgres",
        runtime: "hf-docker",
        uptimeSeconds: Math.round(process.uptime()),
      });
    }

    // 2. Neon DB Operation Endpoint
    if (pathname === "/api/db" && req.method === "POST") {
      const body = await readJsonBody(req);
      const result = await neon.executeDbOperation(body);
      return sendJson(res, 200, result);
    }

    // 3. Realtime Broadcast HTTP Endpoint
    if (pathname === "/api/realtime/broadcast" && req.method === "POST") {
      const body = await readJsonBody(req);
      neon.emitRealtimeEvent({
        kind: "broadcast",
        channel: body.channel || "global",
        event: body.event || "message",
        payload: body.payload ?? {},
        senderId: body.senderId,
      });
      return sendJson(res, 200, { ok: true });
    }

    // 4. Permanent Neon Storage Upload & Public Serve
    if (pathname === "/api/storage/upload" && req.method === "POST") {
      const body = await readJsonBody(req);
      const bucket = body.bucket || "teals-live-store";
      const filePath = body.path;
      const base64 = (body.base64 || "").replace(/^data:[^;]+;base64,/, "");
      if (!filePath || !base64) {
        return sendJson(res, 400, { data: null, error: { message: "Missing path or base64" } });
      }
      const buf = Buffer.from(base64, "base64");
      const out = await neon.storageUpload(bucket, filePath, buf, body.contentType || "application/octet-stream");
      return sendJson(res, out.error ? 500 : 200, out);
    }

    if (pathname.startsWith("/api/storage/public/") && (req.method === "GET" || req.method === "HEAD")) {
      const rest = decodeURIComponent(pathname.slice("/api/storage/public/".length));
      const slashIdx = rest.indexOf("/");
      if (slashIdx === -1) return sendJson(res, 404, { error: "Not found" });
      const bucket = rest.slice(0, slashIdx);
      const filePath = rest.slice(slashIdx + 1);
      const dl = await neon.storageDownload(bucket, filePath);
      if (dl.error || !dl.data) return sendJson(res, 404, { error: "Object not found" });
      res.statusCode = 200;
      res.setHeader("Content-Type", dl.data.contentType || "application/octet-stream");
      res.setHeader("Cache-Control", "no-store, max-age=0");
      return res.end(req.method === "HEAD" ? undefined : dl.data.buffer);
    }

    // 5. Auth Routes (Sessions, Email Sign-In, Admin Users, Google OAuth)
    if (pathname === "/api/auth/session" && req.method === "GET") {
      const token = parsedUrl.searchParams.get("token") || "";
      const session = await neon.getAuthSessionByToken(token);
      return sendJson(res, 200, { session });
    }

    if (pathname === "/api/auth/login" && req.method === "POST") {
      const body = await readJsonBody(req);
      const cleanEmail = (body.email || "").toLowerCase().trim();
      if (!cleanEmail || !cleanEmail.includes("@")) {
        return sendJson(res, 400, { error: "Invalid email" });
      }
      const { user, error } = await neon.createOrUpdateAuthUser({
        email: cleanEmail,
        full_name: body.fullName,
      });
      if (error || !user) return sendJson(res, 500, { error: error?.message || "Auth error" });
      const { session } = await neon.createAuthSession(user);
      return sendJson(res, 200, { session });
    }

    if (pathname === "/api/auth/logout" && req.method === "POST") {
      const body = await readJsonBody(req);
      await neon.deleteAuthSessionByToken(body.token || "");
      return sendJson(res, 200, { ok: true });
    }

    if (pathname === "/api/auth/admin" && req.method === "POST") {
      const body = await readJsonBody(req);
      if (body.action === "listUsers") {
        const data = await neon.listAuthUsers();
        return sendJson(res, 200, { data, error: null });
      }
      if (body.action === "createUser") {
        const r = await neon.createOrUpdateAuthUser({
          email: body.payload?.email,
          full_name: body.payload?.user_metadata?.full_name,
          user_metadata: body.payload?.user_metadata,
        });
        return sendJson(res, 200, { data: { user: r.user }, error: r.error });
      }
      if (body.action === "updateUserById") {
        const r = await neon.updateAuthUserById(body.id, body.payload || {});
        return sendJson(res, 200, { data: { user: r.user }, error: r.error });
      }
      if (body.action === "deleteUser") {
        const r = await neon.deleteAuthUserById(body.id);
        return sendJson(res, 200, r);
      }
      return sendJson(res, 400, { error: "Unknown auth admin action" });
    }

    if (pathname === "/api/auth/google-status" && req.method === "GET") {
      const configured = Boolean(
        (process.env["GOOGLE_CLIENT_ID"] && process.env["GOOGLE_CLIENT_SECRET"]) ||
          process.env["NEON_AUTH_URL"]
      );
      return sendJson(res, 200, { configured });
    }

    if (pathname === "/api/auth/google" && req.method === "GET") {
      const clientId = process.env["GOOGLE_CLIENT_ID"];
      const clientSecret = process.env["GOOGLE_CLIENT_SECRET"];
      const origin = getPublicOrigin(req);
      const redirectTo = parsedUrl.searchParams.get("redirectTo") || `${origin}/dashboard`;

      if (clientId && clientSecret) {
        const state = Buffer.from(JSON.stringify({ redirectTo, nonce: crypto.randomBytes(8).toString("hex") })).toString("base64url");
        const params = new URLSearchParams({
          client_id: clientId,
          redirect_uri: `${origin}/api/auth/google/callback`,
          response_type: "code",
          scope: "openid email profile",
          access_type: "online",
          prompt: "select_account",
          state,
        });
        res.statusCode = 302;
        res.setHeader("Location", `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`);
        return res.end();
      }

      res.statusCode = 302;
      res.setHeader("Location", `/login?google_oauth=unconfigured`);
      return res.end();
    }

    if (pathname === "/api/auth/google/callback" && req.method === "GET") {
      const code = parsedUrl.searchParams.get("code");
      const stateRaw = parsedUrl.searchParams.get("state");
      const origin = getPublicOrigin(req);
      let redirectTo = `${origin}/dashboard`;
      try {
        if (stateRaw) {
          const parsed = JSON.parse(Buffer.from(stateRaw, "base64url").toString("utf8"));
          if (parsed?.redirectTo) redirectTo = parsed.redirectTo;
        }
      } catch {}

      if (!code || !process.env["GOOGLE_CLIENT_ID"] || !process.env["GOOGLE_CLIENT_SECRET"]) {
        res.statusCode = 302;
        res.setHeader("Location", "/login?error=oauth_failed");
        return res.end();
      }

      const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          code,
          client_id: process.env["GOOGLE_CLIENT_ID"],
          client_secret: process.env["GOOGLE_CLIENT_SECRET"],
          redirect_uri: `${origin}/api/auth/google/callback`,
          grant_type: "authorization_code",
        }),
      });
      const tokenJson = await tokenRes.json();
      if (!tokenJson.access_token) {
        res.statusCode = 302;
        res.setHeader("Location", "/login?error=oauth_token_failed");
        return res.end();
      }

      const userRes = await fetch("https://www.googleapis.com/oauth2/v2/userinfo", {
        headers: { Authorization: `Bearer ${tokenJson.access_token}` },
      });
      const gUser = await userRes.json();
      if (!gUser?.email) {
        res.statusCode = 302;
        res.setHeader("Location", "/login?error=oauth_email_missing");
        return res.end();
      }

      const { user } = await neon.createOrUpdateAuthUser({
        email: gUser.email,
        full_name: gUser.name,
        avatar_url: gUser.picture,
        user_metadata: {
          full_name: gUser.name,
          name: gUser.name,
          avatar_url: gUser.picture,
          picture: gUser.picture,
        },
      });
      const { token } = await neon.createAuthSession(user);
      const dest = new URL(redirectTo, origin);
      dest.searchParams.set("auth_token", token);
      res.statusCode = 302;
      res.setHeader("Location", dest.toString());
      return res.end();
    }

    // 6. Legacy /api/*.ts endpoints compiled to .output/api/*.mjs
    if (pathname.startsWith("/api/")) {
      const handlerName = pathname.slice("/api/".length).split("/")[0];
      const apiFn = await loadApiHandler(handlerName);
      if (apiFn) {
        const rawBody = req.method === "POST" || req.method === "PUT" || req.method === "PATCH" ? await readRawBody(req) : "";
        let bodyObj = {};
        if (rawBody) {
          try {
            bodyObj = JSON.parse(rawBody);
          } catch {}
        }
        const { req: sReq, shimRes } = createReqResShim(req, res, parsedUrl, bodyObj, rawBody);
        const maybeWebResponse = await apiFn(sReq, shimRes);
        if (!res.writableEnded && maybeWebResponse && typeof maybeWebResponse.text === "function") {
          res.statusCode = maybeWebResponse.status || 200;
          maybeWebResponse.headers?.forEach((v, k) => res.setHeader(k, v));
          const txt = await maybeWebResponse.text();
          return res.end(txt);
        }
        if (!res.writableEnded) {
          return res.end();
        }
        return;
      }
    }

    // 7. Static public files (.output/public/*)
    if (tryServeStatic(req, res, pathname)) return;

    // 8. TanStack Start + Nitro SSR Middleware
    return nitroMiddleware(req, res);
  } catch (err) {
    console.error("[hf-server] Request error:", err);
    if (!res.writableEnded) {
      sendJson(res, 500, { error: err?.message || "Internal server error" });
    }
  }
});

// ── WEBSOCKET REALTIME HUB (/ws) ─────────────────────────────────────────────
const wss = new WebSocketServer({ server, path: "/ws" });
const wsClients = new Set();

wss.on("connection", (ws) => {
  ws.isAlive = true;
  wsClients.add(ws);

  ws.on("pong", () => {
    ws.isAlive = true;
  });

  ws.on("message", (data) => {
    try {
      const msg = JSON.parse(data.toString());
      if (msg?.kind === "ping") {
        ws.send(JSON.stringify({ kind: "pong" }));
        return;
      }
      if (msg?.kind === "broadcast") {
        const serialized = JSON.stringify(msg);
        for (const client of wsClients) {
          if (client !== ws && client.readyState === 1) {
            client.send(serialized);
          }
        }
      }
    } catch {}
  });

  ws.on("close", () => {
    wsClients.delete(ws);
  });
});

// Forward all DB changes and server broadcasts to WebSocket clients
neon.getRealtimeListeners().add((msg) => {
  const serialized = JSON.stringify(msg);
  for (const client of wsClients) {
    if (client.readyState === 1) {
      try {
        client.send(serialized);
      } catch {}
    }
  }
});

// Keep WebSocket connections alive
setInterval(() => {
  for (const client of wsClients) {
    if (client.isAlive === false) {
      wsClients.delete(client);
      try {
        client.terminate();
      } catch {}
      continue;
    }
    client.isAlive = false;
    try {
      client.ping();
    } catch {}
  }
}, 25000);

// Automatic background meeting reminder + Gmail reply sync every 2 minutes
setInterval(async () => {
  try {
    const reminderFn = await loadApiHandler("check-reminders");
    if (reminderFn) {
      const fakeUrl = new URL("http://localhost/api/check-reminders");
      const fakeReq = { method: "GET", headers: {}, query: {} };
      const fakeRes = {
        setHeader() {},
        status() { return fakeRes; },
        json() { return fakeRes; },
        send() { return fakeRes; },
        end() { return fakeRes; },
      };
      await reminderFn(fakeReq, fakeRes);
    }
  } catch (e) {
    console.warn("[background reminder check notice]:", e?.message || e);
  }
}, 120000);

server.listen(PORT, "0.0.0.0", () => {
  console.log(`Teals CRM Server (Neon Postgres + WebSocket Realtime) listening on http://0.0.0.0:${PORT}`);
});

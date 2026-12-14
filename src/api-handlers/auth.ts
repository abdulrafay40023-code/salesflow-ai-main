import crypto from "node:crypto";
import {
  listAuthUsers,
  createOrUpdateAuthUser,
  updateAuthUserById,
  deleteAuthUserById,
  createAuthSession,
  getAuthSessionByToken,
  deleteAuthSessionByToken,
} from "../lib/neon-db.js";

function getPublicOrigin(req: any): string {
  if (process.env["SITE_URL"]) return process.env["SITE_URL"].replace(/\/+$/, "");
  const proto = req.headers?.["x-forwarded-proto"] || "https";
  const host = req.headers?.["x-forwarded-host"] || req.headers?.["host"] || "salesflow-ai-main-seven.vercel.app";
  return `${proto}://${host}`;
}

export default async function handler(req: any, res: any) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");

  if (req.method === "OPTIONS") return res.status(200).end();

  const route = ((req.query?.route as string) || "").replace(/^\/+/, "");
  let body: any = {};
  try {
    body = typeof req.body === "string" ? JSON.parse(req.body) : req.body || {};
  } catch {}

  if (route === "session" && req.method === "GET") {
    const token = (req.query?.token as string) || "";
    const session = await getAuthSessionByToken(token);
    return res.status(200).json({ session });
  }

  if (route === "login" && req.method === "POST") {
    const cleanEmail = (body.email || "").toLowerCase().trim();
    if (!cleanEmail || !cleanEmail.includes("@")) {
      return res.status(400).json({ error: "Invalid email" });
    }
    const { user, error } = await createOrUpdateAuthUser({
      email: cleanEmail,
      full_name: body.fullName,
    });
    if (error || !user) return res.status(500).json({ error: error?.message || "Auth error" });
    const { session } = await createAuthSession(user);
    return res.status(200).json({ session });
  }

  if (route === "logout" && req.method === "POST") {
    await deleteAuthSessionByToken(body.token || "");
    return res.status(200).json({ ok: true });
  }

  if (route === "admin" && req.method === "POST") {
    if (body.action === "listUsers") {
      return res.status(200).json({ data: await listAuthUsers(), error: null });
    }
    if (body.action === "createUser") {
      const r = await createOrUpdateAuthUser({
        email: body.payload?.email,
        full_name: body.payload?.user_metadata?.full_name,
        user_metadata: body.payload?.user_metadata,
      });
      return res.status(200).json({ data: { user: r.user }, error: r.error });
    }
    if (body.action === "updateUserById") {
      const r = await updateAuthUserById(body.id, body.payload || {});
      return res.status(200).json({ data: { user: r.user }, error: r.error });
    }
    if (body.action === "deleteUser") {
      return res.status(200).json(await deleteAuthUserById(body.id));
    }
    return res.status(400).json({ error: "Unknown auth admin action" });
  }

  if (route === "google-status" && req.method === "GET") {
    const configured = Boolean(process.env["GOOGLE_CLIENT_ID"] && process.env["GOOGLE_CLIENT_SECRET"]);
    return res.status(200).json({ configured });
  }

  if (route === "google" && req.method === "GET") {
    const clientId = process.env["GOOGLE_CLIENT_ID"];
    const clientSecret = process.env["GOOGLE_CLIENT_SECRET"];
    const origin = getPublicOrigin(req);
    const redirectTo = (req.query?.redirectTo as string) || `${origin}/dashboard`;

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
      res.setHeader("Location", `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`);
      return res.status(302).end();
    }

    res.setHeader("Location", "/login?google_oauth=unconfigured");
    return res.status(302).end();
  }

  if (route === "google/callback" && req.method === "GET") {
    const code = req.query?.code as string;
    const stateRaw = req.query?.state as string;
    const origin = getPublicOrigin(req);
    let redirectTo = `${origin}/dashboard`;
    try {
      if (stateRaw) {
        const parsed = JSON.parse(Buffer.from(stateRaw, "base64url").toString("utf8"));
        if (parsed?.redirectTo) redirectTo = parsed.redirectTo;
      }
    } catch {}

    if (!code || !process.env["GOOGLE_CLIENT_ID"] || !process.env["GOOGLE_CLIENT_SECRET"]) {
      res.setHeader("Location", "/login?error=oauth_failed");
      return res.status(302).end();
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
      res.setHeader("Location", "/login?error=oauth_token_failed");
      return res.status(302).end();
    }

    const userRes = await fetch("https://www.googleapis.com/oauth2/v2/userinfo", {
      headers: { Authorization: `Bearer ${tokenJson.access_token}` },
    });
    const gUser = await userRes.json();
    if (!gUser?.email) {
      res.setHeader("Location", "/login?error=oauth_email_missing");
      return res.status(302).end();
    }

    const { user } = await createOrUpdateAuthUser({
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
    const { token } = await createAuthSession(user);
    const dest = new URL(redirectTo, origin);
    dest.searchParams.set("auth_token", token);
    res.setHeader("Location", dest.toString());
    return res.status(302).end();
  }

  return res.status(404).json({ error: "Auth route not found" });
}

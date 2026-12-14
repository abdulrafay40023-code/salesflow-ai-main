import healthzHandler from "../src/api-handlers/healthz.js";
import dbHandler from "../src/api-handlers/db.js";
import authHandler from "../src/api-handlers/auth.js";
import storageUploadHandler from "../src/api-handlers/storage-upload.js";
import storagePublicHandler from "../src/api-handlers/storage-public.js";
import realtimeBroadcastHandler from "../src/api-handlers/realtime-broadcast.js";
import cleanUnapprovedAuthHandler from "../src/api-handlers/clean-unapproved-auth.js";
import rejectPendingSignupHandler from "../src/api-handlers/reject-pending-signup.js";
import submitPendingSignupHandler from "../src/api-handlers/submit-pending-signup.js";
import adminResetHandler from "../src/api-handlers/admin-reset.js";

const HANDLERS: Record<string, (req: any, res: any) => Promise<any>> = {
  healthz: healthzHandler,
  db: dbHandler,
  auth: authHandler,
  "storage-upload": storageUploadHandler,
  "storage-public": storagePublicHandler,
  "realtime-broadcast": realtimeBroadcastHandler,
  "clean-unapproved-auth": cleanUnapprovedAuthHandler,
  "reject-pending-signup": rejectPendingSignupHandler,
  "submit-pending-signup": submitPendingSignupHandler,
  "admin-reset": adminResetHandler,
};

function resolveFn(req: any): string {
  const qFn = req?.query?.fn;
  if (typeof qFn === "string" && HANDLERS[qFn]) return qFn;

  const rawUrl = (req?.url as string) || "";
  const pathname = rawUrl.split("?")[0] || "";
  if (pathname === "/api/healthz") return "healthz";
  if (pathname === "/api/db") return "db";
  if (pathname === "/api/storage/upload") return "storage-upload";
  if (pathname.startsWith("/api/storage/public/")) {
    req.query = req.query || {};
    if (!req.query.path) req.query.path = pathname.slice("/api/storage/public/".length);
    return "storage-public";
  }
  if (pathname.startsWith("/api/auth/")) {
    req.query = req.query || {};
    if (!req.query.route) req.query.route = pathname.slice("/api/auth/".length);
    return "auth";
  }
  if (pathname === "/api/realtime/broadcast") return "realtime-broadcast";
  const slug = pathname.replace(/^\/api\//, "");
  return HANDLERS[slug] ? slug : "";
}

export default async function handler(req: any, res: any) {
  const fn = resolveFn(req);
  const target = HANDLERS[fn];
  if (!target) {
    res.setHeader("Access-Control-Allow-Origin", "*");
    return res.status(404).json({ error: "API route not found", fn });
  }
  return target(req, res);
}

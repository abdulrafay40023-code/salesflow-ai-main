import { storageUpload } from "../lib/neon-db.js";

export default async function handler(req: any, res: any) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") return res.status(200).end();
  if (req.method !== "POST") return res.status(405).json({ error: { message: "Method not allowed" } });

  let body: any = {};
  try {
    body = typeof req.body === "string" ? JSON.parse(req.body) : req.body || {};
  } catch {}

  const bucket = body.bucket || "teals-live-store";
  const filePath = body.path;
  const base64 = (body.base64 || "").replace(/^data:[^;]+;base64,/, "");
  if (!filePath || !base64) {
    return res.status(400).json({ data: null, error: { message: "Missing path or base64" } });
  }

  const buf = Buffer.from(base64, "base64");
  const out = await storageUpload(bucket, filePath, buf, body.contentType || "application/octet-stream");
  return res.status(out.error ? 500 : 200).json(out);
}

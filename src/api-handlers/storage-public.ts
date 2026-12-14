import { storageDownload } from "../lib/neon-db.js";

export default async function handler(req: any, res: any) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  if (req.method === "OPTIONS") return res.status(200).end();

  const rawPath = (req.query?.path as string) || "";
  const clean = decodeURIComponent(rawPath).replace(/^\/+/, "");
  const slashIdx = clean.indexOf("/");
  if (slashIdx === -1) {
    return res.status(404).json({ error: "Not found" });
  }

  const bucket = clean.slice(0, slashIdx);
  const filePath = clean.slice(slashIdx + 1);
  const dl = await storageDownload(bucket, filePath);
  if (dl.error || !dl.data) {
    return res.status(404).json({ error: "Object not found" });
  }

  res.setHeader("Content-Type", dl.data.contentType || "application/octet-stream");
  res.setHeader("Cache-Control", "no-store, max-age=0");
  return res.status(200).send(dl.data.buffer);
}

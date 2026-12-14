import { emitRealtimeEvent } from "../lib/neon-db.js";

export default async function handler(req: any, res: any) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") return res.status(200).end();
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

  let body: any = {};
  try {
    body = typeof req.body === "string" ? JSON.parse(req.body) : req.body || {};
  } catch {}

  emitRealtimeEvent({
    kind: "broadcast",
    channel: body.channel || "global",
    event: body.event || "message",
    payload: body.payload ?? {},
    senderId: body.senderId,
  });

  return res.status(200).json({ ok: true });
}

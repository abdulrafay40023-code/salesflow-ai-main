import { tursoQuery } from "../lib/neon-db.js";

export default async function handler(_req: any, res: any) {
  try {
    const r = await tursoQuery("SELECT COUNT(*) AS leads_count FROM leads");
    return res.status(200).json({
      ok: true,
      db: "turso-sqlite",
      leadsCount: Number(r.rows[0]?.leads_count ?? 0),
      timestamp: new Date().toISOString(),
    });
  } catch (err: any) {
    return res.status(500).json({ ok: false, error: err?.message || "DB error" });
  }
}

import { getPool } from "../lib/neon-db.js";

export default async function handler(_req: any, res: any) {
  try {
    const pool = getPool();
    const r = await pool.query("SELECT COUNT(*)::int AS leads_count FROM public.leads");
    return res.status(200).json({
      ok: true,
      db: "neon-postgres",
      leadsCount: r.rows[0]?.leads_count ?? 0,
      timestamp: new Date().toISOString(),
    });
  } catch (err: any) {
    return res.status(500).json({ ok: false, error: err?.message || "DB error" });
  }
}

import { supabase } from "../lib/supabase.js";

const ADMIN_EMAIL = "garryamelia6265@gmail.com";

export default async function handler(req: any, res: any) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  let body: any = {};
  try {
    body = typeof req.body === "string" ? JSON.parse(req.body) : req.body;
  } catch {}

  const { email, id } = body;
  if (!email) {
    return res.status(400).json({ error: "Missing email" });
  }

  const cleanEmail = email.toLowerCase().trim();
  const baseAdmins = [
    "garryamelia6265@gmail.com",
    "jennifer.cisternino2027@gmail.com",
    "ashal.raza@teals.co",
    "tzafar04@gmail.com",
    "annusraees@gmail.com",
  ];
  if (baseAdmins.includes(cleanEmail)) {
    return res.status(200).json({ ok: true, notice: "Admin preserved" });
  }

  try {
    // 0. Check storage file for dynamic admins
    try {
      const { data: adminFile } = await supabase.storage.from("teals-live-store").download("crm-admins.json");
      if (adminFile) {
        const text = await adminFile.text();
        const admins = JSON.parse(text);
        if (Array.isArray(admins) && admins.some((a) => (a?.email || "").toLowerCase().trim() === cleanEmail)) {
          return res.status(200).json({ ok: true, notice: "Dynamic admin preserved" });
        }
      }
    } catch {}

    // 1. Check if profile exists and is approved in profiles table
    const { data: prof } = await supabase
      .from("profiles")
      .select("id, avatar_url, role")
      .eq("email", cleanEmail)
      .maybeSingle();

    if (prof) {
      if (prof.role === "admin") {
        return res.status(200).json({ ok: true, notice: "Admin user" });
      }
      if (prof.avatar_url) {
        try {
          const parsed = JSON.parse(prof.avatar_url);
          if (parsed.approved === true) {
            return res.status(200).json({ ok: true, notice: "Approved agent" });
          }
        } catch {}
      }
    }

    // 2. User is not approved yet — keep auth user in auth.users so their Google OAuth provider identity remains intact, access is gated by profiles table
    return res.status(200).json({ ok: true, notice: "Unapproved Google OAuth user (access gated)" });
  } catch (err: any) {
    console.error("Clean unapproved auth error:", err);
    return res.status(500).json({ error: err.message || "Failed to clean auth user" });
  }
}

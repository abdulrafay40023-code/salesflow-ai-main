import { Pool } from "pg";
import crypto from "node:crypto";

// ── NEON POSTGRES POOL (SINGLETON) ───────────────────────────────────────────
const globalForPg = globalThis as unknown as {
  __tealsPgPool?: Pool;
  __tealsRealtimeListeners?: Set<(msg: RealtimeEnvelope) => void>;
};

export type RealtimeEnvelope =
  | {
      kind: "broadcast";
      channel: string;
      event: string;
      payload: any;
      senderId?: string;
    }
  | {
      kind: "postgres_changes";
      table: string;
      schema: string;
      eventType: "INSERT" | "UPDATE" | "DELETE";
      new: any;
      old: any;
    };

export function getRealtimeListeners(): Set<(msg: RealtimeEnvelope) => void> {
  if (!globalForPg.__tealsRealtimeListeners) {
    globalForPg.__tealsRealtimeListeners = new Set();
  }
  return globalForPg.__tealsRealtimeListeners;
}

export function emitRealtimeEvent(msg: RealtimeEnvelope): void {
  const listeners = getRealtimeListeners();
  for (const fn of listeners) {
    try {
      fn(msg);
    } catch {}
  }
}

export function getPool(): Pool {
  if (globalForPg.__tealsPgPool) return globalForPg.__tealsPgPool;

  const connStr =
    process.env["DATABASE_URL_POOLED"] ||
    process.env["DATABASE_URL"] ||
    "";

  if (!connStr) {
    throw new Error("DATABASE_URL / DATABASE_URL_POOLED is not configured in environment variables.");
  }

  const pool = new Pool({
    connectionString: connStr,
    ssl: { rejectUnauthorized: false },
    max: 10,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000,
  });

  globalForPg.__tealsPgPool = pool;
  return pool;
}

// ── TABLE & COLUMN ALLOWLISTS ────────────────────────────────────────────────
export const TABLE_COLUMNS: Record<string, string[]> = {
  auth_users: ["id", "email", "full_name", "avatar_url", "user_metadata", "app_metadata", "email_confirmed", "created_at", "updated_at"],
  auth_sessions: ["token", "user_id", "email", "user_json", "expires_at", "created_at"],
  profiles: ["id", "email", "full_name", "avatar_url", "role", "created_at"],
  leads: [
    "id", "name", "company", "email", "phone", "status", "assigned_agent_id",
    "assigned_agent_name", "last_contact", "next_follow_up", "source_date",
    "notes", "value", "imported_by", "assigned_at", "contacted_at", "booked_at",
    "won_at", "updated_at", "country", "ip_address", "location", "created_at",
  ],
  meetings: [
    "id", "lead_id", "agent_id", "agent_email", "title", "scheduled_time",
    "reminder_24h_sent", "reminder_1h_sent", "reminder_5m_sent", "completed", "created_at",
  ],
  emails_sent: ["id", "lead_id", "lead_email", "sequence_type", "subject", "status", "sent_at", "replied_at"],
  email_sequences: ["id", "sequence_type", "subject", "body_template", "delay_hours", "is_active", "updated_at"],
  pending_signups: ["id", "name", "email", "phone", "pseudo_name", "role_title", "designation", "department_id", "avatar_initials", "status", "created_at"],
  departments: [
    "id", "name", "description", "icon", "color", "manager_email", "manager_name",
    "team_leader_email", "team_leader_name", "member_emails", "subcategories",
    "created_at", "created_by",
  ],
  projects: [
    "id", "title", "target_department_id", "target_department_name", "subcategory",
    "priority", "status", "client_name", "client_email", "client_phone",
    "client_company", "budget_or_value", "description", "attachments_links",
    "attached_files", "created_by_email", "created_by_name", "created_by_role",
    "created_by_department", "created_at", "updated_at", "claimed_by_email",
    "claimed_by_name", "claimed_by_role", "claimed_at", "completed_at",
    "completed_by_email", "completed_by_name", "completed_by_role",
    "completion_notes", "cancelled_at", "cancelled_by_email", "cancelled_by_name",
    "cancelled_by_role", "cancellation_reason", "seen_by_emails",
    "revision_history", "transfer_history", "comments",
  ],
  crm_storage: ["path", "bucket", "content_type", "data_base64", "size_bytes", "updated_at"],
};

const JSONB_COLUMNS = new Set([
  "user_metadata", "app_metadata", "user_json",
  "member_emails", "subcategories",
  "attached_files", "seen_by_emails", "revision_history", "transfer_history", "comments",
]);

const UUID_COLUMNS = new Set(["id", "user_id", "assigned_agent_id", "lead_id", "agent_id"]);
const TEXT_PK_TABLES = new Set(["departments", "projects", "crm_storage", "auth_sessions"]);

const TIMESTAMPTZ_COLUMNS = new Set([
  "created_at", "updated_at", "expires_at", "last_contact", "next_follow_up",
  "assigned_at", "contacted_at", "booked_at", "won_at", "sent_at", "replied_at",
  "scheduled_time", "claimed_at", "completed_at", "cancelled_at",
]);

const NUMERIC_COLUMNS = new Set(["value", "delay_hours", "size_bytes"]);

const DEFAULT_CONFLICT_COL: Record<string, string> = {
  profiles: "email",
  pending_signups: "email",
  email_sequences: "sequence_type",
  auth_users: "email",
  departments: "id",
  projects: "id",
  crm_storage: "path",
  auth_sessions: "token",
};

function assertValidTable(table: string): string {
  if (!TABLE_COLUMNS[table]) {
    throw new Error(`Invalid table name: ${table}`);
  }
  return table;
}

function assertValidCol(table: string, col: string): string {
  const clean = col.trim();
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(clean) || !TABLE_COLUMNS[table]?.includes(clean)) {
    throw new Error(`Invalid column "${col}" for table "${table}"`);
  }
  return `"${clean}"`;
}

function coerceValueForColumn(table: string, col: string, val: any): any {
  if (val === undefined) return undefined;
  if (JSONB_COLUMNS.has(col)) {
    if (typeof val === "string") {
      try {
        JSON.parse(val);
        return val;
      } catch {
        return JSON.stringify(val);
      }
    }
    return JSON.stringify(val ?? (col.endsWith("_emails") || col.endsWith("_files") || col.endsWith("_history") || col === "comments" || col === "subcategories" ? [] : {}));
  }
  if (col === "id" && TEXT_PK_TABLES.has(table)) {
    return val === "" ? null : val;
  }
  if (UUID_COLUMNS.has(col)) {
    if (val === "" || val === null) return null;
    return val;
  }
  if (TIMESTAMPTZ_COLUMNS.has(col)) {
    if (val === "" || val === null) return null;
    return val;
  }
  if (NUMERIC_COLUMNS.has(col)) {
    if (val === "" || val === null) return 0;
    const n = Number(val);
    return Number.isFinite(n) ? n : 0;
  }
  if (col === "notes") {
    if (Array.isArray(val)) return val.map((x) => String(x));
    if (val === null) return [];
    return [String(val)];
  }
  if (col === "email" && typeof val === "string") {
    return val.toLowerCase().trim();
  }
  return val;
}

export type DbFilter = {
  type: "eq" | "neq" | "ilike" | "like" | "in" | "is" | "gt" | "gte" | "lt" | "lte" | "not" | "or";
  col?: string;
  op?: string;
  val: any;
};

export type DbOrder = {
  col: string;
  ascending?: boolean;
};

export type DbOperationRequest = {
  table: string;
  op: "select" | "insert" | "update" | "upsert" | "delete";
  columns?: string;
  count?: "exact" | "planned" | "estimated" | null;
  head?: boolean;
  filters?: DbFilter[];
  values?: any;
  onConflict?: string;
  order?: DbOrder[];
  limitCount?: number;
  singleMode?: "single" | "maybeSingle" | null;
  returning?: string | null;
};

function buildWhereClause(table: string, filters: DbFilter[], params: any[]): string {
  if (!filters || filters.length === 0) return "";
  const clauses: string[] = [];

  for (const f of filters) {
    if (f.type === "or" && typeof f.val === "string") {
      // Split carefully on comma followed by column.op.
      const parts = f.val.split(/,(?=[a-zA-Z_][a-zA-Z0-9_]*\.(?:eq|neq|ilike|like|is|gt|gte|lt|lte)\.)/);
      const orParts: string[] = [];
      for (const rawPart of parts) {
        const match = rawPart.trim().match(/^([a-zA-Z_][a-zA-Z0-9_]*)\.(eq|neq|ilike|like|is|gt|gte|lt|lte)\.(.*)$/);
        if (!match) continue;
        const cName = match[1] || "";
        const opName = match[2] || "";
        const rawVal = match[3] || "";
        if (!cName || !TABLE_COLUMNS[table]?.includes(cName)) continue;
        const cSql = `"${cName}"`;
        if (opName === "is" && rawVal === "null") {
          orParts.push(`${cSql} IS NULL`);
        } else if (opName === "eq") {
          params.push(rawVal);
          orParts.push(`${cSql} = $${params.length}`);
        } else if (opName === "neq") {
          params.push(rawVal);
          orParts.push(`${cSql} IS DISTINCT FROM $${params.length}`);
        } else if (opName === "ilike") {
          params.push(rawVal);
          orParts.push(`${cSql}::text ILIKE $${params.length}`);
        } else if (opName === "like") {
          params.push(rawVal);
          orParts.push(`${cSql}::text LIKE $${params.length}`);
        } else if (opName === "gt") {
          params.push(rawVal);
          orParts.push(`${cSql} > $${params.length}`);
        } else if (opName === "gte") {
          params.push(rawVal);
          orParts.push(`${cSql} >= $${params.length}`);
        } else if (opName === "lt") {
          params.push(rawVal);
          orParts.push(`${cSql} < $${params.length}`);
        } else if (opName === "lte") {
          params.push(rawVal);
          orParts.push(`${cSql} <= $${params.length}`);
        }
      }
      if (orParts.length > 0) {
        clauses.push(`(${orParts.join(" OR ")})`);
      }
      continue;
    }

    if (!f.col || !TABLE_COLUMNS[table]?.includes(f.col)) continue;
    const cSql = `"${f.col}"`;

    if (f.type === "eq") {
      if (f.val === null) clauses.push(`${cSql} IS NULL`);
      else if (f.col === "email" && typeof f.val === "string") {
        params.push(f.val.toLowerCase().trim());
        clauses.push(`lower(${cSql}) = $${params.length}`);
      } else {
        params.push(f.val);
        clauses.push(`${cSql} = $${params.length}`);
      }
    } else if (f.type === "neq") {
      if (f.val === null) clauses.push(`${cSql} IS NOT NULL`);
      else if (f.col === "email" && typeof f.val === "string") {
        params.push(f.val.toLowerCase().trim());
        clauses.push(`lower(COALESCE(${cSql}, '')) <> $${params.length}`);
      } else {
        params.push(f.val);
        clauses.push(`${cSql} IS DISTINCT FROM $${params.length}`);
      }
    } else if (f.type === "ilike") {
      params.push(f.val);
      clauses.push(`${cSql}::text ILIKE $${params.length}`);
    } else if (f.type === "like") {
      params.push(f.val);
      clauses.push(`${cSql}::text LIKE $${params.length}`);
    } else if (f.type === "in") {
      const arr = Array.isArray(f.val) ? f.val : [];
      if (arr.length === 0) {
        clauses.push("FALSE");
      } else {
        params.push(arr);
        clauses.push(`${cSql} = ANY($${params.length})`);
      }
    } else if (f.type === "is") {
      if (f.val === null) clauses.push(`${cSql} IS NULL`);
      else if (f.val === true) clauses.push(`${cSql} IS TRUE`);
      else if (f.val === false) clauses.push(`${cSql} IS FALSE`);
    } else if (f.type === "gt") {
      params.push(f.val);
      clauses.push(`${cSql} > $${params.length}`);
    } else if (f.type === "gte") {
      params.push(f.val);
      clauses.push(`${cSql} >= $${params.length}`);
    } else if (f.type === "lt") {
      params.push(f.val);
      clauses.push(`${cSql} < $${params.length}`);
    } else if (f.type === "lte") {
      params.push(f.val);
      clauses.push(`${cSql} <= $${params.length}`);
    } else if (f.type === "not") {
      const subOp = (f.op || "").toLowerCase();
      if (subOp === "is" && f.val === null) {
        clauses.push(`${cSql} IS NOT NULL`);
      } else if (subOp === "like") {
        params.push(f.val);
        clauses.push(`(${cSql} IS NULL OR ${cSql}::text NOT LIKE $${params.length})`);
      } else if (subOp === "ilike") {
        params.push(f.val);
        clauses.push(`(${cSql} IS NULL OR ${cSql}::text NOT ILIKE $${params.length})`);
      } else if (subOp === "eq") {
        params.push(f.val);
        clauses.push(`${cSql} IS DISTINCT FROM $${params.length}`);
      } else if (subOp === "in") {
        const arr = Array.isArray(f.val) ? f.val : [];
        if (arr.length > 0) {
          params.push(arr);
          clauses.push(`NOT (${cSql} = ANY($${params.length}))`);
        }
      }
    }
  }

  return clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
}

function parseSelectColumns(table: string, columns?: string): { sqlCols: string; includeLeadsJoin: boolean } {
  const raw = (columns || "*").trim();
  const includeLeadsJoin = table === "meetings" && /\bleads\s*\(\s*\*\s*\)/.test(raw);
  const cleaned = raw.replace(/,?\s*leads\s*\(\s*\*\s*\)/g, "").trim();

  if (!cleaned || cleaned === "*") {
    return { sqlCols: "*", includeLeadsJoin };
  }

  const parts = cleaned
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  const valid = parts.filter((p) => p === "*" || TABLE_COLUMNS[table]?.includes(p));
  if (valid.length === 0 || valid.includes("*")) {
    return { sqlCols: "*", includeLeadsJoin };
  }
  return { sqlCols: valid.map((c) => `"${c}"`).join(", "), includeLeadsJoin };
}

export async function executeDbOperation(req: DbOperationRequest): Promise<{ data: any; error: any; count?: number | null }> {
  try {
    const table = assertValidTable(req.table);
    const pool = getPool();
    const params: any[] = [];

    if (req.op === "select") {
      const { sqlCols, includeLeadsJoin } = parseSelectColumns(table, req.columns);
      const whereSql = buildWhereClause(table, req.filters || [], params);

      if (req.head) {
        const cRes = await pool.query(`SELECT COUNT(*)::int AS cnt FROM public."${table}" ${whereSql}`, params);
        const total = cRes.rows[0]?.cnt ?? 0;
        return { data: null, error: null, count: total };
      }

      let orderSql = "";
      if (Array.isArray(req.order) && req.order.length > 0) {
        const parts = req.order
          .filter((o) => TABLE_COLUMNS[table]?.includes(o.col))
          .map((o) => `"${o.col}" ${o.ascending === false ? "DESC" : "ASC"}`);
        if (parts.length > 0) orderSql = `ORDER BY ${parts.join(", ")}`;
      }

      const limitSql = typeof req.limitCount === "number" && req.limitCount > 0 ? `LIMIT ${Math.floor(req.limitCount)}` : "";
      const sql = `SELECT ${sqlCols} FROM public."${table}" ${whereSql} ${orderSql} ${limitSql}`;
      const res = await pool.query(sql, params);
      let rows = res.rows;

      let exactCount: number | null = null;
      if (req.count === "exact") {
        if (limitSql) {
          const cRes = await pool.query(`SELECT COUNT(*)::int AS cnt FROM public."${table}" ${whereSql}`, params);
          exactCount = cRes.rows[0]?.cnt ?? rows.length;
        } else {
          exactCount = rows.length;
        }
      }

      if (includeLeadsJoin && rows.length > 0) {
        const leadIds = Array.from(new Set(rows.map((r: any) => r.lead_id).filter(Boolean)));
        let leadsMap = new Map<string, any>();
        if (leadIds.length > 0) {
          const lRes = await pool.query(`SELECT * FROM public."leads" WHERE id = ANY($1)`, [leadIds]);
          for (const lr of lRes.rows) leadsMap.set(lr.id, lr);
        }
        rows = rows.map((r: any) => ({
          ...r,
          leads: r.lead_id ? leadsMap.get(r.lead_id) || null : null,
        }));
      }

      if (req.singleMode === "single") {
        if (rows.length === 0) return { data: null, error: { message: "No rows found", code: "PGRST116" }, count: exactCount };
        return { data: rows[0], error: null, count: exactCount };
      }
      if (req.singleMode === "maybeSingle") {
        return { data: rows[0] ?? null, error: null, count: exactCount };
      }
      return { data: rows, error: null, count: exactCount };
    }

    if (req.op === "insert" || req.op === "upsert") {
      const rawRows = Array.isArray(req.values) ? req.values : [req.values];
      const validColsSet = new Set(TABLE_COLUMNS[table]);
      const insertedRows: any[] = [];

      for (const item of rawRows) {
        if (!item || typeof item !== "object") continue;
        const cleanEntries: [string, any][] = [];
        for (const [k, v] of Object.entries(item)) {
          if (!validColsSet.has(k) || v === undefined) continue;
          const coerced = coerceValueForColumn(table, k, v);
          if (coerced !== undefined) cleanEntries.push([k, coerced]);
        }
        if (cleanEntries.length === 0) continue;

        // Ensure UUID PK if table is profiles/auth_users and no id supplied
        if ((table === "profiles" || table === "pending_signups" || table === "leads" || table === "meetings" || table === "emails_sent") && !cleanEntries.some(([k]) => k === "id")) {
          // PG default gen_random_uuid() handles it cleanly
        }

        const rowParams: any[] = [];
        const colNamesSql = cleanEntries.map(([k]) => `"${k}"`).join(", ");
        const placeholdersSql = cleanEntries
          .map(([k, v]) => {
            rowParams.push(v);
            return JSONB_COLUMNS.has(k) ? `$${rowParams.length}::jsonb` : `$${rowParams.length}`;
          })
          .join(", ");

        let conflictSql = "";
        if (req.op === "upsert") {
          let conflictCol = req.onConflict || DEFAULT_CONFLICT_COL[table] || "id";
          if (!validColsSet.has(conflictCol)) conflictCol = "id";
          if (!cleanEntries.some(([k]) => k === conflictCol) && cleanEntries.some(([k]) => k === "email") && validColsSet.has("email")) {
            conflictCol = "email";
          }
          const updateCols = cleanEntries
            .map(([k]) => k)
            .filter((k) => k !== conflictCol && k !== "id" && k !== "created_at");

          if (updateCols.length > 0) {
            const setClause = updateCols.map((k) => `"${k}" = EXCLUDED."${k}"`).join(", ");
            conflictSql = `ON CONFLICT ("${conflictCol}") DO UPDATE SET ${setClause}`;
          } else {
            conflictSql = `ON CONFLICT ("${conflictCol}") DO NOTHING`;
          }
        }

        const retCols = req.returning ? parseSelectColumns(table, req.returning).sqlCols : "*";
        const sql = `INSERT INTO public."${table}" (${colNamesSql}) VALUES (${placeholdersSql}) ${conflictSql} RETURNING ${retCols}`;
        const res = await pool.query(sql, rowParams);
        for (const r of res.rows) {
          insertedRows.push(r);
          emitRealtimeEvent({
            kind: "postgres_changes",
            table,
            schema: "public",
            eventType: req.op === "upsert" ? "UPDATE" : "INSERT",
            new: r,
            old: null,
          });
        }
      }

      if (req.singleMode === "single") {
        if (insertedRows.length === 0) return { data: null, error: { message: "Insert returned no rows" } };
        return { data: insertedRows[0], error: null };
      }
      if (req.singleMode === "maybeSingle") {
        return { data: insertedRows[0] ?? null, error: null };
      }
      return { data: insertedRows, error: null };
    }

    if (req.op === "update") {
      const validColsSet = new Set(TABLE_COLUMNS[table]);
      const patch = req.values || {};
      const setClauses: string[] = [];
      for (const [k, v] of Object.entries(patch)) {
        if (!validColsSet.has(k) || v === undefined || k === "id") continue;
        const coerced = coerceValueForColumn(table, k, v);
        if (coerced === undefined) continue;
        params.push(coerced);
        setClauses.push(JSONB_COLUMNS.has(k) ? `"${k}" = $${params.length}::jsonb` : `"${k}" = $${params.length}`);
      }

      if (setClauses.length === 0) {
        return { data: [], error: null };
      }

      const whereSql = buildWhereClause(table, req.filters || [], params);
      const retCols = req.returning ? parseSelectColumns(table, req.returning).sqlCols : "*";
      const sql = `UPDATE public."${table}" SET ${setClauses.join(", ")} ${whereSql} RETURNING ${retCols}`;
      const res = await pool.query(sql, params);
      for (const r of res.rows) {
        emitRealtimeEvent({
          kind: "postgres_changes",
          table,
          schema: "public",
          eventType: "UPDATE",
          new: r,
          old: null,
        });
      }

      if (req.singleMode === "single") {
        if (res.rows.length === 0) return { data: null, error: { message: "No rows updated" } };
        return { data: res.rows[0], error: null };
      }
      if (req.singleMode === "maybeSingle") {
        return { data: res.rows[0] ?? null, error: null };
      }
      return { data: res.rows, error: null };
    }

    if (req.op === "delete") {
      const whereSql = buildWhereClause(table, req.filters || [], params);
      const sql = `DELETE FROM public."${table}" ${whereSql} RETURNING *`;
      const res = await pool.query(sql, params);
      for (const r of res.rows) {
        emitRealtimeEvent({
          kind: "postgres_changes",
          table,
          schema: "public",
          eventType: "DELETE",
          new: null,
          old: r,
        });
      }
      return { data: res.rows, error: null };
    }

    return { data: null, error: { message: `Unsupported op: ${req.op}` } };
  } catch (err: any) {
    console.error("[neon-db error]", req.table, req.op, err?.message);
    return { data: null, error: { message: err?.message || "Database error", code: err?.code } };
  }
}

// ── STORAGE HELPERS (REPLACES SUPABASE STORAGE) ──────────────────────────────
export async function storageUpload(
  bucket: string,
  filePath: string,
  buffer: Buffer,
  contentType = "application/octet-stream"
): Promise<{ data: { path: string } | null; error: any }> {
  try {
    const cleanPath = `${bucket}/${filePath.replace(/^\/+/, "")}`;
    const pool = getPool();
    await pool.query(
      `INSERT INTO public.crm_storage (path, bucket, content_type, data_base64, size_bytes, updated_at)
       VALUES ($1, $2, $3, $4, $5, now())
       ON CONFLICT (path) DO UPDATE SET
         content_type = EXCLUDED.content_type,
         data_base64 = EXCLUDED.data_base64,
         size_bytes = EXCLUDED.size_bytes,
         updated_at = now()`,
      [cleanPath, bucket, contentType, buffer.toString("base64"), buffer.length]
    );
    return { data: { path: filePath }, error: null };
  } catch (err: any) {
    return { data: null, error: { message: err?.message || "Storage upload error" } };
  }
}

export async function storageDownload(
  bucket: string,
  filePath: string
): Promise<{ data: { buffer: Buffer; contentType: string } | null; error: any }> {
  try {
    const cleanPath = `${bucket}/${filePath.replace(/^\/+/, "")}`;
    const pool = getPool();
    const res = await pool.query(
      `SELECT content_type, data_base64 FROM public.crm_storage WHERE path = $1 LIMIT 1`,
      [cleanPath]
    );
    if (res.rows.length === 0) {
      return { data: null, error: { message: "Object not found", code: "NoSuchKey" } };
    }
    const row = res.rows[0];
    return {
      data: {
        buffer: Buffer.from(row.data_base64, "base64"),
        contentType: row.content_type || "application/octet-stream",
      },
      error: null,
    };
  } catch (err: any) {
    return { data: null, error: { message: err?.message || "Storage download error" } };
  }
}

// ── AUTH HELPERS (REPLACES SUPABASE AUTH) ────────────────────────────────────
export async function listAuthUsers(): Promise<{ users: any[] }> {
  const pool = getPool();
  const res = await pool.query(`SELECT * FROM public.auth_users ORDER BY created_at DESC`);
  return {
    users: res.rows.map((u: any) => ({
      id: u.id,
      email: u.email,
      user_metadata: { ...(u.user_metadata || {}), full_name: u.full_name || u.user_metadata?.full_name },
      app_metadata: u.app_metadata || {},
      email_confirmed_at: u.email_confirmed ? u.created_at : null,
      created_at: u.created_at,
    })),
  };
}

export async function createOrUpdateAuthUser(payload: {
  email: string;
  full_name?: string;
  avatar_url?: string;
  user_metadata?: Record<string, any>;
}): Promise<{ user: any; error: any }> {
  try {
    const cleanEmail = payload.email.toLowerCase().trim();
    const pool = getPool();
    const res = await pool.query(
      `INSERT INTO public.auth_users (email, full_name, avatar_url, user_metadata, app_metadata, email_confirmed, created_at, updated_at)
       VALUES ($1, $2, $3, $4::jsonb, '{"provider":"google","providers":["google","email"]}'::jsonb, true, now(), now())
       ON CONFLICT (email) DO UPDATE SET
         full_name = COALESCE(NULLIF(EXCLUDED.full_name, ''), public.auth_users.full_name),
         avatar_url = COALESCE(NULLIF(EXCLUDED.avatar_url, ''), public.auth_users.avatar_url),
         user_metadata = public.auth_users.user_metadata || EXCLUDED.user_metadata,
         updated_at = now()
       RETURNING *`,
      [
        cleanEmail,
        payload.full_name || payload.user_metadata?.["full_name"] || cleanEmail.split("@")[0],
        payload.avatar_url || null,
        JSON.stringify(payload.user_metadata || { full_name: payload.full_name }),
      ]
    );
    const u = res.rows[0];
    return {
      user: {
        id: u.id,
        email: u.email,
        user_metadata: { ...(u.user_metadata || {}), full_name: u.full_name },
        app_metadata: u.app_metadata || {},
      },
      error: null,
    };
  } catch (err: any) {
    return { user: null, error: { message: err?.message || "Auth user error" } };
  }
}

export async function updateAuthUserById(
  id: string,
  patch: { user_metadata?: Record<string, any>; email_confirm?: boolean }
): Promise<{ user: any; error: any }> {
  try {
    const pool = getPool();
    const fullName = patch.user_metadata?.["full_name"] || patch.user_metadata?.["name"] || null;
    const res = await pool.query(
      `UPDATE public.auth_users
       SET full_name = COALESCE($2, full_name),
           user_metadata = user_metadata || $3::jsonb,
           email_confirmed = COALESCE($4, email_confirmed),
           updated_at = now()
       WHERE id = $1
       RETURNING *`,
      [id, fullName, JSON.stringify(patch.user_metadata || {}), patch.email_confirm ?? true]
    );
    return { user: res.rows[0] || null, error: null };
  } catch (err: any) {
    return { user: null, error: { message: err?.message || "Update auth user error" } };
  }
}

export async function deleteAuthUserById(id: string): Promise<{ error: any }> {
  try {
    const pool = getPool();
    await pool.query(`DELETE FROM public.auth_sessions WHERE user_id = $1`, [id]);
    await pool.query(`DELETE FROM public.auth_users WHERE id = $1`, [id]);
    return { error: null };
  } catch (err: any) {
    return { error: { message: err?.message || "Delete auth user error" } };
  }
}

export async function createAuthSession(user: {
  id: string;
  email: string;
  user_metadata?: Record<string, any>;
}): Promise<{ token: string; session: any }> {
  const token = crypto.randomBytes(32).toString("hex");
  const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
  const pool = getPool();
  await pool.query(
    `INSERT INTO public.auth_sessions (token, user_id, email, user_json, expires_at)
     VALUES ($1, $2, $3, $4::jsonb, $5)`,
    [token, user.id, user.email.toLowerCase().trim(), JSON.stringify(user), expiresAt]
  );
  return {
    token,
    session: {
      access_token: token,
      token_type: "bearer",
      expires_at: Math.floor(new Date(expiresAt).getTime() / 1000),
      user,
    },
  };
}

export async function getAuthSessionByToken(token: string): Promise<any | null> {
  if (!token) return null;
  const pool = getPool();
  const res = await pool.query(
    `SELECT * FROM public.auth_sessions WHERE token = $1 AND expires_at > now() LIMIT 1`,
    [token]
  );
  if (res.rows.length === 0) return null;
  const row = res.rows[0];
  return {
    access_token: row.token,
    token_type: "bearer",
    expires_at: Math.floor(new Date(row.expires_at).getTime() / 1000),
    user: row.user_json,
  };
}

export async function deleteAuthSessionByToken(token: string): Promise<void> {
  if (!token) return;
  const pool = getPool();
  await pool.query(`DELETE FROM public.auth_sessions WHERE token = $1`, [token]);
}

export function registerNeonBridgeOnGlobal(): void {
  (globalThis as any).__TEALS_NEON_BRIDGE__ = {
    executeDbOperation,
    storageUpload,
    storageDownload,
    listAuthUsers,
    createOrUpdateAuthUser,
    updateAuthUserById,
    deleteAuthUserById,
    createAuthSession,
    getAuthSessionByToken,
    deleteAuthSessionByToken,
    emitRealtimeEvent,
  };
}

import crypto from "node:crypto";

// ── TURSO HTTP PIPELINE CLIENT (ZERO NATIVE BINARIES, ZERO QUOTA SLEEP ISSUES) ──
const DEFAULT_TURSO_URL = "libsql://teals-prod-jenny-q34.aws-us-east-1.turso.io";
const DEFAULT_TURSO_TOKEN =
  "eyJhbGciOiJFZERTQSIsInR5cCI6IkpXVCJ9.eyJhIjoicnciLCJpYXQiOjE3OTc0NTY0OTMsImlkIjoiMDFhMjgwYzAtNWYwMS03NGExLWFjMTQtMjUzNzE3Y2RmNGQ5Iiwia2lkIjoiOVJYQzJpWlhsN3dyOEJTVDVHMkhUazRuMzNjNy1IdWpycDRYalduZFlNRSIsInJpZCI6ImQ0MjZjNDBhLTY3N2ItNDczMS1hZjRmLWY3YzAzMzI0YTVhNiJ9.bH_MzOc9r2P6IS9x-NcNo_RxHymx9Qam67uDqGHOrAMsDsNjWel6q97GNKOQyvy15nmoAk2z5PZt8_t-cxgUBA";

const globalForDb = globalThis as unknown as {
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
  if (!globalForDb.__tealsRealtimeListeners) {
    globalForDb.__tealsRealtimeListeners = new Set();
  }
  return globalForDb.__tealsRealtimeListeners;
}

export function emitRealtimeEvent(msg: RealtimeEnvelope): void {
  const listeners = getRealtimeListeners();
  for (const fn of listeners) {
    try {
      fn(msg);
    } catch {}
  }
}

function getTursoConfig() {
  const rawUrl = (process.env["TURSO_DATABASE_URL"] || DEFAULT_TURSO_URL).trim();
  const httpUrl = rawUrl.replace(/^libsql:\/\//i, "https://").replace(/\/+$/, "") + "/v2/pipeline";
  const token = (process.env["TURSO_AUTH_TOKEN"] || DEFAULT_TURSO_TOKEN).trim();
  return { httpUrl, token };
}

function encodeArg(v: any): any {
  if (v === null || v === undefined) return { type: "null" };
  if (typeof v === "boolean") return { type: "integer", value: v ? "1" : "0" };
  if (typeof v === "number") {
    if (!Number.isFinite(v)) return { type: "null" };
    return Number.isInteger(v) ? { type: "integer", value: String(v) } : { type: "float", value: v };
  }
  if (Buffer.isBuffer(v)) return { type: "blob", base64: v.toString("base64") };
  if (v instanceof Uint8Array) return { type: "blob", base64: Buffer.from(v).toString("base64") };
  if (v instanceof Date) return { type: "text", value: v.toISOString() };
  if (typeof v === "string") return { type: "text", value: v };
  return { type: "text", value: JSON.stringify(v) };
}

function decodeCell(cell: any): any {
  if (!cell || cell.type === "null") return null;
  if (cell.type === "integer") return Number(cell.value);
  if (cell.type === "float") return Number(cell.value);
  if (cell.type === "blob") return Buffer.from(cell.base64 || "", "base64");
  return cell.value ?? null;
}

export async function tursoQuery(sql: string, args: any[] = []): Promise<{ rows: any[]; rowCount: number }> {
  const { httpUrl, token } = getTursoConfig();
  const res = await fetch(httpUrl, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      requests: [
        {
          type: "execute",
          stmt: {
            sql,
            ...(args.length > 0 ? { args: args.map(encodeArg) } : {}),
          },
        },
        { type: "close" },
      ],
    }),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`Turso HTTP ${res.status}: ${errText.slice(0, 300)}`);
  }

  const json: any = await res.json();
  const first = json?.results?.[0];
  if (!first || first.type === "error") {
    const msg = first?.error?.message || "Turso SQL error";
    const err: any = new Error(msg);
    err.code = first?.error?.code;
    throw err;
  }

  const r = first.response?.result || {};
  const cols: string[] = (r.cols || []).map((c: any) => c.name);
  const rows = (r.rows || []).map((row: any[]) => {
    const obj: Record<string, any> = {};
    for (let i = 0; i < cols.length; i++) {
      obj[cols[i]] = decodeCell(row[i]);
    }
    return obj;
  });
  return { rows, rowCount: Number(r.affected_row_count ?? rows.length) };
}

export function getPool() {
  return {
    query: (sql: string, params: any[] = []) => tursoQuery(sql, params),
  };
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

const JSON_COLUMNS = new Set([
  "user_metadata", "app_metadata", "user_json", "notes",
  "member_emails", "subcategories",
  "attached_files", "seen_by_emails", "revision_history", "transfer_history", "comments",
]);

const ARRAY_JSON_COLUMNS = new Set([
  "notes", "member_emails", "subcategories",
  "attached_files", "seen_by_emails", "revision_history", "transfer_history", "comments",
]);

const BOOLEAN_COLUMNS = new Set([
  "email_confirmed", "is_active",
  "reminder_24h_sent", "reminder_1h_sent", "reminder_5m_sent", "completed",
]);

const UUID_PK_TABLES = new Set([
  "auth_users", "profiles", "leads", "meetings", "emails_sent", "email_sequences", "pending_signups",
]);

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

function hydrateRow(row: any): any {
  if (!row || typeof row !== "object") return row;
  const out: Record<string, any> = { ...row };
  for (const [k, v] of Object.entries(out)) {
    if (JSON_COLUMNS.has(k)) {
      if (typeof v === "string") {
        try {
          out[k] = JSON.parse(v);
        } catch {
          out[k] = ARRAY_JSON_COLUMNS.has(k) ? [] : {};
        }
      } else if (v === null || v === undefined) {
        out[k] = ARRAY_JSON_COLUMNS.has(k) ? [] : {};
      }
    } else if (BOOLEAN_COLUMNS.has(k)) {
      if (v !== null && v !== undefined) {
        out[k] = v === true || v === 1 || v === "1" || v === "true";
      }
    }
  }
  return out;
}

function coerceValueForColumn(table: string, col: string, val: any): any {
  if (val === undefined) return undefined;
  if (col === "notes") {
    if (Array.isArray(val)) return JSON.stringify(val.map((x) => String(x)));
    if (val === null) return "[]";
    if (typeof val === "string") {
      try {
        const parsed = JSON.parse(val);
        if (Array.isArray(parsed)) return JSON.stringify(parsed.map((x) => String(x)));
      } catch {}
      return JSON.stringify([val]);
    }
    return JSON.stringify([String(val)]);
  }
  if (JSON_COLUMNS.has(col)) {
    if (typeof val === "string") {
      try {
        JSON.parse(val);
        return val;
      } catch {
        return JSON.stringify(val);
      }
    }
    return JSON.stringify(val ?? (ARRAY_JSON_COLUMNS.has(col) ? [] : {}));
  }
  if (BOOLEAN_COLUMNS.has(col)) {
    return val ? 1 : 0;
  }
  if (col === "id" && TEXT_PK_TABLES.has(table)) {
    return val === "" ? null : val;
  }
  if (TIMESTAMPTZ_COLUMNS.has(col)) {
    if (val === "" || val === null) return null;
    return val instanceof Date ? val.toISOString() : String(val);
  }
  if (NUMERIC_COLUMNS.has(col)) {
    if (val === "" || val === null) return 0;
    const n = Number(val);
    return Number.isFinite(n) ? n : 0;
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
          params.push(BOOLEAN_COLUMNS.has(cName) ? (rawVal === "true" || rawVal === "1" ? 1 : 0) : rawVal);
          orParts.push(`${cSql} = ?`);
        } else if (opName === "neq") {
          params.push(rawVal);
          orParts.push(`${cSql} IS NOT ?`);
        } else if (opName === "ilike") {
          params.push(rawVal);
          orParts.push(`lower(CAST(${cSql} AS TEXT)) LIKE lower(?)`);
        } else if (opName === "like") {
          params.push(rawVal);
          orParts.push(`CAST(${cSql} AS TEXT) LIKE ?`);
        } else if (opName === "gt") {
          params.push(rawVal);
          orParts.push(`${cSql} > ?`);
        } else if (opName === "gte") {
          params.push(rawVal);
          orParts.push(`${cSql} >= ?`);
        } else if (opName === "lt") {
          params.push(rawVal);
          orParts.push(`${cSql} < ?`);
        } else if (opName === "lte") {
          params.push(rawVal);
          orParts.push(`${cSql} <= ?`);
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
        clauses.push(`lower(${cSql}) = ?`);
      } else {
        params.push(BOOLEAN_COLUMNS.has(f.col) ? (f.val ? 1 : 0) : f.val);
        clauses.push(`${cSql} = ?`);
      }
    } else if (f.type === "neq") {
      if (f.val === null) clauses.push(`${cSql} IS NOT NULL`);
      else if (f.col === "email" && typeof f.val === "string") {
        params.push(f.val.toLowerCase().trim());
        clauses.push(`lower(COALESCE(${cSql}, '')) <> ?`);
      } else {
        params.push(BOOLEAN_COLUMNS.has(f.col) ? (f.val ? 1 : 0) : f.val);
        clauses.push(`${cSql} IS NOT ?`);
      }
    } else if (f.type === "ilike") {
      params.push(f.val);
      clauses.push(`lower(CAST(${cSql} AS TEXT)) LIKE lower(?)`);
    } else if (f.type === "like") {
      params.push(f.val);
      clauses.push(`CAST(${cSql} AS TEXT) LIKE ?`);
    } else if (f.type === "in") {
      const arr = Array.isArray(f.val) ? f.val : [];
      if (arr.length === 0) {
        clauses.push("0 = 1");
      } else {
        const ph = arr.map(() => "?").join(", ");
        for (const item of arr) params.push(item);
        clauses.push(`${cSql} IN (${ph})`);
      }
    } else if (f.type === "is") {
      if (f.val === null) clauses.push(`${cSql} IS NULL`);
      else if (f.val === true) clauses.push(`${cSql} = 1`);
      else if (f.val === false) clauses.push(`${cSql} = 0`);
    } else if (f.type === "gt") {
      params.push(f.val);
      clauses.push(`${cSql} > ?`);
    } else if (f.type === "gte") {
      params.push(f.val);
      clauses.push(`${cSql} >= ?`);
    } else if (f.type === "lt") {
      params.push(f.val);
      clauses.push(`${cSql} < ?`);
    } else if (f.type === "lte") {
      params.push(f.val);
      clauses.push(`${cSql} <= ?`);
    } else if (f.type === "not") {
      const subOp = (f.op || "").toLowerCase();
      if (subOp === "is" && f.val === null) {
        clauses.push(`${cSql} IS NOT NULL`);
      } else if (subOp === "like") {
        params.push(f.val);
        clauses.push(`(${cSql} IS NULL OR CAST(${cSql} AS TEXT) NOT LIKE ?)`);
      } else if (subOp === "ilike") {
        params.push(f.val);
        clauses.push(`(${cSql} IS NULL OR lower(CAST(${cSql} AS TEXT)) NOT LIKE lower(?))`);
      } else if (subOp === "eq") {
        params.push(BOOLEAN_COLUMNS.has(f.col) ? (f.val ? 1 : 0) : f.val);
        clauses.push(`${cSql} IS NOT ?`);
      } else if (subOp === "in") {
        const arr = Array.isArray(f.val) ? f.val : [];
        if (arr.length > 0) {
          const ph = arr.map(() => "?").join(", ");
          for (const item of arr) params.push(item);
          clauses.push(`(${cSql} IS NULL OR ${cSql} NOT IN (${ph}))`);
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
    const params: any[] = [];

    if (req.op === "select") {
      const { sqlCols, includeLeadsJoin } = parseSelectColumns(table, req.columns);
      const whereSql = buildWhereClause(table, req.filters || [], params);

      if (req.head) {
        const cRes = await tursoQuery(`SELECT COUNT(*) AS cnt FROM "${table}" ${whereSql}`, params);
        const total = Number(cRes.rows[0]?.cnt ?? 0);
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
      const sql = `SELECT ${sqlCols} FROM "${table}" ${whereSql} ${orderSql} ${limitSql}`;
      const res = await tursoQuery(sql, params);
      let rows = res.rows.map(hydrateRow);

      let exactCount: number | null = null;
      if (req.count === "exact") {
        if (limitSql) {
          const cRes = await tursoQuery(`SELECT COUNT(*) AS cnt FROM "${table}" ${whereSql}`, params);
          exactCount = Number(cRes.rows[0]?.cnt ?? rows.length);
        } else {
          exactCount = rows.length;
        }
      }

      if (includeLeadsJoin && rows.length > 0) {
        const leadIds = Array.from(new Set(rows.map((r: any) => r.lead_id).filter(Boolean)));
        const leadsMap = new Map<string, any>();
        if (leadIds.length > 0) {
          const ph = leadIds.map(() => "?").join(", ");
          const lRes = await tursoQuery(`SELECT * FROM "leads" WHERE id IN (${ph})`, leadIds);
          for (const lr of lRes.rows) {
            const hydrated = hydrateRow(lr);
            leadsMap.set(hydrated.id, hydrated);
          }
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
      const nowIso = new Date().toISOString();

      for (const item of rawRows) {
        if (!item || typeof item !== "object") continue;
        const cleanMap = new Map<string, any>();
        for (const [k, v] of Object.entries(item)) {
          if (!validColsSet.has(k) || v === undefined) continue;
          const coerced = coerceValueForColumn(table, k, v);
          if (coerced !== undefined) cleanMap.set(k, coerced);
        }
        if (cleanMap.size === 0) continue;

        // Auto-generate UUID primary keys for SQLite where Postgres used gen_random_uuid()
        if (UUID_PK_TABLES.has(table) && (!cleanMap.has("id") || !cleanMap.get("id"))) {
          cleanMap.set("id", crypto.randomUUID());
        }
        if (validColsSet.has("created_at") && !cleanMap.has("created_at")) {
          cleanMap.set("created_at", nowIso);
        }
        if (validColsSet.has("updated_at") && !cleanMap.has("updated_at") && (table === "auth_users" || table === "email_sequences" || table === "projects" || table === "crm_storage")) {
          cleanMap.set("updated_at", nowIso);
        }
        if (table === "emails_sent" && !cleanMap.has("sent_at")) {
          cleanMap.set("sent_at", nowIso);
        }

        const cleanEntries = Array.from(cleanMap.entries());
        const rowParams: any[] = [];
        const colNamesSql = cleanEntries.map(([k]) => `"${k}"`).join(", ");
        const placeholdersSql = cleanEntries
          .map(([, v]) => {
            rowParams.push(v);
            return "?";
          })
          .join(", ");

        let conflictSql = "";
        if (req.op === "upsert") {
          let conflictCol = req.onConflict || DEFAULT_CONFLICT_COL[table] || "id";
          if (!validColsSet.has(conflictCol)) conflictCol = "id";
          if (!cleanMap.has(conflictCol) && cleanMap.has("email") && validColsSet.has("email")) {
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
        const sql = `INSERT INTO "${table}" (${colNamesSql}) VALUES (${placeholdersSql}) ${conflictSql} RETURNING ${retCols}`;
        const res = await tursoQuery(sql, rowParams);
        for (const rawR of res.rows) {
          const r = hydrateRow(rawR);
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
        setClauses.push(`"${k}" = ?`);
      }

      if (setClauses.length === 0) {
        return { data: [], error: null };
      }

      const whereSql = buildWhereClause(table, req.filters || [], params);
      const retCols = req.returning ? parseSelectColumns(table, req.returning).sqlCols : "*";
      const sql = `UPDATE "${table}" SET ${setClauses.join(", ")} ${whereSql} RETURNING ${retCols}`;
      const res = await tursoQuery(sql, params);
      const hydratedRows = res.rows.map(hydrateRow);
      for (const r of hydratedRows) {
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
        if (hydratedRows.length === 0) return { data: null, error: { message: "No rows updated" } };
        return { data: hydratedRows[0], error: null };
      }
      if (req.singleMode === "maybeSingle") {
        return { data: hydratedRows[0] ?? null, error: null };
      }
      return { data: hydratedRows, error: null };
    }

    if (req.op === "delete") {
      const whereSql = buildWhereClause(table, req.filters || [], params);
      const sql = `DELETE FROM "${table}" ${whereSql} RETURNING *`;
      const res = await tursoQuery(sql, params);
      const hydratedRows = res.rows.map(hydrateRow);
      for (const r of hydratedRows) {
        emitRealtimeEvent({
          kind: "postgres_changes",
          table,
          schema: "public",
          eventType: "DELETE",
          new: null,
          old: r,
        });
      }
      return { data: hydratedRows, error: null };
    }

    return { data: null, error: { message: `Unsupported op: ${req.op}` } };
  } catch (err: any) {
    console.error("[turso-db error]", req.table, req.op, err?.message);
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
    const nowIso = new Date().toISOString();
    await tursoQuery(
      `INSERT INTO crm_storage (path, bucket, content_type, data_base64, size_bytes, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (path) DO UPDATE SET
         content_type = EXCLUDED.content_type,
         data_base64 = EXCLUDED.data_base64,
         size_bytes = EXCLUDED.size_bytes,
         updated_at = EXCLUDED.updated_at`,
      [cleanPath, bucket, contentType, buffer.toString("base64"), buffer.length, nowIso]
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
    const res = await tursoQuery(
      `SELECT content_type, data_base64 FROM crm_storage WHERE path = ? LIMIT 1`,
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
  const res = await tursoQuery(`SELECT * FROM auth_users ORDER BY created_at DESC`);
  return {
    users: res.rows.map((raw: any) => {
      const u = hydrateRow(raw);
      return {
        id: u.id,
        email: u.email,
        user_metadata: { ...(u.user_metadata || {}), full_name: u.full_name || u.user_metadata?.full_name },
        app_metadata: u.app_metadata || {},
        email_confirmed_at: u.email_confirmed ? u.created_at : null,
        created_at: u.created_at,
      };
    }),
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
    const nowIso = new Date().toISOString();
    const existingRes = await tursoQuery(`SELECT * FROM auth_users WHERE lower(email) = ? LIMIT 1`, [cleanEmail]);
    const existing = existingRes.rows[0] ? hydrateRow(existingRes.rows[0]) : null;
    const mergedMeta = {
      ...(existing?.user_metadata || {}),
      ...(payload.user_metadata || { full_name: payload.full_name }),
    };
    const nextName =
      payload.full_name ||
      payload.user_metadata?.["full_name"] ||
      existing?.full_name ||
      cleanEmail.split("@")[0];
    const nextAvatar = payload.avatar_url || existing?.avatar_url || null;

    const res = await tursoQuery(
      `INSERT INTO auth_users (id, email, full_name, avatar_url, user_metadata, app_metadata, email_confirmed, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)
       ON CONFLICT (email) DO UPDATE SET
         full_name = EXCLUDED.full_name,
         avatar_url = EXCLUDED.avatar_url,
         user_metadata = EXCLUDED.user_metadata,
         updated_at = EXCLUDED.updated_at
       RETURNING *`,
      [
        existing?.id || crypto.randomUUID(),
        cleanEmail,
        nextName,
        nextAvatar,
        JSON.stringify(mergedMeta),
        JSON.stringify(existing?.app_metadata || { provider: "email", providers: ["email"] }),
        existing?.created_at || nowIso,
        nowIso,
      ]
    );
    const u = hydrateRow(res.rows[0]);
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
    const existingRes = await tursoQuery(`SELECT * FROM auth_users WHERE id = ? LIMIT 1`, [id]);
    const existing = existingRes.rows[0] ? hydrateRow(existingRes.rows[0]) : null;
    if (!existing) return { user: null, error: null };

    const mergedMeta = { ...(existing.user_metadata || {}), ...(patch.user_metadata || {}) };
    const fullName = patch.user_metadata?.["full_name"] || patch.user_metadata?.["name"] || existing.full_name || null;
    const emailConfirmed = patch.email_confirm === undefined ? (existing.email_confirmed ? 1 : 0) : patch.email_confirm ? 1 : 0;
    const nowIso = new Date().toISOString();

    const res = await tursoQuery(
      `UPDATE auth_users
       SET full_name = ?,
           user_metadata = ?,
           email_confirmed = ?,
           updated_at = ?
       WHERE id = ?
       RETURNING *`,
      [fullName, JSON.stringify(mergedMeta), emailConfirmed, nowIso, id]
    );
    return { user: res.rows[0] ? hydrateRow(res.rows[0]) : null, error: null };
  } catch (err: any) {
    return { user: null, error: { message: err?.message || "Update auth user error" } };
  }
}

export async function deleteAuthUserById(id: string): Promise<{ error: any }> {
  try {
    await tursoQuery(`DELETE FROM auth_sessions WHERE user_id = ?`, [id]);
    await tursoQuery(`DELETE FROM auth_users WHERE id = ?`, [id]);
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
  const nowIso = new Date().toISOString();
  const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
  await tursoQuery(
    `INSERT INTO auth_sessions (token, user_id, email, user_json, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [token, user.id, user.email.toLowerCase().trim(), JSON.stringify(user), expiresAt, nowIso]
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
  const nowIso = new Date().toISOString();
  const res = await tursoQuery(
    `SELECT * FROM auth_sessions WHERE token = ? AND expires_at > ? LIMIT 1`,
    [token, nowIso]
  );
  if (res.rows.length === 0) return null;
  const row = hydrateRow(res.rows[0]);
  return {
    access_token: row.token,
    token_type: "bearer",
    expires_at: Math.floor(new Date(row.expires_at).getTime() / 1000),
    user: row.user_json,
  };
}

export async function deleteAuthSessionByToken(token: string): Promise<void> {
  if (!token) return;
  await tursoQuery(`DELETE FROM auth_sessions WHERE token = ?`, [token]);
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

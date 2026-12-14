// Neon Postgres + Custom Realtime/Auth Backend Adapter (Replaces Supabase completely)

export const SUPABASE_URL =
  typeof window !== "undefined"
    ? window.location.origin
    : process.env["SITE_URL"] || "https://salesflow-ai-main-seven.vercel.app";

export const SUPABASE_ANON_KEY = "neon-selfhosted-backend";

const AUTH_TOKEN_STORAGE_KEY = "teals_auth_token";

type DbFilter = {
  type: "eq" | "neq" | "ilike" | "like" | "in" | "is" | "gt" | "gte" | "lt" | "lte" | "not" | "or";
  col?: string;
  op?: string;
  val: any;
};

type DbOrder = { col: string; ascending?: boolean };

function getServerBridge(): any {
  return typeof window === "undefined" ? (globalThis as any).__TEALS_NEON_BRIDGE__ : null;
}

function getApiBase(): string {
  if (typeof window !== "undefined") return "";
  return process.env["SITE_URL"] || `http://127.0.0.1:${process.env["PORT"] || 7860}`;
}

async function callServerDb(payload: any): Promise<{ data: any; error: any; count?: number | null }> {
  const bridge = getServerBridge();
  if (bridge?.executeDbOperation) {
    return await bridge.executeDbOperation(payload);
  }
  try {
    const res = await fetch(`${getApiBase()}/api/db`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const json = await res.json();
    return { data: json?.data ?? null, error: json?.error ?? null, count: json?.count ?? null };
  } catch (err: any) {
    return { data: null, error: { message: err?.message || "Network DB error" }, count: null };
  }
}

class NeonQueryBuilder implements PromiseLike<{ data: any; error: any; count?: number | null }> {
  private table: string;
  private op: "select" | "insert" | "update" | "upsert" | "delete" = "select";
  private columns: string = "*";
  private countMode: "exact" | "planned" | "estimated" | null = null;
  private headMode = false;
  private filters: DbFilter[] = [];
  private values: any = undefined;
  private onConflict?: string;
  private orderList: DbOrder[] = [];
  private limitCount?: number;
  private singleMode: "single" | "maybeSingle" | null = null;
  private returningCols: string | null = null;
  private executedPromise?: Promise<{ data: any; error: any; count?: number | null }>;

  constructor(table: string) {
    this.table = table;
  }

  select(columns = "*", opts?: { count?: "exact" | "planned" | "estimated"; head?: boolean }) {
    if (this.op === "select") {
      this.columns = columns;
      if (opts?.count) this.countMode = opts.count;
      if (opts?.head) this.headMode = true;
    } else {
      this.returningCols = columns;
    }
    return this;
  }

  insert(values: any) {
    this.op = "insert";
    this.values = values;
    return this;
  }

  update(values: any) {
    this.op = "update";
    this.values = values;
    return this;
  }

  upsert(values: any, options?: { onConflict?: string }) {
    this.op = "upsert";
    this.values = values;
    if (options?.onConflict) this.onConflict = options.onConflict;
    return this;
  }

  delete() {
    this.op = "delete";
    return this;
  }

  eq(col: string, val: any) {
    this.filters.push({ type: "eq", col, val });
    return this;
  }

  neq(col: string, val: any) {
    this.filters.push({ type: "neq", col, val });
    return this;
  }

  ilike(col: string, val: any) {
    this.filters.push({ type: "ilike", col, val });
    return this;
  }

  like(col: string, val: any) {
    this.filters.push({ type: "like", col, val });
    return this;
  }

  in(col: string, val: any[]) {
    this.filters.push({ type: "in", col, val });
    return this;
  }

  is(col: string, val: any) {
    this.filters.push({ type: "is", col, val });
    return this;
  }

  gt(col: string, val: any) {
    this.filters.push({ type: "gt", col, val });
    return this;
  }

  gte(col: string, val: any) {
    this.filters.push({ type: "gte", col, val });
    return this;
  }

  lt(col: string, val: any) {
    this.filters.push({ type: "lt", col, val });
    return this;
  }

  lte(col: string, val: any) {
    this.filters.push({ type: "lte", col, val });
    return this;
  }

  not(col: string, op: string, val: any) {
    this.filters.push({ type: "not", col, op, val });
    return this;
  }

  or(expr: string) {
    this.filters.push({ type: "or", val: expr });
    return this;
  }

  order(col: string, opts?: { ascending?: boolean }) {
    this.orderList.push({ col, ascending: opts?.ascending !== false });
    return this;
  }

  limit(n: number) {
    this.limitCount = n;
    return this;
  }

  single() {
    this.singleMode = "single";
    return this;
  }

  maybeSingle() {
    this.singleMode = "maybeSingle";
    return this;
  }

  private exec(): Promise<{ data: any; error: any; count?: number | null }> {
    if (!this.executedPromise) {
      this.executedPromise = callServerDb({
        table: this.table,
        op: this.op,
        columns: this.columns,
        count: this.countMode,
        head: this.headMode,
        filters: this.filters,
        values: this.values,
        onConflict: this.onConflict,
        order: this.orderList,
        limitCount: this.limitCount,
        singleMode: this.singleMode,
        returning: this.returningCols,
      });
    }
    return this.executedPromise;
  }

  then<TResult1 = { data: any; error: any; count?: number | null }, TResult2 = never>(
    onfulfilled?: ((value: { data: any; error: any; count?: number | null }) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: any) => TResult2 | PromiseLike<TResult2>) | null
  ): Promise<TResult1 | TResult2> {
    return this.exec().then(onfulfilled, onrejected);
  }
}

// ── REALTIME WEBSOCKET HUB CLIENT ────────────────────────────────────────────
type BroadcastListener = { event: string; cb: (payload: any) => void };
type PgListener = { table: string | undefined; event: string; cb: (payload: any) => void };

class RealtimeChannelImpl {
  name: string;
  private selfReceive: boolean;
  private broadcastListeners: BroadcastListener[] = [];
  private pgListeners: PgListener[] = [];
  private subscribed = false;

  constructor(name: string, opts?: { config?: { broadcast?: { self?: boolean } } }) {
    this.name = name;
    this.selfReceive = Boolean(opts?.config?.broadcast?.self);
  }

  on(
    type: "broadcast" | "postgres_changes",
    filter: { event?: string; schema?: string; table?: string },
    cb: (payload: any) => void
  ) {
    if (type === "broadcast") {
      this.broadcastListeners.push({ event: filter?.event || "*", cb });
    } else if (type === "postgres_changes") {
      this.pgListeners.push({ table: filter?.table, event: filter?.event || "*", cb });
    }
    return this;
  }

  subscribe(statusCb?: (status: string) => void) {
    this.subscribed = true;
    RealtimeSocketManager.registerChannel(this);
    if (typeof statusCb === "function") {
      setTimeout(() => statusCb("SUBSCRIBED"), 10);
    }
    return this;
  }

  async send(msg: { type: "broadcast"; event: string; payload?: any }) {
    const envelope = {
      kind: "broadcast",
      channel: this.name,
      event: msg.event,
      payload: msg.payload ?? {},
      senderId: RealtimeSocketManager.clientId,
    };

    if (this.selfReceive) {
      this.dispatchBroadcast(msg.event, { event: msg.event, payload: msg.payload ?? {} });
    }

    const bridge = getServerBridge();
    if (bridge?.emitRealtimeEvent) {
      bridge.emitRealtimeEvent(envelope);
      return "ok";
    }

    if (RealtimeSocketManager.sendWs(envelope)) {
      return "ok";
    }

    try {
      await fetch(`${getApiBase()}/api/realtime/broadcast`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(envelope),
      });
    } catch {}
    return "ok";
  }

  dispatchBroadcast(event: string, data: any) {
    if (!this.subscribed) return;
    for (const l of this.broadcastListeners) {
      if (l.event === "*" || l.event === event) {
        try {
          l.cb(data);
        } catch {}
      }
    }
  }

  dispatchPgChange(msg: { table: string; eventType: string; new: any; old: any }) {
    if (!this.subscribed) return;
    for (const l of this.pgListeners) {
      const tableMatch = !l.table || l.table === "*" || l.table === msg.table;
      const eventMatch = !l.event || l.event === "*" || l.event.toUpperCase() === msg.eventType.toUpperCase();
      if (tableMatch && eventMatch) {
        try {
          l.cb({
            eventType: msg.eventType,
            table: msg.table,
            schema: "public",
            new: msg.new,
            old: msg.old,
          });
        } catch {}
      }
    }
  }

  unsubscribe() {
    this.subscribed = false;
    RealtimeSocketManager.unregisterChannel(this);
  }
}

class RealtimeSocketManager {
  static clientId = `crm_${Math.random().toString(36).slice(2, 10)}`;
  private static channels = new Set<RealtimeChannelImpl>();
  private static ws: WebSocket | null = null;
  private static reconnectTimer: any = null;
  private static wsUnsupported = false;
  private static bc: BroadcastChannel | null = null;

  static registerChannel(ch: RealtimeChannelImpl) {
    this.channels.add(ch);
    this.ensureBroadcastChannel();
    this.ensureConnected();
  }

  static unregisterChannel(ch: RealtimeChannelImpl) {
    this.channels.delete(ch);
  }

  private static ensureBroadcastChannel() {
    if (typeof window === "undefined" || this.bc) return;
    try {
      if (typeof BroadcastChannel !== "undefined") {
        this.bc = new BroadcastChannel("teals-neon-realtime");
        this.bc.onmessage = (ev) => {
          this.handleIncomingMessage(ev.data);
        };
      }
    } catch {}
  }

  private static handleIncomingMessage(msg: any) {
    if (!msg) return;
    if (msg.kind === "broadcast") {
      if (msg.senderId === this.clientId) return;
      for (const ch of this.channels) {
        if (
          ch.name === msg.channel ||
          msg.channel?.startsWith("broadcast-send-") ||
          msg.channel?.startsWith("admin-broadcast-") ||
          msg.channel?.startsWith("profile-broadcast-") ||
          msg.event?.startsWith("crm_") ||
          msg.event === "agent_permissions_updated"
        ) {
          ch.dispatchBroadcast(msg.event, { event: msg.event, payload: msg.payload });
        }
      }
    } else if (msg.kind === "postgres_changes") {
      for (const ch of this.channels) {
        ch.dispatchPgChange(msg);
      }
    }
  }

  static ensureConnected() {
    if (typeof window === "undefined" || this.wsUnsupported) return;
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }
    // Skip WS connection attempt on Vercel serverless hosts where /ws is not supported
    if (window.location.hostname.endsWith(".vercel.app")) {
      this.wsUnsupported = true;
      return;
    }

    let opened = false;
    try {
      const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
      const wsUrl = `${proto}//${window.location.host}/ws`;
      const socket = new WebSocket(wsUrl);
      this.ws = socket;

      socket.onopen = () => {
        opened = true;
      };

      socket.onmessage = (ev) => {
        try {
          this.handleIncomingMessage(JSON.parse(ev.data));
        } catch {}
      };

      socket.onclose = () => {
        this.ws = null;
        if (!opened) {
          this.wsUnsupported = true;
          return;
        }
        if (this.channels.size > 0 && !this.reconnectTimer) {
          this.reconnectTimer = setTimeout(() => {
            this.reconnectTimer = null;
            this.ensureConnected();
          }, 2500);
        }
      };

      socket.onerror = () => {
        if (!opened) this.wsUnsupported = true;
        try {
          socket.close();
        } catch {}
      };
    } catch {}
  }

  static sendWs(envelope: any): boolean {
    if (this.bc) {
      try {
        this.bc.postMessage(envelope);
      } catch {}
    }
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      try {
        this.ws.send(JSON.stringify(envelope));
        return true;
      } catch {}
    }
    return false;
  }
}

// ── AUTH CLIENT (NEON SESSIONS + EMAIL + GOOGLE OAUTH) ───────────────────────
type AuthListener = (event: string, session: any) => void;
const authListeners = new Set<AuthListener>();

function getStoredAuthToken(): string | null {
  if (typeof window === "undefined") return null;
  try {
    const params = new URLSearchParams(window.location.search);
    const urlToken = params.get("auth_token");
    if (urlToken) {
      window.localStorage.setItem(AUTH_TOKEN_STORAGE_KEY, urlToken);
      params.delete("auth_token");
      const cleanSearch = params.toString();
      const newUrl = window.location.pathname + (cleanSearch ? `?${cleanSearch}` : "") + window.location.hash;
      window.history.replaceState({}, "", newUrl);
      return urlToken;
    }
    return window.localStorage.getItem(AUTH_TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
}

function setStoredAuthToken(token: string | null) {
  if (typeof window === "undefined") return;
  try {
    if (token) window.localStorage.setItem(AUTH_TOKEN_STORAGE_KEY, token);
    else window.localStorage.removeItem(AUTH_TOKEN_STORAGE_KEY);
  } catch {}
}

function notifyAuthListeners(event: string, session: any) {
  for (const cb of authListeners) {
    try {
      cb(event, session);
    } catch {}
  }
}

const authClient = {
  async getSession() {
    if (typeof window === "undefined") return { data: { session: null }, error: null };
    const token = getStoredAuthToken();
    if (!token) return { data: { session: null }, error: null };
    try {
      const res = await fetch(`/api/auth/session?token=${encodeURIComponent(token)}`, { cache: "no-store" });
      if (!res.ok) return { data: { session: null }, error: null };
      const json = await res.json();
      return { data: { session: json?.session || null }, error: null };
    } catch {
      return { data: { session: null }, error: null };
    }
  },

  async getUser() {
    const { data } = await this.getSession();
    return { data: { user: data?.session?.user || null }, error: null };
  },

  onAuthStateChange(cb: AuthListener) {
    authListeners.add(cb);
    this.getSession().then(({ data }) => {
      try {
        cb(data.session ? "INITIAL_SESSION" : "SIGNED_OUT", data.session);
      } catch {}
    });
    return {
      data: {
        subscription: {
          unsubscribe: () => {
            authListeners.delete(cb);
          },
        },
      },
    };
  },

  async signInWithOAuth({ provider, options }: { provider: string; options?: { redirectTo?: string } }) {
    if (provider !== "google") {
      return { data: null, error: new Error(`Unsupported OAuth provider: ${provider}`) };
    }
    const redirectTo = options?.redirectTo || `${window.location.origin}/dashboard`;
    try {
      const statusRes = await fetch("/api/auth/google-status", { cache: "no-store" });
      const status = await statusRes.json();
      if (!status?.configured) {
        return {
          data: null,
          error: new Error(
            "Google OAuth credentials are not configured yet. Please sign in below using your Work/Company Email & Password (@Teals@123@)."
          ),
        };
      }
      const url = `/api/auth/google?redirectTo=${encodeURIComponent(redirectTo)}`;
      return { data: { url }, error: null };
    } catch (err: any) {
      return { data: null, error: err };
    }
  },

  async signInWithEmailSession(email: string, fullName?: string) {
    if (typeof window === "undefined") return { data: null, error: null };
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, fullName }),
      });
      const json = await res.json();
      if (json?.session?.access_token) {
        setStoredAuthToken(json.session.access_token);
        notifyAuthListeners("SIGNED_IN", json.session);
        return { data: json, error: null };
      }
      return { data: null, error: new Error(json?.error || "Login failed") };
    } catch (err: any) {
      return { data: null, error: err };
    }
  },

  async signOut() {
    const token = getStoredAuthToken();
    setStoredAuthToken(null);
    if (typeof window !== "undefined" && token) {
      fetch("/api/auth/logout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token }),
      }).catch(() => {});
    }
    notifyAuthListeners("SIGNED_OUT", null);
    return { error: null };
  },

  admin: {
    async listUsers() {
      const bridge = getServerBridge();
      if (bridge?.listAuthUsers) return { data: await bridge.listAuthUsers(), error: null };
      const res = await fetch(`${getApiBase()}/api/auth/admin`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "listUsers" }),
      });
      const json = await res.json();
      return { data: json.data || { users: [] }, error: json.error || null };
    },
    async createUser(payload: {
      email: string;
      email_confirm?: boolean;
      user_metadata?: Record<string, any>;
      app_metadata?: Record<string, any>;
    }) {
      const bridge = getServerBridge();
      if (bridge?.createOrUpdateAuthUser) {
        const r = await bridge.createOrUpdateAuthUser({
          email: payload.email,
          full_name: payload.user_metadata?.["full_name"],
          user_metadata: payload.user_metadata,
        });
        return { data: { user: r.user }, error: r.error };
      }
      const res = await fetch(`${getApiBase()}/api/auth/admin`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "createUser", payload }),
      });
      const json = await res.json();
      return { data: json.data, error: json.error || null };
    },
    async updateUserById(
      id: string,
      payload: {
        user_metadata?: Record<string, any>;
        app_metadata?: Record<string, any>;
        email_confirm?: boolean;
      }
    ) {
      const bridge = getServerBridge();
      if (bridge?.updateAuthUserById) {
        const r = await bridge.updateAuthUserById(id, payload);
        return { data: { user: r.user }, error: r.error };
      }
      const res = await fetch(`${getApiBase()}/api/auth/admin`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "updateUserById", id, payload }),
      });
      const json = await res.json();
      return { data: json.data, error: json.error || null };
    },
    async deleteUser(id: string) {
      const bridge = getServerBridge();
      if (bridge?.deleteAuthUserById) {
        return await bridge.deleteAuthUserById(id);
      }
      const res = await fetch(`${getApiBase()}/api/auth/admin`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "deleteUser", id }),
      });
      return await res.json();
    },
  },
};

// ── STORAGE CLIENT ───────────────────────────────────────────────────────────
const storageClient = {
  async createBucket(_name: string, _opts?: any) {
    return { data: { name: _name }, error: null };
  },
  from(bucket: string) {
    return {
      async download(filePath: string) {
        const bridge = getServerBridge();
        if (bridge?.storageDownload) {
          const r = await bridge.storageDownload(bucket, filePath);
          if (r.error || !r.data) return { data: null, error: r.error || { message: "Not found" } };
          const buf = r.data.buffer;
          return {
            data: {
              text: async () => buf.toString("utf8"),
              arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
            },
            error: null,
          };
        }
        try {
          const clean = filePath.replace(/^\/+/, "");
          const res = await fetch(`${getApiBase()}/api/storage/public/${bucket}/${clean}?t=${Date.now()}`, {
            cache: "no-store",
          });
          if (!res.ok) return { data: null, error: { message: "Not found", status: res.status } };
          const ab = await res.arrayBuffer();
          return {
            data: {
              text: async () => new TextDecoder().decode(ab),
              arrayBuffer: async () => ab,
            },
            error: null,
          };
        } catch (err: any) {
          return { data: null, error: { message: err?.message || "Download error" } };
        }
      },
      async upload(filePath: string, body: any, opts?: { contentType?: string; upsert?: boolean; cacheControl?: string }) {
        let base64 = "";
        let contentType = opts?.contentType || "application/octet-stream";

        const uint8ToBase64 = (bytes: Uint8Array) => {
          let bin = "";
          const chunkSize = 0x8000;
          for (let i = 0; i < bytes.length; i += chunkSize) {
            bin += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
          }
          return btoa(bin);
        };

        if (typeof Buffer !== "undefined" && Buffer.isBuffer(body)) {
          base64 = body.toString("base64");
        } else if (body instanceof Uint8Array) {
          base64 = typeof Buffer !== "undefined" ? Buffer.from(body).toString("base64") : uint8ToBase64(body);
        } else if (typeof ArrayBuffer !== "undefined" && body instanceof ArrayBuffer) {
          const u8 = new Uint8Array(body);
          base64 = typeof Buffer !== "undefined" ? Buffer.from(u8).toString("base64") : uint8ToBase64(u8);
        } else if (typeof Blob !== "undefined" && body instanceof Blob) {
          contentType = opts?.contentType || body.type || contentType;
          const u8 = new Uint8Array(await body.arrayBuffer());
          base64 = typeof Buffer !== "undefined" ? Buffer.from(u8).toString("base64") : uint8ToBase64(u8);
        } else if (typeof body === "string") {
          base64 =
            typeof Buffer !== "undefined"
              ? Buffer.from(body, "utf8").toString("base64")
              : btoa(unescape(encodeURIComponent(body)));
        }

        const bridge = getServerBridge();
        if (bridge?.storageUpload && typeof Buffer !== "undefined") {
          const buf = Buffer.isBuffer(body) ? body : Buffer.from(base64, "base64");
          return await bridge.storageUpload(bucket, filePath, buf, contentType);
        }

        const res = await fetch(`${getApiBase()}/api/storage/upload`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            bucket,
            path: filePath,
            base64,
            contentType,
          }),
        });
        return await res.json();
      },
      getPublicUrl(filePath: string) {
        const clean = filePath.replace(/^\/+/, "");
        return {
          data: {
            publicUrl: `/api/storage/public/${bucket}/${clean}`,
          },
        };
      },
    };
  },
};

export const supabase = {
  from(table: string) {
    return new NeonQueryBuilder(table);
  },
  channel(name: string, opts?: { config?: { broadcast?: { self?: boolean } } }) {
    return new RealtimeChannelImpl(name, opts);
  },
  removeChannel(ch: any) {
    if (ch && typeof ch.unsubscribe === "function") {
      ch.unsubscribe();
    }
  },
  auth: authClient,
  storage: storageClient,
};

export async function signInWithGoogle() {
  if (typeof window === "undefined") return { data: null, error: new Error("Not in browser") };
  const origin = window.location.origin;
  return await supabase.auth.signInWithOAuth({
    provider: "google",
    options: { redirectTo: `${origin}/dashboard` },
  });
}

export async function signOutSupabase() {
  return await supabase.auth.signOut();
}

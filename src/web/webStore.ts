import { deleteQueries, undoQueryDeletion } from "../main/store/queryDeletion";
import { writeJson } from "../main/store/writeJson";
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
} from "node:fs";
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  randomUUID,
} from "node:crypto";
import { dirname, join } from "node:path";
import { webConnectionUri, webSavedQuery } from "../shared/webStorage";
import { mergeWebSettings } from "../shared/webSettings";
import {
  DEFAULT_SETTINGS,
  type AppSettings,
  type SchemaModel,
  type SchemaTarget,
  type SchemaAnalysis,
  type MongoJsonSchema,
  type ConnectionConfig,
  type ConnectionInput,
  type HistoryEntry,
  type QueryDeletion,
  type QuerySource,
  type SavedQuery,
  type SavedQueryInput,
} from "../shared/types";
import type { DecryptedConnection } from "../main/mongo/uri";
import {
  modelWithAnalysis,
  modelWithDraft,
  schemaTargetKey,
} from "../shared/schemaStoreCore";
import type { ConnectionSource } from "../main/mongo/sessionManager";

interface StoredConnection extends Omit<ConnectionConfig, "hasPassword"> {
  encPassword?: string;
}

interface UserState {
  version: 1;
  user: string;
  connections: StoredConnection[];
  queries: SavedQuery[];
  history: HistoryEntry[];
  settings: AppSettings;
  schemas: Record<string, SchemaModel>;
}

export interface AuditEntry {
  user: string;
  action:
    "shell" | "doc:update" | "doc:setField" | "doc:delete" | "collection:drop";
  connectionId: string;
  database: string;
  collection?: string;
  documentId?: unknown;
  ok: boolean;
}

function userKey(user: string): string {
  return createHash("sha256").update(user).digest("hex");
}

function emptyState(user: string): UserState {
  return {
    version: 1,
    user,
    connections: [],
    queries: [],
    history: [],
    schemas: {},
    settings: { ...DEFAULT_SETTINGS },
  };
}

/** Single-instance, JSON-backed Web state. Move to shared storage only when HA is required. */
export class WebStore implements ConnectionSource {
  private readonly users = new Map<string, UserState>();

  constructor(
    private readonly root: string,
    private readonly key: Buffer,
  ) {
    if (key.length !== 32)
      throw new Error("AMDM_WEB_MASTER_KEY must decode to exactly 32 bytes.");
    mkdirSync(root, { recursive: true, mode: 0o700 });
  }

  private statePath(key: string): string {
    return join(this.root, "users", key, "state.json");
  }

  private load(user: string): UserState {
    const key = userKey(user);
    const cached = this.users.get(key);
    if (cached) {
      if (cached.user !== user) throw new Error("User identity collision.");
      return cached;
    }

    const path = this.statePath(key);
    let state = emptyState(user);
    if (existsSync(path)) {
      const parsed = JSON.parse(
        readFileSync(path, "utf8"),
      ) as Partial<UserState>;
      if (parsed.user !== user)
        throw new Error("Stored user identity does not match.");
      state = {
        version: 1,
        user,
        connections: parsed.connections ?? [],
        queries: parsed.queries ?? [],
        history: parsed.history ?? [],
        schemas: parsed.schemas ?? {},
        settings: { ...DEFAULT_SETTINGS, ...(parsed.settings ?? {}) },
      };
    }
    if (this.users.size >= 100)
      this.users.delete(this.users.keys().next().value!);
    this.users.set(key, state);
    return state;
  }

  private loadByKey(key: string): UserState | null {
    const cached = this.users.get(key);
    if (cached) return cached;
    const path = this.statePath(key);
    if (!existsSync(path)) return null;
    const parsed = JSON.parse(readFileSync(path, "utf8")) as Partial<UserState>;
    if (!parsed.user) return null;
    return this.load(parsed.user);
  }

  private persist(state: UserState): void {
    const path = this.statePath(userKey(state.user));
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    writeJson(path, state);
  }

  private encrypt(value: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.key, iv);
    const encrypted = Buffer.concat([
      cipher.update(value, "utf8"),
      cipher.final(),
    ]);
    return [
      "v1",
      iv.toString("base64"),
      cipher.getAuthTag().toString("base64"),
      encrypted.toString("base64"),
    ].join(":");
  }

  private decrypt(value: string): string {
    const [version, iv, tag, encrypted] = value.split(":");
    if (version !== "v1" || !iv || !tag || encrypted === undefined) {
      throw new Error("Stored credential is invalid.");
    }
    const decipher = createDecipheriv(
      "aes-256-gcm",
      this.key,
      Buffer.from(iv, "base64"),
    );
    decipher.setAuthTag(Buffer.from(tag, "base64"));
    return Buffer.concat([
      decipher.update(Buffer.from(encrypted, "base64")),
      decipher.final(),
    ]).toString("utf8");
  }

  private sanitize(connection: StoredConnection): ConnectionConfig {
    const { encPassword, ...config } = connection;
    return { ...config, hasPassword: !!encPassword };
  }

  private connection(user: string, id: string): StoredConnection {
    const connection = this.load(user).connections.find(
      (item) => item.id === id,
    );
    if (!connection) throw new Error("Connection not found.");
    return connection;
  }

  listConnections(user: string): ConnectionConfig[] {
    return this.load(user).connections.map((item) => this.sanitize(item));
  }

  saveConnection(user: string, input: ConnectionInput): ConnectionConfig {
    if (input.ssh.enabled)
      throw new Error("SSH connections are not supported on the Web build.");
    const state = this.load(user);
    const existing = input.id
      ? state.connections.find((item) => item.id === input.id)
      : undefined;

    const source = input.copyFromId
      ? this.connection(user, input.copyFromId)
      : existing;
    const now = Date.now();
    const stored: StoredConnection = {
      id: input.copyFromId ? randomUUID() : input.id || randomUUID(),
      name: input.name,
      color: input.color,
      useSrv: input.useSrv,
      host: input.host,
      port: input.port,
      replicaSet: input.replicaSet,
      defaultDatabase: input.defaultDatabase,
      options: input.options,
      previewResources: input.previewResources,
      cdnPrefix: input.cdnPrefix,
      auth: input.auth,
      ssh: { enabled: false },
      tls: input.tls,
      encPassword:
        input.password === undefined
          ? source?.encPassword
          : input.password === ""
            ? undefined
            : this.encrypt(input.password),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    if (existing && !input.copyFromId)
      state.connections[state.connections.indexOf(existing)] = stored;
    else state.connections.push(stored);
    this.persist(state);
    return this.sanitize(stored);
  }

  deleteConnection(user: string, id: string): void {
    const state = this.load(user);
    if (!state.connections.some((item) => item.id === id))
      throw new Error("Connection not found.");
    state.connections = state.connections.filter((item) => item.id !== id);
    state.schemas = Object.fromEntries(
      Object.entries(state.schemas).filter(
        ([, model]) => model.target.connectionId !== id,
      ),
    );
    state.settings.connectionOrder = state.settings.connectionOrder.filter(
      (item) => item !== id,
    );
    this.persist(state);
  }

  decryptedInput(user: string, input: ConnectionInput): DecryptedConnection {
    const existing = input.copyFromId
      ? this.connection(user, input.copyFromId)
      : input.id
        ? this.load(user).connections.find((item) => item.id === input.id)
        : undefined;
    const savedPassword = existing?.encPassword
      ? this.decrypt(existing.encPassword)
      : undefined;
    const {
      password,
      copyFromId: _copyFromId,
      sshPassword: _sshPassword,
      sshPassphrase: _sshPassphrase,
      jumpSshPassphrase: _jump,
      ...rest
    } = input;
    return {
      config: {
        ...rest,
        id: input.id ?? "",
        ssh: { enabled: false },
        hasPassword: !!(password || savedPassword),
        createdAt: existing?.createdAt ?? 0,
        updatedAt: existing?.updatedAt ?? 0,
      },
      password: password || savedPassword,
    };
  }

  buildConnectionUri(
    user: string,
    input: ConnectionInput,
    includePassword: boolean,
  ): string {
    const existing = input.copyFromId
      ? this.connection(user, input.copyFromId)
      : input.id
        ? this.load(user).connections.find((item) => item.id === input.id)
        : undefined;
    const password =
      includePassword && input.auth.type === "scram"
        ? input.password ||
          (existing?.encPassword
            ? this.decrypt(existing.encPassword)
            : undefined)
        : undefined;
    return webConnectionUri(input, password, includePassword);
  }

  sessionId(user: string, connectionId: string): string {
    this.connection(user, connectionId);
    return `${userKey(user)}:${connectionId}`;
  }

  getDecrypted(sessionId: string): DecryptedConnection | null {
    const separator = sessionId.indexOf(":");
    if (separator !== 64) return null;
    const state = this.loadByKey(sessionId.slice(0, separator));
    const stored = state?.connections.find(
      (item) => item.id === sessionId.slice(separator + 1),
    );
    if (!stored) return null;
    return {
      config: { ...this.sanitize(stored), id: sessionId },
      password: stored.encPassword
        ? this.decrypt(stored.encPassword)
        : undefined,
    };
  }

  listQueries(user: string): SavedQuery[] {
    return this.load(user).queries;
  }

  saveQuery(user: string, input: SavedQueryInput): SavedQuery {
    const state = this.load(user);
    const now = Date.now();
    const existing = input.id
      ? state.queries.find((item) => item.id === input.id)
      : undefined;
    const query = webSavedQuery(input, randomUUID(), now, existing);
    if (existing) state.queries[state.queries.indexOf(existing)] = query;
    else state.queries.push(query);
    this.persist(state);
    return query;
  }

  deleteQueries(user: string, source: QuerySource, ids: string[]): QueryDeletion {
    return deleteQueries(this.load(user), source, ids, (next) => this.persist(next));
  }

  undoDelete(user: string, token: string): void {
    const state = this.load(user);
    undoQueryDeletion(state, token, state.settings.historyLimit, (next) => this.persist(next));
  }

  listHistory(user: string): HistoryEntry[] {
    const state = this.load(user);
    const limit = Math.max(1, Math.floor(state.settings.historyLimit) || 1);
    if (state.history.length > limit) {
      state.history.length = limit;
      this.persist(state);
    }
    return state.history;
  }

  addHistory(user: string, entry: Omit<HistoryEntry, "id" | "ranAt">): void {
    const state = this.load(user);
    const history = [
      { id: randomUUID(), ranAt: Date.now(), ...entry },
      ...state.history.slice(0, Math.max(1, state.settings.historyLimit) - 1),
    ];
    this.persist({ ...state, history });
    state.history = history;
  }

  getSettings(user: string): AppSettings {
    return this.load(user).settings;
  }

  updateSettings(user: string, patch: Partial<AppSettings>): AppSettings {
    const state = this.load(user);
    const next = mergeWebSettings(state.settings, patch);
    state.settings = next;
    this.persist(state);
    return state.settings;
  }

  getSchema(user: string, target: SchemaTarget): SchemaModel | null {
    this.sessionId(user, target.connectionId);
    return this.load(user).schemas[schemaTargetKey(target)] ?? null;
  }

  saveSchemaAnalysis(
    user: string,
    target: SchemaTarget,
    analysis: SchemaAnalysis,
    sampleSize?: number,
  ): SchemaModel {
    const previous = this.getSchema(user, target);
    const state = this.load(user);
    const model = modelWithAnalysis(target, analysis, previous ?? undefined, sampleSize);
    if (model === previous) return model;
    state.schemas[schemaTargetKey(target)] = model;
    this.persist(state);
    return model;
  }

  saveSchemaDraft(
    user: string,
    target: SchemaTarget,
    draft?: MongoJsonSchema,
  ): SchemaModel {
    const model = modelWithDraft(
      this.getSchema(user, target) ?? undefined,
      draft,
    );
    const state = this.load(user);
    state.schemas[schemaTargetKey(target)] = model;
    this.persist(state);
    return model;
  }

  audit(entry: AuditEntry): void {
    const path = join(this.root, "audit.ndjson");
    appendFileSync(path, `${JSON.stringify({ at: Date.now(), ...entry })}\n`, {
      encoding: "utf8",
      mode: 0o600,
    });
    chmodSync(path, 0o600);
  }
}

export function decodeMasterKey(value: string | undefined): Buffer {
  if (!value)
    throw new Error(
      "AMDM_WEB_MASTER_KEY is required (32 random bytes, base64-encoded).",
    );
  const key = Buffer.from(value, "base64");
  if (key.length !== 32)
    throw new Error("AMDM_WEB_MASTER_KEY must decode to exactly 32 bytes.");
  return key;
}

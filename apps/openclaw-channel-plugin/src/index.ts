type OpenClawPluginApi = Record<string, any>;
type ChannelPlugin<ResolvedAccount = any> = Record<string, any> & { id: string };
type OpenClawConfig = Record<string, any>;

const OPTIONAL = Symbol("optional");

type JsonSchema = Record<string, unknown> & { [OPTIONAL]?: boolean };

const Type = {
  String(options: Record<string, unknown> = {}): JsonSchema {
    return { type: "string", ...options };
  },
  Number(options: Record<string, unknown> = {}): JsonSchema {
    return { type: "number", ...options };
  },
  Optional(schema: JsonSchema): JsonSchema {
    return { ...schema, [OPTIONAL]: true };
  },
  Object(properties: Record<string, JsonSchema>): JsonSchema {
    const required = Object.entries(properties)
      .filter(([, schema]) => !schema[OPTIONAL])
      .map(([key]) => key);
    const cleanProperties = Object.fromEntries(
      Object.entries(properties).map(([key, schema]) => {
        const { [OPTIONAL]: _optional, ...cleanSchema } = schema;
        return [key, cleanSchema];
      }),
    );
    return {
      type: "object",
      additionalProperties: false,
      properties: cleanProperties,
      ...(required.length ? { required } : {}),
    };
  },
};

function jsonResult(payload: unknown) {
  return {
    content: [
      {
        type: "text",
        text: JSON.stringify(payload, null, 2),
      },
    ],
    details: payload,
  };
}

type BridgeClientType = "logseq-app" | "openclaw" | "gateway";
type BridgeMessageType = "message" | "command" | "response" | "event" | "error";
type LogseqAction = "search" | "read" | "write" | "append" | "list_recent";

type BridgeEnvelope<TPayload = unknown> = {
  type: BridgeMessageType;
  id: string;
  timestamp: number;
  source: BridgeClientType;
  target?: BridgeClientType;
  clientId?: string;
  targetClientId?: string;
  payload: TPayload;
};

type PluginConfig = {
  enabled?: boolean;
  name?: string;
  gatewayUrl?: string;
  token?: string;
  clientId?: string;
  agentId?: string;
  openClawBaseUrl?: string;
  thinking?: "low" | "medium" | "high" | "xhigh";
  requestTimeoutMs?: number;
};

type PendingRequest = {
  resolve: (payload: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

type ResolvedLogseqAccount = Required<Pick<PluginConfig, "gatewayUrl" | "clientId">> &
  Omit<PluginConfig, "gatewayUrl" | "clientId"> & {
    accountId: string;
    enabled: boolean;
    configured: boolean;
  };

const CHANNEL_ID = "logseq";
const DEFAULT_ACCOUNT_ID = "default";

function makeId(prefix = "req"): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function getWebSocketCtor(): typeof WebSocket {
  if (typeof globalThis.WebSocket !== "function") {
    throw new Error("Logseq channel requires Node.js 22+ with global WebSocket support.");
  }
  return globalThis.WebSocket;
}

function messageDataToString(data: unknown): string {
  if (typeof data === "string") return data;
  if (data instanceof ArrayBuffer) return new TextDecoder().decode(data);
  if (ArrayBuffer.isView(data)) return new TextDecoder().decode(data);
  return String(data);
}

function trimSlash(url: string): string {
  return url.replace(/\/+$/, "");
}

function parseJsonOrText(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function extractText(value: unknown): string {
  if (typeof value === "string") return value;
  if (!value || typeof value !== "object") return "";
  const record = value as Record<string, unknown>;
  return (
    extractText(record.reply) ||
    extractText(record.message) ||
    extractText(record.content) ||
    extractText(record.text) ||
    extractText(record.result)
  );
}

function inferAssetType(url: string): "image" | "audio" | "video" | "file" {
  const normalized = url.split("?")[0]?.toLowerCase() || "";
  if (/\.(png|jpe?g|webp|gif|bmp|svg)$/.test(normalized)) return "image";
  if (/\.(mp4|mov|webm|m4v)$/.test(normalized)) return "video";
  if (/\.(mp3|wav|m4a|aac|flac|ogg)$/.test(normalized)) return "audio";
  return "image";
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function jsonForPrompt(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function formatAssetsForPrompt(assets: unknown): string {
  if (!Array.isArray(assets) || assets.length === 0) return "";
  return assets
    .map((asset, index) => {
      const record = asRecord(asset);
      const target = record.url || record.path || "";
      const type = record.type || "file";
      const name = record.name || record.title || `asset-${index + 1}`;
      return `${index + 1}. [${String(type)}] ${String(name)} - ${String(target)}`;
    })
    .join("\n");
}

function buildLogseqAgentBody(payload: Record<string, unknown>): string {
  const context = asRecord(payload.context);
  const metadata = asRecord(payload.metadata);
  const outputContract = asRecord(metadata.outputContract);
  const message = String(payload.message || "");
  const intent = String(payload.intent || "chat");
  const mode = String(payload.mode || "agent");
  const pageName = typeof context.pageName === "string" ? context.pageName : "";
  const blockUuid = typeof context.blockUuid === "string" ? context.blockUuid : "";
  const pageContent = typeof context.pageContent === "string" ? context.pageContent : "";
  const blockContent = typeof context.blockContent === "string" ? context.blockContent : "";
  const selectedText = typeof context.selectedText === "string" ? context.selectedText : "";
  const assetText = formatAssetsForPrompt(context.assets);

  return [
    `[Logseq Channel Request]
You are serving Logseq as an OpenClaw channel. Complete the requested task and return content that Logseq can write back cleanly.
Use available logseq_* tools when you need to search, read, append, or write notes.
For normal chat, Markdown is fine. For media, diagrams, nested blocks, or note writes, follow the response contract exactly.`,
    `[Command]
command: ${String(metadata.command || "unknown")}
title: ${String(metadata.title || "")}
task: ${String(metadata.task || "agent.chat")}
category: ${String(metadata.category || "chat")}
intent: ${intent}
mode: ${mode}
providerHint: ${String(metadata.providerHint || "")}`,
    Array.isArray(metadata.instructions) && metadata.instructions.length
      ? `[Command Instructions]\n${(metadata.instructions as unknown[]).map((item) => `- ${String(item)}`).join("\n")}`
      : "",
    Object.keys(outputContract).length
      ? `[Response Contract]
${jsonForPrompt(outputContract)}`
      : "",
    `[User Message]\n${message || "(empty)"}`,
    selectedText ? `[Selected Text]\n${selectedText}` : "",
    blockContent ? `[Current Logseq Block Tree]\n${blockContent}` : "",
    pageContent ? `[Current Logseq Page Context]\n${pageContent}` : "",
    assetText
      ? `[Logseq Assets]
${assetText}
Some paths may be local to the Logseq client. If you cannot fetch them directly, say so and ask for an accessible URL or use another OpenClaw channel upload.`
      : "",
    pageName || blockUuid
      ? `[Logseq Target]
page: ${pageName || "(unknown)"}
blockUuid: ${blockUuid || "(unknown)"}`
      : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

async function postJson(url: string, body: unknown): Promise<unknown> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  const payload = text ? parseJsonOrText(text) : {};
  if (!response.ok) {
    throw new Error(`Local OpenClaw request failed ${response.status}: ${text}`);
  }
  return payload;
}

class LogseqBridge {
  private ws: WebSocket | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly pending = new Map<string, PendingRequest>();

  constructor(
    private readonly api: OpenClawPluginApi,
    private readonly config: Required<Pick<PluginConfig, "gatewayUrl" | "clientId">> &
      Omit<PluginConfig, "gatewayUrl" | "clientId">,
  ) {}

  start() {
    this.connect();
  }

  stop() {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.ws?.close();
    this.ws = null;
  }

  async requestLogseq(action: LogseqAction, payload: Record<string, unknown>) {
    if (this.ws?.readyState !== WebSocket.OPEN) {
      throw new Error("Logseq bridge is not connected");
    }

    const id = makeId(`logseq-${action}`);
    const envelope: BridgeEnvelope = {
      type: "command",
      id,
      timestamp: Date.now(),
      source: "openclaw",
      target: "logseq-app",
      clientId: this.config.clientId,
      payload: { action, ...payload },
    };

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Logseq request timed out after ${this.timeoutMs()}ms`));
      }, this.timeoutMs());
      this.pending.set(id, { resolve, reject, timer });
      this.send(envelope);
    });
  }

  private timeoutMs(): number {
    return typeof this.config.requestTimeoutMs === "number" && this.config.requestTimeoutMs > 0
      ? this.config.requestTimeoutMs
      : 30000;
  }

  private bridgeUrl(): string {
    const url = new URL(this.config.gatewayUrl);
    url.searchParams.set("client_type", "openclaw");
    url.searchParams.set("client_id", this.config.clientId);
    if (this.config.token) {
      url.searchParams.set("token", this.config.token);
    }
    return url.toString();
  }

  private connect() {
    if (this.ws?.readyState === WebSocket.OPEN || this.ws?.readyState === WebSocket.CONNECTING) {
      return;
    }
    const WebSocketCtor = getWebSocketCtor();
    this.ws = new WebSocketCtor(this.bridgeUrl());

    this.ws.addEventListener("open", () => {
      this.api.logger.info(`logseq bridge connected as ${this.config.clientId}`);
      this.send({
        type: "event",
        id: makeId("event"),
        timestamp: Date.now(),
        source: "openclaw",
        clientId: this.config.clientId,
        payload: {
          event: "connected",
          data: {
            plugin: "logseq",
            tools: ["logseq_search", "logseq_read", "logseq_write", "logseq_append", "logseq_list_recent"],
          },
        },
      });
    });

    this.ws.addEventListener("message", (event) => {
      try {
        const envelope = JSON.parse(messageDataToString(event.data)) as BridgeEnvelope;
        this.handleEnvelope(envelope).catch((error) => {
          this.api.logger.error(`logseq bridge message failed: ${String(error)}`);
        });
      } catch (error) {
        this.api.logger.warn(`logseq bridge ignored invalid message: ${String(error)}`);
      }
    });

    this.ws.addEventListener("close", () => {
      this.ws = null;
      this.scheduleReconnect();
    });

    this.ws.addEventListener("error", (error) => {
      const message = error instanceof ErrorEvent ? error.message : String(error);
      this.api.logger.warn(`logseq bridge websocket error: ${message}`);
    });
  }

  private scheduleReconnect() {
    if (this.reconnectTimer) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, 3000);
  }

  private send(envelope: BridgeEnvelope) {
    if (this.ws?.readyState !== WebSocket.OPEN) {
      throw new Error("Logseq bridge is not connected");
    }
    this.ws.send(JSON.stringify(envelope));
  }

  private async handleEnvelope(envelope: BridgeEnvelope) {
    if (envelope.type === "response" || envelope.type === "error") {
      const pending = this.pending.get(envelope.id);
      if (!pending) return;
      clearTimeout(pending.timer);
      this.pending.delete(envelope.id);
      if (envelope.type === "error") {
        const payload = envelope.payload as Record<string, unknown>;
        pending.reject(new Error(String(payload.message || payload.code || "Bridge error")));
      } else {
        pending.resolve(envelope.payload);
      }
      return;
    }

    if (envelope.type === "message") {
      await this.handleLogseqMessage(envelope);
    }
  }

  private async handleLogseqMessage(envelope: BridgeEnvelope) {
    if (this.api.runtime?.channel?.reply?.dispatchReplyWithBufferedBlockDispatcher) {
      await this.handleLogseqMessageWithOpenClawCore(envelope);
      return;
    }

    const baseUrl = this.config.openClawBaseUrl?.trim();
    if (!baseUrl) {
      this.sendResponse(envelope, {
        success: false,
        error: "plugins.entries.logseq.config.openClawBaseUrl is not configured",
      });
      return;
    }

    const payload = envelope.payload as Record<string, unknown>;
    const message = String(payload.message || "");
    const body = buildLogseqAgentBody(payload);
    const agentId = String(payload.agentId || this.config.agentId || "1");
    const thinking = String(payload.thinking || this.config.thinking || "medium");

    try {
      const raw = await postJson(`${trimSlash(baseUrl)}/api/agent`, {
        agentId,
        thinking,
        message: body || message,
      });
      this.sendResponse(envelope, {
        success: true,
        reply: extractText(raw) || JSON.stringify(raw, null, 2),
        raw,
      });
    } catch (error) {
      this.sendResponse(envelope, {
        success: false,
        error: error instanceof Error ? error.message : "Local OpenClaw request failed",
      });
    }
  }

  private async handleLogseqMessageWithOpenClawCore(envelope: BridgeEnvelope) {
    const payload = envelope.payload as Record<string, unknown>;
    const context = (payload.context && typeof payload.context === "object"
      ? payload.context
      : {}) as Record<string, unknown>;
    const message = String(payload.message || "");
    const userId = String(payload.userId || "logseq-user");
    const workspaceId = String(payload.workspaceId || "logseq");
    const conversationId = String(payload.conversationId || `${workspaceId}/${userId}`);
    const pageName = typeof context.pageName === "string" ? context.pageName : "";
    const body = buildLogseqAgentBody(payload) || message;

    const ctxPayload = this.api.runtime.channel.reply.finalizeInboundContext({
      Body: body,
      RawBody: message,
      CommandBody: message,
      From: `logseq:${userId}`,
      To: `logseq:${pageName || workspaceId}`,
      SessionKey: `logseq:${conversationId}`,
      AccountId: DEFAULT_ACCOUNT_ID,
      ChatType: "direct",
      ConversationLabel: pageName || workspaceId,
      SenderName: userId,
      SenderId: userId,
      Provider: CHANNEL_ID,
      Surface: CHANNEL_ID,
      MessageSid: envelope.id,
      Timestamp: typeof envelope.timestamp === "number" ? envelope.timestamp : Date.now(),
      OriginatingChannel: CHANNEL_ID,
      OriginatingTo: `logseq:${pageName || workspaceId}`,
    });

    const replies: string[] = [];
    const mediaUrls: string[] = [];
    let dispatchError: unknown = null;

    await this.api.runtime.channel.reply.dispatchReplyWithBufferedBlockDispatcher({
      ctx: ctxPayload,
      cfg: this.api.config as OpenClawConfig,
      dispatcherOptions: {
        deliver: async (replyPayload) => {
          if (replyPayload.text?.trim()) replies.push(replyPayload.text.trim());
          if (replyPayload.mediaUrl) mediaUrls.push(replyPayload.mediaUrl);
          if (replyPayload.mediaUrls?.length) mediaUrls.push(...replyPayload.mediaUrls);
        },
        onError: (error) => {
          dispatchError = error;
          this.api.logger.error(`logseq reply dispatch failed: ${String(error)}`);
        },
      },
      replyOptions: {
        disableBlockStreaming: true,
      },
    });

    if (dispatchError) {
      this.sendResponse(envelope, {
        success: false,
        error: dispatchError instanceof Error ? dispatchError.message : String(dispatchError),
      });
      return;
    }

    this.sendResponse(envelope, {
      success: true,
      reply: replies.join("\n\n") || "",
      assets: mediaUrls.map((url) => ({ type: inferAssetType(url), url })),
    });
  }

  private sendResponse(request: BridgeEnvelope, payload: unknown) {
    this.send({
      type: "response",
      id: request.id,
      timestamp: Date.now(),
      source: "openclaw",
      target: "logseq-app",
      clientId: this.config.clientId,
      targetClientId: request.clientId,
      payload,
    });
  }
}

function readLogseqChannelSection(cfg: OpenClawConfig): PluginConfig {
  const channels = (cfg as Record<string, unknown>).channels as Record<string, unknown> | undefined;
  const section = channels?.[CHANNEL_ID];
  return section && typeof section === "object" ? (section as PluginConfig) : {};
}

function resolveLogseqAccount(cfg: OpenClawConfig, accountId = DEFAULT_ACCOUNT_ID): ResolvedLogseqAccount {
  const section = readLogseqChannelSection(cfg);
  const accounts = (section as Record<string, unknown>).accounts as Record<string, unknown> | undefined;
  const account =
    accountId !== DEFAULT_ACCOUNT_ID && accounts?.[accountId] && typeof accounts[accountId] === "object"
      ? (accounts[accountId] as PluginConfig)
      : {};
  const merged = { ...section, ...account };
  return {
    accountId,
    enabled: merged.enabled !== false,
    configured: Boolean(merged.gatewayUrl || process.env.LOGSEQ_BRIDGE_URL),
    name: merged.name,
    gatewayUrl: merged.gatewayUrl || process.env.LOGSEQ_BRIDGE_URL || "ws://127.0.0.1:8791/logseq-bridge",
    token: merged.token || process.env.LOGSEQ_BRIDGE_TOKEN || "",
    clientId: merged.clientId || process.env.OPENCLAW_CLIENT_ID || "openclaw-main",
    agentId: merged.agentId || process.env.OPENCLAW_AGENT_ID || "1",
    openClawBaseUrl: merged.openClawBaseUrl || process.env.OPENCLAW_BASE_URL || "",
    thinking: merged.thinking || "medium",
    requestTimeoutMs: merged.requestTimeoutMs || 180000,
  };
}

function createLogseqChannelPlugin(
  api: OpenClawPluginApi,
  bridgeRef: { current: LogseqBridge | null },
): ChannelPlugin<ResolvedLogseqAccount> {
  return {
    id: CHANNEL_ID,
    meta: {
      id: CHANNEL_ID,
      label: "Logseq",
      selectionLabel: "Logseq (WebSocket bridge)",
      docsPath: "/channels/logseq",
      docsLabel: "logseq",
      blurb: "Use Logseq as an OpenClaw channel and knowledge surface through a NAS bridge.",
      aliases: ["ls"],
      order: 80,
      quickstartAllowFrom: false,
    },
    capabilities: {
      chatTypes: ["direct"],
      reactions: false,
      threads: false,
      media: true,
      nativeCommands: false,
      blockStreaming: true,
    },
    reload: { configPrefixes: ["channels.logseq", "plugins.entries.logseq.config"] },
    configSchema: {
      schema: {
        type: "object",
        additionalProperties: true,
        properties: {
          enabled: { type: "boolean" },
          gatewayUrl: { type: "string" },
          token: { type: "string" },
          clientId: { type: "string" },
          agentId: { type: "string" },
          openClawBaseUrl: { type: "string" },
          thinking: { type: "string", enum: ["low", "medium", "high", "xhigh"] },
          requestTimeoutMs: { type: "number" },
        },
      },
      uiHints: {
        gatewayUrl: {
          label: "Bridge WebSocket URL",
          placeholder: "ws://nas.local:8791/logseq-bridge",
        },
        token: { label: "Bridge Token", sensitive: true },
        clientId: { label: "OpenClaw Client ID", placeholder: "openclaw-main" },
        openClawBaseUrl: {
          label: "Fallback local my-agent API",
          advanced: true,
          placeholder: "http://127.0.0.1:5005",
        },
      },
    },
    config: {
      listAccountIds: (cfg) => {
        const section = readLogseqChannelSection(cfg);
        const accounts = (section as Record<string, unknown>).accounts as Record<string, unknown> | undefined;
        const ids = accounts ? Object.keys(accounts) : [];
        return ids.length > 0 ? ids : [DEFAULT_ACCOUNT_ID];
      },
      resolveAccount: (cfg, accountId) => resolveLogseqAccount(cfg, accountId || DEFAULT_ACCOUNT_ID),
      defaultAccountId: () => DEFAULT_ACCOUNT_ID,
      isConfigured: (account) => account.configured,
      isEnabled: (account) => account.enabled,
      describeAccount: (account) => ({
        accountId: account.accountId,
        name: account.name,
        enabled: account.enabled,
        configured: account.configured,
        running: bridgeRef.current !== null,
        mode: "websocket-bridge",
        baseUrl: account.gatewayUrl ? "[set]" : "[missing]",
        tokenSource: account.token ? "config" : "none",
      }),
      resolveAllowFrom: () => [],
      formatAllowFrom: ({ allowFrom }) => allowFrom.map((entry) => String(entry).trim()).filter(Boolean),
    },
    messaging: {
      normalizeTarget: (raw) => raw.trim() || undefined,
      targetResolver: {
        looksLikeId: (raw) => Boolean(raw.trim()),
        hint: "<logseq-page-or-client>",
      },
    },
    outbound: {
      deliveryMode: "direct",
      textChunkLimit: 12000,
      sendText: async ({ to, text }) => {
        if (!bridgeRef.current) {
          throw new Error("Logseq bridge is not connected");
        }
        const page = to?.trim() || "OpenClaw Memory";
        const result = await bridgeRef.current.requestLogseq("append", { page, content: text });
        return {
          channel: CHANNEL_ID,
          messageId: makeId("logseq-msg"),
          chatId: page,
          timestamp: Date.now(),
          meta: { result },
        } as never;
      },
      sendMedia: async ({ to, text, mediaUrl }) => {
        if (!bridgeRef.current) {
          throw new Error("Logseq bridge is not connected");
        }
        const page = to?.trim() || "OpenClaw Memory";
        const content = [text, mediaUrl ? `![](${mediaUrl})` : ""].filter(Boolean).join("\n\n");
        const result = await bridgeRef.current.requestLogseq("append", { page, content });
        return {
          channel: CHANNEL_ID,
          messageId: makeId("logseq-media"),
          chatId: page,
          timestamp: Date.now(),
          meta: { result },
        } as never;
      },
    },
    status: {
      defaultRuntime: {
        accountId: DEFAULT_ACCOUNT_ID,
        running: false,
        connected: false,
        lastStartAt: null,
        lastStopAt: null,
        lastError: null,
        mode: "websocket-bridge",
      },
      buildChannelSummary: ({ account, snapshot }) => ({
        configured: account.configured,
        running: snapshot.running ?? bridgeRef.current !== null,
        connected: snapshot.connected ?? bridgeRef.current !== null,
        mode: "websocket-bridge",
        gatewayUrl: account.gatewayUrl ? "[set]" : "[missing]",
      }),
      buildAccountSnapshot: ({ account, runtime }) => ({
        accountId: account.accountId,
        name: account.name,
        enabled: account.enabled,
        configured: account.configured,
        running: runtime?.running ?? bridgeRef.current !== null,
        connected: runtime?.connected ?? bridgeRef.current !== null,
        mode: "websocket-bridge",
        baseUrl: account.gatewayUrl ? "[set]" : "[missing]",
        tokenSource: account.token ? "config" : "none",
        lastStartAt: runtime?.lastStartAt ?? null,
        lastStopAt: runtime?.lastStopAt ?? null,
        lastError: runtime?.lastError ?? null,
      }),
    },
    gateway: {
      startAccount: async (ctx) => {
        const account = ctx.account;
        const bridge = new LogseqBridge(api, account);
        bridge.start();
        bridgeRef.current = bridge;
        ctx.setStatus({
          ...ctx.getStatus(),
          accountId: ctx.accountId,
          running: true,
          connected: true,
          mode: "websocket-bridge",
          lastStartAt: Date.now(),
          lastError: null,
        });
        return {
          stop: () => {
            bridge.stop();
            if (bridgeRef.current === bridge) {
              bridgeRef.current = null;
            }
            ctx.setStatus({
              ...ctx.getStatus(),
              accountId: ctx.accountId,
              running: false,
              connected: false,
              mode: "websocket-bridge",
              lastStopAt: Date.now(),
            });
          },
        };
      },
      stopAccount: async (ctx) => {
        bridgeRef.current?.stop();
        bridgeRef.current = null;
        ctx.setStatus({
          ...ctx.getStatus(),
          accountId: ctx.accountId,
          running: false,
          connected: false,
          mode: "websocket-bridge",
          lastStopAt: Date.now(),
        });
      },
    },
  };
}

function createTool(
  bridgeRef: { current: LogseqBridge | null },
  action: LogseqAction,
  name: string,
  description: string,
  parameters: ReturnType<typeof Type.Object>,
) {
  return {
    name,
    label: name,
    description,
    parameters,
    async execute(_id: string, params: Record<string, unknown>) {
      if (!bridgeRef.current) {
        throw new Error("Logseq bridge service is not initialized");
      }
      const result = await bridgeRef.current.requestLogseq(action, params);
      return jsonResult(result);
    },
  };
}

function registerLogseqPlugin(api: OpenClawPluginApi) {
  const bridgeRef: { current: LogseqBridge | null } = { current: null };
  api.registerChannel({ plugin: createLogseqChannelPlugin(api, bridgeRef) });

  api.registerTool(
    createTool(
      bridgeRef,
      "search",
      "logseq_search",
      "Search Logseq pages and block content through the connected Logseq app.",
      Type.Object({
        query: Type.String({ description: "Search query." }),
        limit: Type.Optional(Type.Number({ description: "Maximum result count." })),
      }),
    ),
    { optional: true },
  );

  api.registerTool(
    createTool(
      bridgeRef,
      "read",
      "logseq_read",
      "Read a Logseq page through the connected Logseq app.",
      Type.Object({
        page: Type.String({ description: "Page name to read." }),
      }),
    ),
    { optional: true },
  );

  api.registerTool(
    createTool(
      bridgeRef,
      "write",
      "logseq_write",
      "Create or write a Logseq page through the connected Logseq app.",
      Type.Object({
        title: Type.String({ description: "Page title." }),
        content: Type.String({ description: "Markdown content to write." }),
      }),
    ),
    { optional: true },
  );

  api.registerTool(
    createTool(
      bridgeRef,
      "append",
      "logseq_append",
      "Append content to a Logseq page or block through the connected Logseq app.",
      Type.Object({
        page: Type.String({ description: "Page name." }),
        content: Type.String({ description: "Markdown content to append." }),
        blockUuid: Type.Optional(Type.String({ description: "Optional parent block UUID." })),
      }),
    ),
    { optional: true },
  );

  api.registerTool(
    createTool(
      bridgeRef,
      "list_recent",
      "logseq_list_recent",
      "List recently updated Logseq pages through the connected Logseq app.",
      Type.Object({
        limit: Type.Optional(Type.Number({ description: "Maximum result count." })),
      }),
    ),
    { optional: true },
  );

  api.logger.info("Logseq bridge tools registered");
}

export default {
  id: "logseq",
  name: "Logseq",
  description: "Logseq channel and tools over a NAS WebSocket bridge.",
  configSchema: {
    type: "object",
    additionalProperties: false,
    properties: {},
  },
  register: registerLogseqPlugin,
};

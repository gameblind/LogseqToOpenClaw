import type { IncomingMessage, Server } from "node:http";
import { WebSocket, WebSocketServer } from "ws";
import type {
  BridgeClientType,
  BridgeEnvelope,
  BridgeErrorPayload,
  BridgeEventPayload,
  BridgeRegisterPayload
} from "@logseq-openclaw-channel/shared";

type ClientConnection = {
  id: string;
  type: Exclude<BridgeClientType, "gateway">;
  ws: WebSocket;
  connectedAt: number;
  lastSeenAt: number;
  meta: Record<string, unknown>;
};

const BRIDGE_PATH = "/logseq-bridge";

function now(): number {
  return Date.now();
}

function makeId(prefix = "evt"): string {
  return `${prefix}-${now()}-${Math.random().toString(16).slice(2)}`;
}

function parseClientType(value: string | null): Exclude<BridgeClientType, "gateway"> | null {
  if (value === "logseq-app" || value === "openclaw") return value;
  return null;
}

function safeJsonParse(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function send(ws: WebSocket, envelope: BridgeEnvelope): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(envelope));
  }
}

function sendError(
  ws: WebSocket,
  requestId: string | undefined,
  code: BridgeErrorPayload["code"],
  message: string
): void {
  send(ws, {
    type: "error",
    id: requestId || makeId("err"),
    timestamp: now(),
    source: "gateway",
    payload: {
      success: false,
      code,
      message,
      requestId
    } satisfies BridgeErrorPayload
  });
}

function opposite(type: Exclude<BridgeClientType, "gateway">): Exclude<BridgeClientType, "gateway"> {
  return type === "logseq-app" ? "openclaw" : "logseq-app";
}

export class BridgeHub {
  private readonly clients = new Map<string, ClientConnection>();
  private readonly wss: WebSocketServer;

  constructor(server: Server) {
    this.wss = new WebSocketServer({ noServer: true });

    server.on("upgrade", (req, socket, head) => {
      const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
      if (url.pathname !== BRIDGE_PATH) {
        return;
      }

      const expectedToken = process.env.BRIDGE_TOKEN || process.env.LOGSEQ_CHANNEL_TOKEN || "";
      const token = url.searchParams.get("token") || "";
      if (expectedToken && token !== expectedToken) {
        socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
        socket.destroy();
        return;
      }

      this.wss.handleUpgrade(req, socket, head, (ws) => {
        this.wss.emit("connection", ws, req);
      });
    });

    this.wss.on("connection", (ws, req) => this.handleConnection(ws, req));
  }

  getSummary() {
    const connections = [...this.clients.values()];
    return {
      bridgePath: BRIDGE_PATH,
      auth: Boolean(process.env.BRIDGE_TOKEN || process.env.LOGSEQ_CHANNEL_TOKEN),
      connections: {
        logseqApps: connections.filter((client) => client.type === "logseq-app").length,
        openclawClients: connections.filter((client) => client.type === "openclaw").length
      }
    };
  }

  private handleConnection(ws: WebSocket, req: IncomingMessage): void {
    const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
    const type = parseClientType(url.searchParams.get("client_type"));
    if (!type) {
      sendError(ws, undefined, "E_PARSE_ERROR", "client_type must be logseq-app or openclaw");
      ws.close();
      return;
    }

    const clientId = url.searchParams.get("client_id") || `${type}-${makeId("client")}`;
    const client: ClientConnection = {
      id: clientId,
      type,
      ws,
      connectedAt: now(),
      lastSeenAt: now(),
      meta: {
        workspaceId: url.searchParams.get("workspace_id") || undefined,
        userId: url.searchParams.get("user_id") || undefined,
        agentId: url.searchParams.get("agent_id") || undefined
      }
    };

    this.clients.set(client.id, client);
    this.sendRegistered(client);
    this.broadcastPeerStatus();

    ws.on("message", (raw) => this.handleMessage(client, raw.toString("utf-8")));
    ws.on("pong", () => {
      client.lastSeenAt = now();
    });
    ws.on("close", () => {
      const current = this.clients.get(client.id);
      if (current?.ws === ws) {
        this.clients.delete(client.id);
        this.broadcastPeerStatus();
      }
    });
  }

  private sendRegistered(client: ClientConnection): void {
    send(client.ws, {
      type: "event",
      id: makeId("registered"),
      timestamp: now(),
      source: "gateway",
      target: client.type,
      targetClientId: client.id,
      payload: {
        event: "registered",
        data: {
          clientId: client.id,
          clientType: client.type,
          bridgePath: BRIDGE_PATH
        }
      } satisfies BridgeEventPayload
    });
  }

  private broadcastPeerStatus(): void {
    const summary = this.getSummary();
    for (const client of this.clients.values()) {
      send(client.ws, {
        type: "event",
        id: makeId("peer"),
        timestamp: now(),
        source: "gateway",
        target: client.type,
        targetClientId: client.id,
        payload: {
          event: "peer_status",
          data: summary.connections
        } satisfies BridgeEventPayload
      });
    }
  }

  private handleMessage(client: ClientConnection, raw: string): void {
    client.lastSeenAt = now();
    const parsed = safeJsonParse(raw);
    if (!parsed || typeof parsed !== "object") {
      sendError(client.ws, undefined, "E_PARSE_ERROR", "Message must be JSON object");
      return;
    }

    const input = parsed as Partial<BridgeEnvelope>;
    if (!input.type || !input.id) {
      sendError(client.ws, input.id, "E_PARSE_ERROR", "Message requires type and id");
      return;
    }

    if (input.type === "event") {
      this.handleEvent(client, input as BridgeEnvelope);
      return;
    }

    const targetType = input.target && input.target !== "gateway"
      ? input.target
      : opposite(client.type);
    const targets = this.resolveTargets(targetType, input.targetClientId);
    if (targets.length === 0) {
      sendError(
        client.ws,
        input.id,
        "E_CONN_FAILED",
        `No ${targetType} client connected to bridge`
      );
      return;
    }

    const envelope: BridgeEnvelope = {
      type: input.type,
      id: input.id,
      timestamp: typeof input.timestamp === "number" ? input.timestamp : now(),
      source: client.type,
      target: targetType,
      clientId: client.id,
      targetClientId: input.targetClientId,
      payload: input.payload
    };

    for (const target of targets) {
      send(target.ws, envelope);
    }
  }

  private handleEvent(client: ClientConnection, envelope: BridgeEnvelope): void {
    const payload = envelope.payload as Partial<BridgeRegisterPayload & BridgeEventPayload> | undefined;
    if (payload?.clientId || payload?.capabilities) {
      client.meta = {
        ...client.meta,
        ...payload
      };
    }

    if ((payload as BridgeEventPayload | undefined)?.event === "heartbeat") {
      send(client.ws, {
        type: "event",
        id: envelope.id,
        timestamp: now(),
        source: "gateway",
        target: client.type,
        targetClientId: client.id,
        payload: { event: "heartbeat", data: { ok: true } } satisfies BridgeEventPayload
      });
    }
  }

  private resolveTargets(
    type: Exclude<BridgeClientType, "gateway">,
    targetClientId?: string
  ): ClientConnection[] {
    if (targetClientId) {
      const client = this.clients.get(targetClientId);
      return client?.type === type ? [client] : [];
    }

    return [...this.clients.values()]
      .filter((client) => client.type === type)
      .sort((a, b) => b.connectedAt - a.connectedAt)
      .slice(0, 1);
  }
}

import type {
  BridgeClientType,
  BridgeEnvelope,
  BridgeErrorPayload,
  BridgeEventPayload
} from "@logseq-openclaw-channel/shared";

type PendingRequest = {
  resolve: (payload: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

type BridgeClientOptions = {
  bridgeUrl: string;
  token: string;
  clientId: string;
  workspaceId: string;
  userId: string;
  timeoutMs: number;
  onCommand?: (message: BridgeEnvelope) => Promise<unknown>;
  onEvent?: (message: BridgeEnvelope<BridgeEventPayload>) => void;
  onMessage?: (message: BridgeEnvelope) => void;
};

function makeId(prefix = "req"): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function withBridgeParams(options: BridgeClientOptions): string {
  const url = new URL(options.bridgeUrl);
  url.searchParams.set("client_type", "logseq-app");
  url.searchParams.set("client_id", options.clientId);
  url.searchParams.set("workspace_id", options.workspaceId);
  url.searchParams.set("user_id", options.userId);
  if (options.token) {
    url.searchParams.set("token", options.token);
  }
  return url.toString();
}

export class BridgeClient {
  private ws: WebSocket | null = null;
  private connecting: Promise<void> | null = null;
  private readonly pending = new Map<string, PendingRequest>();
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly options: BridgeClientOptions) {}

  async connect(): Promise<void> {
    if (this.ws?.readyState === WebSocket.OPEN) return;
    if (this.connecting) return this.connecting;

    this.connecting = new Promise((resolve, reject) => {
      const ws = new WebSocket(withBridgeParams(this.options));
      this.ws = ws;

      ws.onopen = () => {
        this.connecting = null;
        this.sendEvent("connected");
        resolve();
      };

      ws.onerror = () => {
        const error = new Error("WebSocket bridge connection failed");
        if (this.connecting) {
          this.connecting = null;
          reject(error);
        }
      };

      ws.onclose = () => {
        if (this.ws === ws) {
          this.ws = null;
        }
        this.connecting = null;
        this.scheduleReconnect();
      };

      ws.onmessage = (event) => {
        this.handleRawMessage(String(event.data)).catch((error) => {
          console.error("[logseq-openclaw] failed handling bridge message", error);
        });
      };
    });

    return this.connecting;
  }

  async request<TPayload>(
    type: BridgeEnvelope["type"],
    payload: unknown,
    target: Exclude<BridgeClientType, "gateway" | "logseq-app"> = "openclaw",
    targetClientId?: string
  ): Promise<TPayload> {
    await this.connect();
    const id = makeId(type);
    const envelope: BridgeEnvelope = {
      type,
      id,
      timestamp: Date.now(),
      source: "logseq-app",
      target,
      clientId: this.options.clientId,
      targetClientId: targetClientId || undefined,
      payload
    };

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Bridge request timed out after ${this.options.timeoutMs}ms`));
      }, this.options.timeoutMs);
      this.pending.set(id, { resolve: resolve as (payload: unknown) => void, reject, timer });
      this.send(envelope);
    });
  }

  close(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.ws?.close();
    this.ws = null;
  }

  private sendEvent(event: BridgeEventPayload["event"], data: Record<string, unknown> = {}): void {
    this.send({
      type: "event",
      id: makeId("event"),
      timestamp: Date.now(),
      source: "logseq-app",
      clientId: this.options.clientId,
      payload: { event, data }
    });
  }

  private send(envelope: BridgeEnvelope): void {
    if (this.ws?.readyState !== WebSocket.OPEN) {
      throw new Error("WebSocket bridge is not connected");
    }
    this.ws.send(JSON.stringify(envelope));
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect().catch(() => {
        this.scheduleReconnect();
      });
    }, 3000);
  }

  private async handleRawMessage(raw: string): Promise<void> {
    let envelope: BridgeEnvelope;
    try {
      envelope = JSON.parse(raw) as BridgeEnvelope;
    } catch {
      console.warn("[logseq-openclaw] ignored non-JSON bridge message");
      return;
    }

    if (envelope.type === "response") {
      const pending = this.pending.get(envelope.id);
      if (pending) {
        clearTimeout(pending.timer);
        this.pending.delete(envelope.id);
        pending.resolve(envelope.payload);
      }
      return;
    }

    if (envelope.type === "error") {
      const pending = this.pending.get(envelope.id);
      const payload = envelope.payload as BridgeErrorPayload;
      if (pending) {
        clearTimeout(pending.timer);
        this.pending.delete(envelope.id);
        pending.reject(new Error(payload.message || payload.code || "Bridge error"));
      }
      return;
    }

    if (envelope.type === "command" && this.options.onCommand) {
      const responsePayload = await this.options.onCommand(envelope);
      this.send({
        type: "response",
        id: envelope.id,
        timestamp: Date.now(),
        source: "logseq-app",
        target: "openclaw",
        clientId: this.options.clientId,
        targetClientId: envelope.clientId,
        payload: responsePayload
      });
      return;
    }

    if (envelope.type === "event") {
      this.options.onEvent?.(envelope as BridgeEnvelope<BridgeEventPayload>);
      return;
    }

    this.options.onMessage?.(envelope);
  }
}

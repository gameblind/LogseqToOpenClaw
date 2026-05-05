import "dotenv/config";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { WebSocket } from "ws";
import type {
  BridgeEnvelope,
  BridgeErrorPayload,
  LogseqChannelMessage,
  LogseqChannelResponse,
  LogseqToolCommandPayload,
  LogseqToolResponsePayload
} from "@logseq-openclaw-channel/shared";

type PendingRequest = {
  resolve: (payload: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

const bridgeUrl = process.env.LOGSEQ_BRIDGE_URL || "ws://127.0.0.1:8791/logseq-bridge";
const bridgeToken = process.env.LOGSEQ_BRIDGE_TOKEN || process.env.BRIDGE_TOKEN || "";
const clientId = process.env.OPENCLAW_CLIENT_ID || "openclaw-local";
const openClawBaseUrl = trimSlash(process.env.OPENCLAW_BASE_URL || "http://127.0.0.1:5005");
const defaultAgentId = process.env.OPENCLAW_AGENT_ID || "1";
const defaultThinking = process.env.OPENCLAW_THINKING || "medium";
const requestTimeoutMs = Number(process.env.REQUEST_TIMEOUT_MS || 30000);
const toolHost = process.env.OPENCLAW_TOOL_HOST || "127.0.0.1";
const toolPort = Number(process.env.OPENCLAW_TOOL_PORT || 8792);

let ws: WebSocket | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
const pending = new Map<string, PendingRequest>();

function trimSlash(url: string): string {
  return url.replace(/\/+$/, "");
}

function makeId(prefix = "req"): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function withBridgeParams(): string {
  const url = new URL(bridgeUrl);
  url.searchParams.set("client_type", "openclaw");
  url.searchParams.set("client_id", clientId);
  if (bridgeToken) url.searchParams.set("token", bridgeToken);
  return url.toString();
}

function buildAgentPrompt(input: LogseqChannelMessage): string {
  const parts = [
    "[Logseq Channel]",
    `User: ${input.userId}`,
    `Workspace: ${input.workspaceId}`,
    `Conversation: ${input.conversationId}`,
    input.context.pageName ? `Page: ${input.context.pageName}` : "",
    input.context.blockUuid ? `Block: ${input.context.blockUuid}` : "",
    "",
    "[Message]",
    input.message,
    input.context.selectedText ? `\n[Selected Text]\n${input.context.selectedText}` : "",
    input.context.pageContent ? `\n[Page Context]\n${input.context.pageContent}` : "",
    input.context.assets?.length
      ? `\n[Assets]\n${input.context.assets
          .map((asset, index) => `${index + 1}. ${asset.name || asset.path || asset.url || "asset"} ${asset.mimeType || ""}`)
          .join("\n")}`
      : "",
    "",
    "[Instruction]",
    [
      "请以适合写回 Logseq 的 Markdown 回复。",
      "如果需要搜索、读取或写入 Logseq 笔记，可以明确提出需要调用 logseq_search/logseq_read/logseq_write/logseq_append。",
      "如果生成了图片、音频、视频或文件，请返回 URL 或明确说明任务状态。",
      "如果能返回结构化 JSON，请使用 reply、blocks、assets、actions 字段。"
    ].join("\n")
  ];

  return parts.filter(Boolean).join("\n");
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

function normalizeOpenClawResponse(raw: unknown): LogseqChannelResponse & { success: true } {
  if (raw && typeof raw === "object") {
    const record = raw as Record<string, unknown>;
    if ("reply" in record || "blocks" in record || "assets" in record || "actions" in record) {
      return {
        success: true,
        reply: extractText(record.reply) || extractText(record.result) || "",
        blocks: Array.isArray(record.blocks) ? (record.blocks as LogseqChannelResponse["blocks"]) : undefined,
        assets: Array.isArray(record.assets) ? (record.assets as LogseqChannelResponse["assets"]) : undefined,
        actions: Array.isArray(record.actions) ? (record.actions as LogseqChannelResponse["actions"]) : undefined,
        raw
      };
    }
  }

  const reply = extractText(raw) || JSON.stringify(raw, null, 2);
  return { success: true, reply, raw };
}

async function postJson(url: string, body: unknown): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    });
  } catch (error) {
    throw new Error(`Unable to reach OpenClaw at ${url}: ${error instanceof Error ? error.message : "network error"}`);
  }

  const text = await response.text();
  const payload = text ? parseJsonOrText(text) : {};
  if (!response.ok) {
    throw new Error(`OpenClaw request failed ${response.status}: ${text}`);
  }
  return payload;
}

function parseJsonOrText(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

async function callOpenClaw(input: LogseqChannelMessage): Promise<LogseqChannelResponse & { success: true }> {
  const thinking = input.thinking || defaultThinking;
  const prompt = buildAgentPrompt(input);
  const raw = input.mode === "deliberate"
    ? await postJson(`${openClawBaseUrl}/api/deliberate`, { topic: prompt, thinking })
    : await postJson(`${openClawBaseUrl}/api/agent`, {
        agentId: input.agentId || defaultAgentId,
        message: prompt,
        thinking
      });
  return normalizeOpenClawResponse(raw);
}

function send(envelope: BridgeEnvelope): void {
  if (ws?.readyState !== WebSocket.OPEN) {
    throw new Error("Bridge WebSocket is not connected");
  }
  ws.send(JSON.stringify(envelope));
}

function sendResponse(request: BridgeEnvelope, payload: unknown): void {
  send({
    type: "response",
    id: request.id,
    timestamp: Date.now(),
    source: "openclaw",
    target: "logseq-app",
    clientId,
    targetClientId: request.clientId,
    payload
  });
}

function sendError(request: BridgeEnvelope, message: string): void {
  sendResponse(request, {
    success: false,
    code: "E_CONN_FAILED",
    message,
    requestId: request.id
  } satisfies BridgeErrorPayload);
}

async function handleBridgeEnvelope(envelope: BridgeEnvelope): Promise<void> {
  if (envelope.type === "message") {
    try {
      const payload = await callOpenClaw(envelope.payload as LogseqChannelMessage);
      sendResponse(envelope, payload);
    } catch (error) {
      sendError(envelope, error instanceof Error ? error.message : "OpenClaw request failed");
    }
    return;
  }

  if (envelope.type === "response" || envelope.type === "error") {
    const item = pending.get(envelope.id);
    if (!item) return;
    clearTimeout(item.timer);
    pending.delete(envelope.id);
    if (envelope.type === "error") {
      const payload = envelope.payload as Partial<BridgeErrorPayload>;
      item.reject(new Error(payload.message || payload.code || "Bridge error"));
    } else {
      item.resolve(envelope.payload);
    }
    return;
  }

  if (envelope.type === "event") {
    console.log("[openclaw-bridge] event", envelope.payload);
  }
}

function connect(): void {
  if (ws?.readyState === WebSocket.OPEN || ws?.readyState === WebSocket.CONNECTING) return;
  ws = new WebSocket(withBridgeParams());

  ws.on("open", () => {
    console.log(`[openclaw-bridge] connected to ${bridgeUrl} as ${clientId}`);
    send({
      type: "event",
      id: makeId("event"),
      timestamp: Date.now(),
      source: "openclaw",
      clientId,
      payload: {
        event: "connected",
        data: {
          openClawBaseUrl,
          capabilities: ["message", "logseq_search", "logseq_read", "logseq_write", "logseq_append", "logseq_list_recent"]
        }
      }
    });
  });

  ws.on("message", (raw) => {
    try {
      const envelope = JSON.parse(raw.toString("utf-8")) as BridgeEnvelope;
      handleBridgeEnvelope(envelope).catch((error) => {
        console.error("[openclaw-bridge] failed handling envelope", error);
      });
    } catch (error) {
      console.error("[openclaw-bridge] invalid bridge message", error);
    }
  });

  ws.on("close", () => {
    ws = null;
    scheduleReconnect();
  });

  ws.on("error", (error) => {
    console.error("[openclaw-bridge] websocket error", error.message);
  });
}

function scheduleReconnect(): void {
  if (reconnectTimer) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connect();
  }, 3000);
}

async function requestLogseq(payload: LogseqToolCommandPayload): Promise<LogseqToolResponsePayload> {
  if (ws?.readyState !== WebSocket.OPEN) {
    throw new Error("Bridge WebSocket is not connected");
  }
  const id = makeId(`logseq-${payload.action}`);
  const envelope: BridgeEnvelope<LogseqToolCommandPayload> = {
    type: "command",
    id,
    timestamp: Date.now(),
    source: "openclaw",
    target: "logseq-app",
    clientId,
    payload
  };

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`Logseq tool request timed out after ${requestTimeoutMs}ms`));
    }, requestTimeoutMs);
    pending.set(id, { resolve: resolve as (payload: unknown) => void, reject, timer });
    send(envelope);
  });
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf-8")));
    req.on("error", reject);
  });
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

function startToolServer(): void {
  const server = createServer(async (req, res) => {
    if (req.method === "GET" && req.url === "/health") {
      sendJson(res, 200, {
        ok: true,
        service: "logseq-openclaw-bridge-client",
        bridgeConnected: ws?.readyState === WebSocket.OPEN,
        openClawBaseUrl
      });
      return;
    }

    if (req.method === "POST" && req.url?.startsWith("/tools/")) {
      const action = req.url.replace("/tools/", "") as LogseqToolCommandPayload["action"];
      try {
        const body = await readBody(req);
        const payload = (body ? JSON.parse(body) : {}) as Omit<LogseqToolCommandPayload, "action">;
        const result = await requestLogseq({ ...payload, action });
        sendJson(res, result.success ? 200 : 500, result);
      } catch (error) {
        sendJson(res, 500, {
          success: false,
          error: error instanceof Error ? error.message : "Logseq tool request failed"
        });
      }
      return;
    }

    sendJson(res, 404, { ok: false, error: "Not found" });
  });

  server.listen(toolPort, toolHost, () => {
    console.log(`[openclaw-bridge] local tool server listening on http://${toolHost}:${toolPort}`);
  });
}

connect();
startToolServer();

import "@logseq/libs";
import type {
  BridgeEnvelope,
  LogseqAction,
  LogseqAsset,
  LogseqBlock,
  LogseqChannelMessage,
  LogseqChannelResponse,
  LogseqToolCommandPayload,
  OpenClawAsset
} from "@logseq-openclaw-channel/shared";
import { BridgeClient } from "./client";
import { executeLogseqTool } from "./logseq-tools";

interface PluginSettings {
  bridgeUrl: string;
  accessToken: string;
  clientId: string;
  targetOpenClawClientId: string;
  userId: string;
  workspaceId: string;
  defaultAgentId: string;
  thinking: "low" | "medium" | "high" | "xhigh";
  includePageContext: boolean;
  pageContextLimit: number;
  requestTimeoutMs: number;
}

const DEFAULTS: PluginSettings = {
  bridgeUrl: "ws://localhost:8791/logseq-bridge",
  accessToken: "",
  clientId: "logseq-app-main",
  targetOpenClawClientId: "",
  userId: "wangchong",
  workspaceId: "second-brain",
  defaultAgentId: "1",
  thinking: "medium",
  includePageContext: true,
  pageContextLimit: 24000,
  requestTimeoutMs: 180000
};

let bridgeClient: BridgeClient | null = null;

function getSettings(): PluginSettings {
  const legacyGatewayUrl = String(logseq.settings?.gatewayUrl || "");
  return {
    bridgeUrl: String(logseq.settings?.bridgeUrl || httpToWsBridgeUrl(legacyGatewayUrl) || DEFAULTS.bridgeUrl),
    accessToken: String(logseq.settings?.accessToken || DEFAULTS.accessToken),
    clientId: String(logseq.settings?.clientId || DEFAULTS.clientId),
    targetOpenClawClientId: String(logseq.settings?.targetOpenClawClientId || ""),
    userId: String(logseq.settings?.userId || DEFAULTS.userId),
    workspaceId: String(logseq.settings?.workspaceId || DEFAULTS.workspaceId),
    defaultAgentId: String(logseq.settings?.defaultAgentId || DEFAULTS.defaultAgentId),
    thinking: String(logseq.settings?.thinking || DEFAULTS.thinking) as PluginSettings["thinking"],
    includePageContext: logseq.settings?.includePageContext !== false,
    pageContextLimit: Number(logseq.settings?.pageContextLimit || DEFAULTS.pageContextLimit),
    requestTimeoutMs: Number(logseq.settings?.requestTimeoutMs || DEFAULTS.requestTimeoutMs)
  };
}

function httpToWsBridgeUrl(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return "";
  try {
    const url = new URL(trimmed);
    if (url.protocol === "http:") url.protocol = "ws:";
    if (url.protocol === "https:") url.protocol = "wss:";
    url.pathname = "/logseq-bridge";
    url.search = "";
    return url.toString();
  } catch {
    return "";
  }
}

async function registerSettings(): Promise<void> {
  await logseq.useSettingsSchema([
    {
      type: "heading",
      title: "OpenClaw Bridge"
    },
    {
      key: "bridgeUrl",
      type: "string",
      default: DEFAULTS.bridgeUrl,
      title: "Bridge WebSocket URL",
      description: "NAS 网关 WebSocket 地址，例如 ws://nas.local:8791/logseq-bridge 或 wss://ai.example.com/logseq-bridge。"
    },
    {
      key: "accessToken",
      type: "string",
      default: "",
      title: "Access Token",
      description: "NAS 网关 Bridge Token。"
    },
    {
      key: "clientId",
      type: "string",
      default: DEFAULTS.clientId,
      title: "Logseq Client ID",
      description: "这个 Logseq 客户端在网关里的标识。多设备时每台设置不同值。"
    },
    {
      key: "targetOpenClawClientId",
      type: "string",
      default: "",
      title: "Target OpenClaw Client ID",
      description: "可选。指定要路由到哪个 OpenClaw 客户端；留空时发送给最新连接的 OpenClaw。"
    },
    {
      type: "heading",
      title: "Conversation"
    },
    {
      key: "userId",
      type: "string",
      default: DEFAULTS.userId,
      title: "User ID",
      description: "发送给 OpenClaw 的用户标识。"
    },
    {
      key: "workspaceId",
      type: "string",
      default: DEFAULTS.workspaceId,
      title: "Workspace ID",
      description: "OpenClaw / Logseq 工作区标识。"
    },
    {
      key: "defaultAgentId",
      type: "string",
      default: DEFAULTS.defaultAgentId,
      title: "Default Agent ID",
      description: "默认 OpenClaw Agent ID。"
    },
    {
      key: "thinking",
      type: "enum",
      default: DEFAULTS.thinking,
      enumChoices: ["low", "medium", "high", "xhigh"],
      title: "Thinking Level",
      description: "OpenClaw 思考级别。"
    },
    {
      key: "includePageContext",
      type: "boolean",
      default: true,
      title: "Include Page Context",
      description: "发送 /oc-page、/ai 时带上当前页面内容。"
    },
    {
      key: "pageContextLimit",
      type: "number",
      default: DEFAULTS.pageContextLimit,
      title: "Page Context Limit",
      description: "页面上下文最大字符数。"
    },
    {
      key: "requestTimeoutMs",
      type: "number",
      default: DEFAULTS.requestTimeoutMs,
      title: "Request Timeout",
      description: "等待 OpenClaw 响应的超时时间，单位毫秒。图片生成建议 180000 或更高。"
    }
  ]);
}

async function getLiveBlock(): Promise<{ uuid: string; content: string }> {
  const block: any = await logseq.Editor.getCurrentBlock();
  let content = block?.content || "";
  try {
    const editing = await logseq.Editor.getEditingBlockContent();
    if (editing) content = editing;
  } catch {
    // noop
  }
  if (!block?.uuid) {
    throw new Error("请先选中一个 Logseq 块。");
  }
  return { uuid: block.uuid, content };
}

function flattenBlocks(blocks: any[], depth = 0): string {
  const lines: string[] = [];
  for (const block of blocks) {
    if (block.content) {
      lines.push(`${"  ".repeat(depth)}- ${block.content}`);
    }
    if (block.children?.length) {
      lines.push(flattenBlocks(block.children, depth + 1));
    }
  }
  return lines.filter(Boolean).join("\n");
}

async function getCurrentPageContent(limit: number): Promise<string> {
  const page = await logseq.Editor.getCurrentPage();
  if (!page?.name) return "";
  const blocks = await logseq.Editor.getPageBlocksTree(page.name);
  return flattenBlocks(blocks).slice(0, limit);
}

function stripCommand(content: string, commandName: string): string {
  const escaped = commandName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return content
    .replace(new RegExp(`(^|\\s)/?${escaped}(\\s|$)`, "i"), " ")
    .replace(new RegExp(`\\s/?${escaped}$`, "i"), "")
    .trim();
}

function extractAssets(content: string): LogseqAsset[] {
  const assets: LogseqAsset[] = [];
  const pattern = /!\[[^\]]*\]\(([^)]+)\)|\[[^\]]+\]\(([^)]+)\)/g;
  for (const match of content.matchAll(pattern)) {
    const path = match[1] || match[2];
    if (path) {
      assets.push({ path, name: path.split("/").pop() });
    }
  }
  return assets;
}

function assetMarkdown(asset: OpenClawAsset): string {
  const target = asset.url || asset.path || "";
  if (!target) return "";
  if (asset.type === "image") return `![${asset.title || "image"}](${target})`;
  return `[${asset.title || asset.type}](${target})`;
}

async function insertBlocks(parentUuid: string, blocks: LogseqBlock[]): Promise<void> {
  for (const block of blocks) {
    const inserted = await logseq.Editor.insertBlock(parentUuid, block.content, { sibling: false });
    if (inserted?.uuid && block.children?.length) {
      await insertBlocks(inserted.uuid, block.children);
    }
  }
}

async function applyAction(action: LogseqAction, fallbackParentUuid: string): Promise<void> {
  if (action.type === "append_page") {
    await logseq.Editor.appendBlockInPage(action.page, action.content);
    return;
  }
  if (action.type === "append_journal") {
    await logseq.Editor.appendBlockInPage(action.page || "OpenClaw Memory", action.content);
    return;
  }
  if (action.type === "insert_block") {
    await logseq.Editor.insertBlock(action.parentBlockUuid || fallbackParentUuid, action.content, {
      sibling: false
    });
  }
}

async function renderResponse(parentUuid: string, loadingUuid: string, response: LogseqChannelResponse): Promise<void> {
  const assets = response.assets?.map(assetMarkdown).filter(Boolean).join("\n") || "";
  const mainText = [response.reply || "", assets].filter(Boolean).join("\n\n").trim() || "OpenClaw 没有返回内容。";
  await logseq.Editor.updateBlock(loadingUuid, mainText);

  if (response.blocks?.length) {
    await insertBlocks(loadingUuid, response.blocks);
  }

  if (response.actions?.length) {
    for (const action of response.actions) {
      await applyAction(action, parentUuid);
    }
  }
}

function normalizeResponse(payload: unknown): LogseqChannelResponse {
  if (payload && typeof payload === "object") {
    const record = payload as Record<string, unknown>;
    const success = record.success;
    if (success === false) {
      return { reply: `OpenClaw 调用失败：${String(record.error || record.message || "未知错误")}`, raw: payload };
    }
    const reply = record.reply || record.result || record.message || record.text;
    return {
      reply: typeof reply === "string" ? reply : JSON.stringify(payload, null, 2),
      blocks: Array.isArray(record.blocks) ? record.blocks as LogseqBlock[] : undefined,
      assets: Array.isArray(record.assets) ? record.assets as OpenClawAsset[] : undefined,
      actions: Array.isArray(record.actions) ? record.actions as LogseqAction[] : undefined,
      raw: payload
    };
  }
  return { reply: String(payload ?? ""), raw: payload };
}

async function buildMessage(commandName: string, intent: LogseqChannelMessage["intent"], includePage: boolean): Promise<LogseqChannelMessage> {
  const settings = getSettings();
  const { uuid, content } = await getLiveBlock();
  const page = await logseq.Editor.getCurrentPage();
  const graph = await logseq.App.getCurrentGraph?.();
  const pageContent = includePage && settings.includePageContext
    ? await getCurrentPageContent(settings.pageContextLimit)
    : undefined;
  const message = stripCommand(content, commandName) || content;

  return {
    channel: "logseq",
    userId: settings.userId,
    workspaceId: settings.workspaceId,
    conversationId: `${typeof graph === "string" ? graph : graph?.name || "graph"}/${page?.name || "page"}/${uuid}`,
    message,
    agentId: settings.defaultAgentId,
    thinking: settings.thinking,
    intent,
    context: {
      graphName: typeof graph === "string" ? graph : graph?.name,
      pageName: page?.name,
      blockUuid: uuid,
      pageContent,
      assets: extractAssets(content)
    }
  };
}

function createBridgeClient(): BridgeClient {
  const settings = getSettings();
  return new BridgeClient({
    bridgeUrl: settings.bridgeUrl,
    token: settings.accessToken,
    clientId: settings.clientId,
    workspaceId: settings.workspaceId,
    userId: settings.userId,
    timeoutMs: settings.requestTimeoutMs,
    onCommand: async (message: BridgeEnvelope) => {
      return executeLogseqTool(message.payload as LogseqToolCommandPayload);
    },
    onEvent: (message) => {
      const payload = message.payload;
      if (payload.event === "registered") {
        console.info("[logseq-openclaw] bridge registered", payload.data);
      }
      if (payload.event === "peer_status") {
        console.info("[logseq-openclaw] bridge peers", payload.data);
      }
    },
    onMessage: (message) => {
      console.info("[logseq-openclaw] bridge message", message);
    }
  });
}

function getBridgeClient(): BridgeClient {
  const settings = getSettings();
  if (!bridgeClient) {
    bridgeClient = createBridgeClient();
    return bridgeClient;
  }
  return bridgeClient;
}

async function sendCommand(commandName: string, options: { includePage?: boolean; mode?: LogseqChannelMessage["mode"]; intent?: LogseqChannelMessage["intent"] } = {}): Promise<void> {
  const settings = getSettings();
  const { uuid } = await getLiveBlock();
  const loading = await logseq.Editor.insertBlock(uuid, "正在发送给 OpenClaw...", { sibling: false });
  if (!loading?.uuid) throw new Error("无法创建响应块。");

  try {
    const message = await buildMessage(commandName, options.intent || "chat", Boolean(options.includePage));
    const payload = await getBridgeClient().request<unknown>(
      "message",
      {
        ...message,
        mode: options.mode || message.mode
      },
      "openclaw",
      settings.targetOpenClawClientId || undefined
    );
    await renderResponse(uuid, loading.uuid, normalizeResponse(payload));
  } catch (error) {
    await logseq.Editor.updateBlock(loading.uuid, `OpenClaw 调用失败：${error instanceof Error ? error.message : "未知错误"}`);
    logseq.UI.showMsg("OpenClaw 调用失败，请检查 Bridge 地址、Token 和 OpenClaw 连接状态。", "error");
  }
}

async function main(): Promise<void> {
  await registerSettings();
  bridgeClient = createBridgeClient();
  bridgeClient.connect().catch((error) => {
    console.warn("[logseq-openclaw] bridge connect failed", error);
    logseq.UI.showMsg("OpenClaw Bridge 未连接，稍后会自动重试。", "warning");
  });

  await logseq.Editor.registerSlashCommand("oc", () => sendCommand("oc"));
  await logseq.Editor.registerSlashCommand("ai", () => sendCommand("ai", { includePage: true }));
  await logseq.Editor.registerSlashCommand("oc-page", () => sendCommand("oc-page", { includePage: true, intent: "page" }));
  await logseq.Editor.registerSlashCommand("oc-save", () => sendCommand("oc-save", { includePage: true, intent: "save" }));
  await logseq.Editor.registerSlashCommand("oc-deliberate", () => sendCommand("oc-deliberate", { includePage: true, mode: "deliberate" }));
  logseq.UI.showMsg("Logseq OpenClaw Channel 已加载", "success");
}

logseq.ready(main).catch((error: unknown) => {
  console.error(error);
  logseq.UI.showMsg(`插件加载失败：${error instanceof Error ? error.message : "未知错误"}`, "error");
});

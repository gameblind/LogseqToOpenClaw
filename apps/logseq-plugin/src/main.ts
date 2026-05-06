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
import { COMMAND_SPECS, type CommandSpec, buildCommandMetadata } from "./commands";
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

async function getCurrentBlockTreeContent(uuid: string, fallback: string, limit: number): Promise<string> {
  try {
    const block = await logseq.Editor.getBlock(uuid, { includeChildren: true });
    if (block) {
      const flattened = flattenBlocks([block]).slice(0, limit);
      if (flattened.trim()) return flattened;
    }
  } catch {
    // Older Logseq builds may not support includeChildren on getBlock.
  }
  return fallback.slice(0, limit);
}

function stripCommand(content: string, commandName: string): string {
  const escaped = commandName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return content
    .replace(new RegExp(`(^|\\s)/?${escaped}(\\s|$)`, "i"), " ")
    .replace(new RegExp(`\\s/?${escaped}$`, "i"), "")
    .trim();
}

function inferLogseqAssetType(path: string): NonNullable<LogseqAsset["type"]> {
  const normalized = path.split("?")[0]?.toLowerCase() || "";
  if (/\.(png|jpe?g|webp|gif|bmp|svg|heic|heif)$/.test(normalized)) return "image";
  if (/\.(mp4|mov|webm|m4v|avi|mkv)$/.test(normalized)) return "video";
  if (/\.(mp3|wav|m4a|aac|flac|ogg|opus)$/.test(normalized)) return "audio";
  return "file";
}

function extractAssets(content: string): LogseqAsset[] {
  const assets: LogseqAsset[] = [];
  const pattern = /!\[[^\]]*\]\(([^)]+)\)|\[[^\]]+\]\(([^)]+)\)/g;
  for (const match of content.matchAll(pattern)) {
    const path = match[1] || match[2];
    if (path) {
      assets.push({ type: inferLogseqAssetType(path), path, name: path.split("/").pop() });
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
    return;
  }
  if (action.type === "insert_sibling") {
    await logseq.Editor.insertBlock(action.blockUuid || fallbackParentUuid, action.content, {
      sibling: true,
      before: Boolean(action.before)
    });
    return;
  }
  if (action.type === "replace_block") {
    await logseq.Editor.updateBlock(action.blockUuid || fallbackParentUuid, action.content);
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

function normalizeBlocks(value: unknown): LogseqBlock[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value
    .map((block) => {
      if (typeof block === "string") return { content: block };
      if (!block || typeof block !== "object") return undefined;
      const record = block as Record<string, unknown>;
      const content = typeof record.content === "string" ? record.content : "";
      if (!content) return undefined;
      return {
        content,
        children: normalizeBlocks(record.children)
      };
    })
    .filter(Boolean) as LogseqBlock[];
}

function normalizeAssets(value: unknown): OpenClawAsset[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value
    .map((asset) => {
      if (typeof asset === "string") {
        return { type: inferLogseqAssetType(asset), url: asset };
      }
      if (!asset || typeof asset !== "object") return undefined;
      const record = asset as Record<string, unknown>;
      const url = typeof record.url === "string" ? record.url : undefined;
      const path = typeof record.path === "string" ? record.path : undefined;
      const target = url || path || "";
      if (!target) return undefined;
      const typeValue = typeof record.type === "string" ? record.type : inferLogseqAssetType(target);
      const type = ["image", "audio", "video", "file"].includes(typeValue) ? typeValue : inferLogseqAssetType(target);
      return {
        type: type as OpenClawAsset["type"],
        url,
        path,
        title: typeof record.title === "string" ? record.title : undefined,
        mimeType: typeof record.mimeType === "string" ? record.mimeType : undefined
      };
    })
    .filter(Boolean) as OpenClawAsset[];
}

function normalizeActions(value: unknown): LogseqAction[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.filter((action) => action && typeof action === "object") as LogseqAction[];
}

function parseStructuredText(text: string): Record<string, unknown> | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  const candidates = [fenced?.[1]?.trim(), trimmed];
  const firstBrace = trimmed.indexOf("{");
  const lastBrace = trimmed.lastIndexOf("}");
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    candidates.push(trimmed.slice(firstBrace, lastBrace + 1));
  }

  for (const candidate of candidates) {
    if (!candidate) continue;
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // Try the next candidate.
    }
  }
  return null;
}

function normalizeResponse(payload: unknown): LogseqChannelResponse {
  if (payload && typeof payload === "object") {
    let record = payload as Record<string, unknown>;
    const replyCandidate = record.reply || record.result || record.message || record.text;
    if (typeof replyCandidate === "string") {
      const structured = parseStructuredText(replyCandidate);
      if (structured && ("reply" in structured || "blocks" in structured || "assets" in structured || "actions" in structured)) {
        record = { ...record, ...structured };
      }
    }

    if (record.success === false) {
      return { reply: `OpenClaw 调用失败：${String(record.error || record.reply || record.message || "未知错误")}`, raw: payload };
    }

    const reply = record.reply || record.result || record.message || record.text;
    const blocks = normalizeBlocks(record.blocks);
    const assets = normalizeAssets(record.assets);
    const actions = normalizeActions(record.actions);
    return {
      reply: typeof reply === "string" ? reply : blocks?.length || assets?.length || actions?.length ? "" : JSON.stringify(payload, null, 2),
      blocks,
      assets,
      actions,
      raw: payload
    };
  }
  return { reply: String(payload ?? ""), raw: payload };
}

type PreparedMessage = {
  parentUuid: string;
  commandInput: string;
  message: LogseqChannelMessage;
};

async function buildMessage(spec: CommandSpec): Promise<PreparedMessage> {
  const settings = getSettings();
  const { uuid, content } = await getLiveBlock();
  const page = await logseq.Editor.getCurrentPage();
  const graph = await logseq.App.getCurrentGraph?.();
  const pageContent = spec.includePage && settings.includePageContext
    ? await getCurrentPageContent(settings.pageContextLimit)
    : undefined;
  const blockContent = spec.includeBlock
    ? await getCurrentBlockTreeContent(uuid, content, settings.pageContextLimit)
    : undefined;
  const commandInput = stripCommand(content, spec.name);
  const message = commandInput || content.trim() || `/${spec.name}`;
  const assets = extractAssets(content);

  return {
    parentUuid: uuid,
    commandInput,
    message: {
      channel: "logseq",
      userId: settings.userId,
      workspaceId: settings.workspaceId,
      conversationId: `${typeof graph === "string" ? graph : graph?.name || "graph"}/${page?.name || "page"}/${uuid}`,
      message,
      agentId: settings.defaultAgentId,
      thinking: settings.thinking,
      intent: spec.intent || "task",
      mode: spec.mode,
      context: {
        graphName: typeof graph === "string" ? graph : graph?.name,
        pageName: page?.name,
        blockUuid: uuid,
        selectedText: commandInput || undefined,
        blockContent,
        pageContent,
        assets
      },
      metadata: buildCommandMetadata(spec)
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

function hasUsableInput(prepared: PreparedMessage, spec: CommandSpec): boolean {
  if (prepared.commandInput.trim()) return true;
  if (spec.includeBlock && stripCommand(prepared.message.context.blockContent || "", spec.name).trim()) return true;
  return false;
}

function hasRequiredAssets(prepared: PreparedMessage, spec: CommandSpec): boolean {
  if (!spec.requiredAssets?.length) return true;
  const assets = prepared.message.context.assets || [];
  return spec.requiredAssets.some((type) => assets.some((asset) => asset.type === type));
}

function buildGeneralHelpBlocks(): LogseqBlock[] {
  const groups = new Map<string, CommandSpec[]>();
  for (const spec of COMMAND_SPECS) {
    const list = groups.get(spec.category) || [];
    list.push(spec);
    groups.set(spec.category, list);
  }

  return [
    {
      content: "OpenClaw Logseq 命令已接管旧插件入口",
      children: Array.from(groups.entries()).map(([category, specs]) => ({
        content: `${category}`,
        children: specs.map((spec) => ({
          content: `/${spec.name} - ${spec.title}`
        }))
      }))
    },
    {
      content: "返回约定：OpenClaw 可以直接回 Markdown；媒体、图表、写笔记等复杂结果建议返回 JSON：reply + blocks + assets + actions。"
    }
  ];
}

function buildStockHelpBlocks(): LogseqBlock[] {
  return [
    {
      content: "/ai-stock-llm 智能股票助手",
      children: [
        { content: "示例：/ai-stock-llm 查询宁德时代最新股价" },
        { content: "示例：/ai-stock-llm 茅台近一个月的 K 线走势" },
        { content: "示例：/ai-stock-llm 平安银行的 MACD 技术指标" },
        { content: "示例：/ai-stock-llm 比亚迪的资金流向情况" },
        { content: "约定：OpenClaw 负责识别股票、调用行情/财务/技术指标工具，并用 Logseq blocks 返回结论和数据来源。" }
      ]
    }
  ];
}

function localResponse(spec: CommandSpec): LogseqChannelResponse | null {
  if (spec.localHandler === "general-help") {
    return {
      reply: "已加载 OpenClaw Logseq 命令帮助。",
      blocks: buildGeneralHelpBlocks()
    };
  }
  if (spec.localHandler === "stock-help") {
    return {
      reply: "已加载股票助手帮助。",
      blocks: buildStockHelpBlocks()
    };
  }
  return null;
}

async function sendCommand(spec: CommandSpec): Promise<void> {
  const settings = getSettings();
  const prepared = await buildMessage(spec);

  if (spec.requiresInput && !hasUsableInput(prepared, spec)) {
    logseq.UI.showMsg(spec.usage || `请在 /${spec.name} 后输入任务内容。`, "warning");
    return;
  }

  if (!hasRequiredAssets(prepared, spec)) {
    logseq.UI.showMsg(`/${spec.name} 需要当前块中包含 ${spec.requiredAssets?.join(" 或 ")} 资源。`, "warning");
    return;
  }

  const loading = await logseq.Editor.insertBlock(prepared.parentUuid, spec.statusText || "正在发送给 OpenClaw...", { sibling: false });
  if (!loading?.uuid) throw new Error("无法创建响应块。");

  try {
    const directResponse = localResponse(spec);
    if (directResponse) {
      await renderResponse(prepared.parentUuid, loading.uuid, directResponse);
      return;
    }

    const payload = await getBridgeClient().request<unknown>(
      "message",
      prepared.message,
      "openclaw",
      settings.targetOpenClawClientId || undefined
    );
    await renderResponse(prepared.parentUuid, loading.uuid, normalizeResponse(payload));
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

  for (const spec of COMMAND_SPECS) {
    await logseq.Editor.registerSlashCommand(spec.name, () => sendCommand(spec));
  }
  logseq.UI.showMsg("Logseq OpenClaw Channel 已加载", "success");
}

logseq.ready(main).catch((error: unknown) => {
  console.error(error);
  logseq.UI.showMsg(`插件加载失败：${error instanceof Error ? error.message : "未知错误"}`, "error");
});

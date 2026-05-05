import type { LogseqChannelMessage, LogseqChannelResponse } from "@logseq-openclaw-channel/shared";

function trimSlash(url: string): string {
  return url.replace(/\/+$/, "");
}

function buildAgentPrompt(input: LogseqChannelMessage): string {
  const parts = [
    `[Logseq Channel]`,
    `User: ${input.userId}`,
    `Workspace: ${input.workspaceId}`,
    `Conversation: ${input.conversationId}`,
    input.context.pageName ? `Page: ${input.context.pageName}` : "",
    input.context.blockUuid ? `Block: ${input.context.blockUuid}` : "",
    "",
    `[Message]`,
    input.message,
    input.context.selectedText ? `\n[Selected Text]\n${input.context.selectedText}` : "",
    input.context.pageContent ? `\n[Page Context]\n${input.context.pageContent}` : "",
    input.context.assets?.length
      ? `\n[Assets]\n${input.context.assets
          .map((asset, index) => `${index + 1}. ${asset.name || asset.path || asset.url || "asset"} ${asset.mimeType || ""}`)
          .join("\n")}`
      : "",
    "",
    `[Instruction]`,
    [
      "请以适合写回 Logseq 的 Markdown 回复。",
      "如果需要把内容写入长期记忆，请在回复中清楚标注“建议写入记忆”。",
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

function normalizeResponse(raw: unknown): LogseqChannelResponse {
  if (raw && typeof raw === "object") {
    const record = raw as Record<string, unknown>;
    if ("reply" in record || "blocks" in record || "assets" in record || "actions" in record) {
      return {
        reply: extractText(record.reply) || extractText(record.result) || "",
        blocks: Array.isArray(record.blocks) ? (record.blocks as LogseqChannelResponse["blocks"]) : undefined,
        assets: Array.isArray(record.assets) ? (record.assets as LogseqChannelResponse["assets"]) : undefined,
        actions: Array.isArray(record.actions) ? (record.actions as LogseqChannelResponse["actions"]) : undefined,
        raw
      };
    }
  }

  const reply = extractText(raw) || JSON.stringify(raw, null, 2);
  return { reply, raw };
}

async function postJson(url: string, body: unknown, headers: Record<string, string> = {}): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...headers
      },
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

export class OpenClawClient {
  private readonly baseUrl = trimSlash(process.env.OPENCLAW_BASE_URL || "http://127.0.0.1:5005");
  private readonly directMessageUrl = process.env.OPENCLAW_MESSAGE_URL?.trim();
  private readonly agentId = process.env.OPENCLAW_AGENT_ID || "1";
  private readonly thinking = process.env.OPENCLAW_THINKING || "medium";

  describe() {
    return {
      baseUrl: this.baseUrl,
      mode: this.directMessageUrl ? "direct" as const : "my-agent" as const
    };
  }

  async send(input: LogseqChannelMessage): Promise<LogseqChannelResponse> {
    if (this.directMessageUrl) {
      const raw = await postJson(this.directMessageUrl, input, this.authHeaders());
      return normalizeResponse(raw);
    }

    const thinking = input.thinking || (this.thinking as LogseqChannelMessage["thinking"]) || "medium";
    const prompt = buildAgentPrompt(input);
    const raw = input.mode === "deliberate"
      ? await postJson(`${this.baseUrl}/api/deliberate`, {
          topic: prompt,
          thinking
        }, this.authHeaders())
      : await postJson(`${this.baseUrl}/api/agent`, {
          agentId: input.agentId || this.agentId,
          message: prompt,
          thinking
        }, this.authHeaders());

    return normalizeResponse(raw);
  }

  private authHeaders(): Record<string, string> {
    const token = process.env.OPENCLAW_TOKEN || process.env.GATEWAY_TOKEN || "";
    return token ? { Authorization: `Bearer ${token}` } : {};
  }
}

export const openClawClient = new OpenClawClient();

export interface LogseqAsset {
  type?: "image" | "audio" | "video" | "file";
  name?: string;
  path?: string;
  url?: string;
  mimeType?: string;
}

export interface LogseqContext {
  graphName?: string;
  pageName?: string;
  blockUuid?: string;
  blockContent?: string;
  pageContent?: string;
  selectedText?: string;
  assets?: LogseqAsset[];
}

export interface LogseqResponseContract {
  version: "logseq-openclaw-response/v1";
  expected:
    | "markdown"
    | "logseq-blocks"
    | "mermaid"
    | "vegalite"
    | "diagram"
    | "image"
    | "audio"
    | "video"
    | "file"
    | "action";
  description: string;
  rules: string[];
  jsonShape: Record<string, unknown>;
}

export interface LogseqCommandMetadata {
  command: string;
  legacyCommand?: boolean;
  title?: string;
  task: string;
  category: string;
  providerHint?: string;
  instructions?: string[];
  outputContract: LogseqResponseContract;
}

export interface LogseqChannelMessage {
  channel: "logseq";
  userId: string;
  workspaceId: string;
  conversationId: string;
  message: string;
  mode?: "agent" | "deliberate";
  agentId?: string;
  thinking?: "low" | "medium" | "high" | "xhigh";
  intent?: "chat" | "page" | "save" | "task";
  context: LogseqContext;
  metadata?: LogseqCommandMetadata | Record<string, unknown>;
}

export interface LogseqBlock {
  content: string;
  children?: LogseqBlock[];
}

export interface OpenClawAsset {
  type: "image" | "audio" | "video" | "file";
  url?: string;
  path?: string;
  title?: string;
  mimeType?: string;
}

export type LogseqAction =
  | {
      type: "append_page";
      page: string;
      content: string;
    }
  | {
      type: "append_journal";
      content: string;
      page?: string;
    }
  | {
      type: "insert_block";
      content: string;
      parentBlockUuid?: string;
    }
  | {
      type: "insert_sibling";
      content: string;
      blockUuid?: string;
      before?: boolean;
    }
  | {
      type: "replace_block";
      content: string;
      blockUuid?: string;
    };

export interface LogseqChannelResponse {
  reply: string;
  blocks?: LogseqBlock[];
  assets?: OpenClawAsset[];
  actions?: LogseqAction[];
  raw?: unknown;
}

export interface GatewayHealth {
  ok: boolean;
  service: "logseq-openclaw-channel-gateway";
  bridgePath?: string;
  auth?: boolean;
  connections?: {
    logseqApps: number;
    openclawClients: number;
  };
  openclawBaseUrl?: string;
  mode?: "my-agent" | "direct" | "websocket-bridge";
}

export type BridgeClientType = "logseq-app" | "openclaw" | "gateway";

export type BridgeMessageType = "message" | "command" | "response" | "event" | "error";

export interface BridgeEnvelope<TPayload = unknown> {
  type: BridgeMessageType;
  id: string;
  timestamp: number;
  source: BridgeClientType;
  target?: BridgeClientType;
  clientId?: string;
  targetClientId?: string;
  payload: TPayload;
}

export interface BridgeRegisterPayload {
  clientId: string;
  clientType: BridgeClientType;
  workspaceId?: string;
  userId?: string;
  agentId?: string;
  capabilities?: string[];
}

export interface BridgeEventPayload {
  event: "connected" | "registered" | "heartbeat" | "peer_status";
  data?: Record<string, unknown>;
}

export interface BridgeErrorPayload {
  success: false;
  code: "E_CONN_FAILED" | "E_TIMEOUT" | "E_NOT_FOUND" | "E_PERMISSION" | "E_PARSE_ERROR";
  message: string;
  requestId?: string;
}

export type LogseqToolAction = "search" | "read" | "write" | "append" | "list_recent";

export interface LogseqToolCommandPayload {
  action: LogseqToolAction;
  query?: string;
  page?: string;
  title?: string;
  content?: string;
  limit?: number;
  agent?: string;
  blockUuid?: string;
}

export interface LogseqToolResponsePayload {
  success: boolean;
  action?: LogseqToolAction;
  page?: string;
  path?: string;
  content?: string;
  results?: Array<Record<string, unknown>>;
  error?: string;
}

import { Router, type Request, type Response, type NextFunction } from "express";
import type { LogseqChannelMessage } from "@logseq-openclaw-channel/shared";
import { openClawClient } from "../services/openclaw-client.js";

function auth(req: Request, res: Response, next: NextFunction): void {
  const expected = process.env.LOGSEQ_CHANNEL_TOKEN;
  if (!expected) {
    next();
    return;
  }

  const header = req.get("Authorization") || "";
  const token = header.startsWith("Bearer ") ? header.slice("Bearer ".length).trim() : "";
  if (token !== expected) {
    res.status(401).json({ ok: false, error: "Unauthorized" });
    return;
  }

  next();
}

function validateMessage(body: unknown): LogseqChannelMessage {
  if (!body || typeof body !== "object") {
    throw new Error("Request body must be an object");
  }
  const input = body as Partial<LogseqChannelMessage>;
  if (input.channel !== "logseq") {
    throw new Error("channel must be 'logseq'");
  }
  if (!input.userId) {
    throw new Error("userId is required");
  }
  if (!input.workspaceId) {
    throw new Error("workspaceId is required");
  }
  if (!input.conversationId) {
    throw new Error("conversationId is required");
  }
  if (!input.message && !input.context?.pageContent) {
    throw new Error("message or context.pageContent is required");
  }
  return input as LogseqChannelMessage;
}

export const logseqRouter = Router();

logseqRouter.use(auth);

logseqRouter.get("/health", (_req, res) => {
  const openclaw = openClawClient.describe();
  res.json({
    ok: true,
    service: "logseq-openclaw-channel-gateway",
    openclawBaseUrl: openclaw.baseUrl,
    mode: openclaw.mode,
    auth: Boolean(process.env.LOGSEQ_CHANNEL_TOKEN)
  });
});

logseqRouter.post("/message", async (req, res) => {
  try {
    const message = validateMessage(req.body);
    const response = await openClawClient.send(message);
    res.json(response);
  } catch (error) {
    res.status(500).json({
      ok: false,
      error: error instanceof Error ? error.message : "Failed to process Logseq message"
    });
  }
});

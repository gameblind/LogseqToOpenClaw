import "dotenv/config";
import express from "express";
import cors from "cors";
import { createServer } from "node:http";
import { BridgeHub } from "./services/bridge-hub.js";

const app = express();
const port = Number(process.env.PORT || 8791);
const host = process.env.HOST || "0.0.0.0";
const server = createServer(app);
const bridgeHub = new BridgeHub(server);

app.use(cors({ origin: true, credentials: true }));
app.use(express.json({ limit: process.env.REQUEST_LIMIT || "20mb" }));

app.get("/", (_req, res) => {
  res.json({
    service: "logseq-openclaw-channel-gateway",
    endpoints: ["/logseq/health", "WS /logseq-bridge", "POST /register"],
    bridge: bridgeHub.getSummary()
  });
});

app.get("/logseq/health", (_req, res) => {
  res.json({
    ok: true,
    service: "logseq-openclaw-channel-gateway",
    mode: "websocket-bridge",
    ...bridgeHub.getSummary()
  });
});

app.post("/register", (req, res) => {
  res.json({
    ok: true,
    note: "WebSocket clients register with query params on /logseq-bridge",
    received: req.body ?? null
  });
});

app.post("/logseq/message", (_req, res) => {
  res.status(410).json({
    ok: false,
    error: "HTTP OpenClaw relay has been replaced by WS /logseq-bridge"
  });
});

app.use((req, res) => {
  res.status(404).json({ ok: false, error: `Route not found: ${req.method} ${req.path}` });
});

server.listen(port, host, () => {
  console.log(`Logseq OpenClaw Channel Gateway listening on http://${host}:${port}`);
  console.log(`WebSocket bridge listening on ws://${host}:${port}/logseq-bridge`);
});

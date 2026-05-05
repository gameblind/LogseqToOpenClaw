# Logseq Bridge Protocol

## WebSocket

```text
ws://<NAS>:8791/logseq-bridge
wss://<domain>/logseq-bridge
```

客户端通过 query 注册：

```text
?client_type=logseq-app|openclaw&client_id=<id>&token=<token>
```

## Envelope

```json
{
  "type": "message",
  "id": "uuid-or-request-id",
  "timestamp": 1714912800000,
  "source": "logseq-app",
  "target": "openclaw",
  "clientId": "logseq-app-main",
  "targetClientId": "openclaw-local",
  "payload": {}
}
```

`type`:

```text
message   双向聊天/Agent 对话
command   OpenClaw -> Logseq 的工具命令
response  请求响应，id 与请求一致
event     注册、心跳、状态
error     网关错误
```

## Logseq -> OpenClaw Message

```json
{
  "type": "message",
  "id": "req-001",
  "source": "logseq-app",
  "target": "openclaw",
  "payload": {
    "channel": "logseq",
    "userId": "wangchong",
    "workspaceId": "second-brain",
    "conversationId": "graph/page/block",
    "message": "帮我总结这页",
    "mode": "agent",
    "agentId": "1",
    "thinking": "medium",
    "intent": "chat",
    "context": {
      "graphName": "SecondBrain",
      "pageName": "AI Agent",
      "blockUuid": "xxx",
      "pageContent": "..."
    }
  }
}
```

## OpenClaw -> Logseq Response

```json
{
  "type": "response",
  "id": "req-001",
  "source": "openclaw",
  "target": "logseq-app",
  "payload": {
    "success": true,
    "reply": "总结如下...",
    "blocks": [
      {
        "content": "核心观点",
        "children": [
          { "content": "子观点" }
        ]
      }
    ],
    "assets": [
      {
        "type": "image",
        "url": "https://example.com/image.png",
        "title": "生成图"
      }
    ],
    "actions": [
      {
        "type": "append_page",
        "page": "OpenClaw Memory",
        "content": "长期记忆内容"
      }
    ]
  }
}
```

## Logseq Tools

### search

```json
{
  "type": "command",
  "id": "req-search-1",
  "source": "openclaw",
  "target": "logseq-app",
  "payload": {
    "action": "search",
    "query": "AI 工具",
    "limit": 10
  }
}
```

### read

```json
{
  "type": "command",
  "id": "req-read-1",
  "source": "openclaw",
  "target": "logseq-app",
  "payload": {
    "action": "read",
    "page": "AI工具清单"
  }
}
```

### write

```json
{
  "type": "command",
  "id": "req-write-1",
  "source": "openclaw",
  "target": "logseq-app",
  "payload": {
    "action": "write",
    "title": "测试笔记",
    "content": "# 测试\n\n内容..."
  }
}
```

### append

```json
{
  "type": "command",
  "id": "req-append-1",
  "source": "openclaw",
  "target": "logseq-app",
  "payload": {
    "action": "append",
    "page": "OpenClaw Memory",
    "content": "追加内容"
  }
}
```

### list_recent

```json
{
  "type": "command",
  "id": "req-recent-1",
  "source": "openclaw",
  "target": "logseq-app",
  "payload": {
    "action": "list_recent",
    "limit": 10
  }
}
```

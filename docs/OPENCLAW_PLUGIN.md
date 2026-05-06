# OpenClaw Logseq Channel

This is the distributable Logseq channel plugin for OpenClaw.

It is an OpenClaw channel plugin, not a skill. The manifest declares
`channels: ["logseq"]`, and the package metadata declares `openclaw.channel.id = "logseq"`.

Install the packaged directory into the OpenClaw machine, for example:

```text
~/.openclaw/extensions/logseq
```

Then configure OpenClaw:

```json
{
  "plugins": {
    "load": {
      "paths": ["~/.openclaw/extensions/logseq"]
    },
    "entries": {
      "logseq": {
        "enabled": true
      }
    }
  },
  "channels": {
    "logseq": {
      "enabled": true,
      "gatewayUrl": "ws://100.114.36.71:8791/logseq-bridge",
      "token": "test-token",
      "clientId": "openclaw-main",
      "requestTimeoutMs": 180000
    }
  }
}
```

The plugin registers the `logseq` channel and these tools:

- `logseq_search`
- `logseq_read`
- `logseq_write`
- `logseq_append`
- `logseq_list_recent`

Runtime requirements:

- Node.js 22+ with global WebSocket support.

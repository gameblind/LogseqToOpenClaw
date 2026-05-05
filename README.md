# Logseq OpenClaw Channel

把 Logseq 变成 OpenClaw 的 channel 和共享记忆界面。

核心变化：OpenClaw 不需要暴露公网地址。Logseq 插件和 OpenClaw 端都主动连接 NAS 网关，NAS 只做 WebSocket 路由。

## 架构

```text
Logseq App 插件
  <-> ws(s)://NAS/logseq-bridge
  <-> OpenClaw bridge client / OpenClaw logseq extension
  <-> OpenClaw 本机能力
```

## 项目结构

```text
LogseqOpenClawChannel/
├── apps/
│   ├── gateway/                  # NAS WebSocket bridge
│   ├── logseq-plugin/            # Logseq 插件
│   ├── openclaw-channel-plugin/   # OpenClaw 正式 channel 插件源码
│   └── openclaw-bridge-client/   # 跑在 OpenClaw 同机的 sidecar
├── packages/shared/              # 共享协议类型
└── docs/
```

OpenClaw channel 插件源码在 `apps/openclaw-channel-plugin`，构建后的可安装目录会生成到 `dist/openclaw-logseq-plugin`。

## 快速开始

```bash
cd /Users/wangchong/DEV/LogseqOpenClawChannel
npm install
npm run build
```

只构建 OpenClaw channel 插件：

```bash
npm run build:openclaw-plugin
```

启动 NAS bridge：

```bash
BRIDGE_TOKEN=test-token npm run start:gateway
```

健康检查：

```bash
curl http://localhost:8791/logseq/health
```

启动 OpenClaw sidecar：

```bash
LOGSEQ_BRIDGE_URL=ws://127.0.0.1:8791/logseq-bridge \
LOGSEQ_BRIDGE_TOKEN=test-token \
OPENCLAW_BASE_URL=http://127.0.0.1:5005 \
OPENCLAW_AGENT_ID=1 \
npm run start:openclaw
```

## Logseq 插件

加载插件目录：

```text
/Users/wangchong/DEV/LogseqOpenClawChannel/apps/logseq-plugin
```

插件设置：

```text
Bridge WebSocket URL: ws://localhost:8791/logseq-bridge
Access Token: test-token
Logseq Client ID: logseq-app-main
User ID: wangchong
Workspace ID: second-brain
Default Agent ID: 1
```

可用命令：

```text
/oc              当前块发送给 OpenClaw
/ai              当前块 + 当前页面上下文发送给 OpenClaw
/oc-page         当前页面发送给 OpenClaw
/oc-save         让 OpenClaw 整理成可写入记忆的内容
/oc-deliberate   多 Agent 协商模式
```

## Logseq 工具

OpenClaw 可以通过 bridge 调用 Logseq：

```text
logseq_search       搜索标题/内容
logseq_read         读取页面
logseq_write        创建/写入页面
logseq_append       追加内容
logseq_list_recent  最近更新页面
```

Sidecar 也暴露了本地工具 HTTP 入口，便于本机 OpenClaw 调用：

```bash
curl -X POST http://127.0.0.1:8792/tools/search \
  -H "Content-Type: application/json" \
  -d '{"query":"AI 工具","limit":5}'
```

## OpenClaw Channel 插件

源码：

```text
/Users/wangchong/DEV/LogseqOpenClawChannel/apps/openclaw-channel-plugin
```

构建后的安装目录：

```text
/Users/wangchong/DEV/LogseqOpenClawChannel/dist/openclaw-logseq-plugin
```

这个插件会调用 `api.registerChannel({ plugin })` 注册 `logseq` channel，和 Feishu/Slack/Telegram 那些渠道插件是同一类东西。同时它还注册 Logseq 笔记工具。

配置示例：

```json
{
  "plugins": {
    "entries": {
      "logseq": {
        "enabled": true,
        "config": {
          "gatewayUrl": "ws://NAS_IP:8791/logseq-bridge",
          "token": "强随机token",
          "clientId": "openclaw-main",
          "openClawBaseUrl": "http://127.0.0.1:5005",
          "agentId": "1"
        }
      }
    }
  },
  "agents": {
    "list": [
      {
        "id": "main",
        "tools": {
          "allow": [
            "logseq_search",
            "logseq_read",
            "logseq_write",
            "logseq_append",
            "logseq_list_recent"
          ]
        }
      }
    ]
  }
}
```

## 当前可测状态

- Gateway WebSocket 注册和路由已测通。
- OpenClaw sidecar 已能连接 gateway。
- Logseq 插件已改为 WebSocket bridge 客户端。
- OpenClaw `extensions/logseq` 已升级为正式 `registerChannel` channel 插件。
- 如果 OpenClaw 本机 `5005` 未运行，Logseq 会收到清晰错误；这表示 Logseq -> NAS -> OpenClaw sidecar 链路已经通，只差本机 OpenClaw。

# NAS / Tailscale 部署

当前三台机器：

```text
OpenClaw: 100.100.237.22
NAS:      100.114.36.71
MacBook:  100.66.84.13
```

推荐长期方案：Gateway 跑在 NAS 上，只通过 Tailscale 暴露给自己的设备。

```text
Logseq 插件  ─┐
              ├─ ws://100.114.36.71:8791/logseq-bridge ─ Gateway on NAS
OpenClaw 插件 ─┘
```

OpenClaw 自己的本地端口不需要暴露，OpenClaw channel 只需要主动连 NAS Gateway。

## 方案 0：Docker Compose 跑在 NAS 上

如果你习惯从本机一键发布到 NAS，可以先配置：

```bash
cp deploy/.env.example deploy/.env
```

当前测试可以用：

```text
NAS_USER=admin
NAS_HOST=100.114.36.71
NAS_REMOTE_PATH=/volume1/docker/LogseqOpenClawChannel
BRIDGE_TOKEN=test-token
```

然后在 macOS 上双击运行：

```text
deploy/deploy.command
```

或者在单独终端运行：

```bash
bash deploy/deploy.sh
```

脚本会打包当前项目、上传到 NAS、在 NAS 上构建 Docker 镜像，并重启 `logseq-openclaw-gateway` 容器。

在 NAS 上放置项目目录，例如：

```bash
/volume1/docker/LogseqOpenClawChannel
```

进入目录后创建 `.env`：

```bash
BRIDGE_TOKEN=换成一个强随机token
```

启动 Gateway：

```bash
docker compose -f docker-compose.gateway.yml up -d --build
```

查看日志：

```bash
docker logs -f logseq-openclaw-gateway
```

测试健康检查：

```bash
curl http://100.114.36.71:8791/logseq/health
```

正常会看到：

```json
{
  "ok": true,
  "connections": {
    "logseqApps": 0,
    "openclawClients": 0
  }
}
```

Logseq 插件填写：

```text
Bridge WebSocket URL: ws://100.114.36.71:8791/logseq-bridge
Access Token: .env 里的 BRIDGE_TOKEN
```

OpenClaw Logseq channel 填写：

```json
{
  "channels": {
    "logseq": {
      "enabled": true,
      "gatewayUrl": "ws://100.114.36.71:8791/logseq-bridge",
      "token": ".env 里的 BRIDGE_TOKEN",
      "clientId": "openclaw-main"
    }
  }
}
```

## 方案 A：NAS 公网域名反代

可以使用 NAS 的 HTTPS 公网域名，但 Logseq/OpenClaw 里的 WebSocket 地址要写 `wss://`：

```text
https://ai.example.com              普通 HTTP 页面/API
wss://ai.example.com/logseq-bridge  WebSocket bridge
```

```text
wss://ai.example.com/logseq-bridge
  -> NAS reverse proxy
  -> http://192.168.1.50:8791/logseq-bridge
```

Gateway 跑在 NAS 或局域网任意机器上：

```bash
cd /opt/LogseqOpenClawChannel
BRIDGE_TOKEN=强随机token npm run start:gateway
```

OpenClaw sidecar 跑在 OpenClaw 同一台服务器上：

```bash
LOGSEQ_BRIDGE_URL=wss://ai.example.com/logseq-bridge \
LOGSEQ_BRIDGE_TOKEN=强随机token \
OPENCLAW_BASE_URL=http://127.0.0.1:5005 \
npm run start:openclaw
```

Nginx 反代 WebSocket：

```nginx
location /logseq-bridge {
  proxy_pass http://192.168.1.50:8791/logseq-bridge;
  proxy_http_version 1.1;
  proxy_set_header Upgrade $http_upgrade;
  proxy_set_header Connection "upgrade";
  proxy_set_header Host $host;
  proxy_set_header X-Real-IP $remote_addr;
  proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
  proxy_set_header X-Forwarded-Proto $scheme;
}

location /logseq/ {
  proxy_pass http://192.168.1.50:8791/logseq/;
}
```

Logseq 插件填写：

```text
Bridge WebSocket URL: wss://ai.example.com/logseq-bridge
Access Token: 强随机token
```

## 方案 B：Tailscale

```text
Logseq 笔记本
  -> ws://100.x.x.x:8791/logseq-bridge
  -> Gateway

OpenClaw 服务器
  -> ws://100.x.x.x:8791/logseq-bridge
  -> Gateway
```

Logseq 插件填写：

```text
Bridge WebSocket URL: ws://100.x.x.x:8791/logseq-bridge
Access Token: 强随机token
```

OpenClaw sidecar：

```bash
LOGSEQ_BRIDGE_URL=ws://100.x.x.x:8791/logseq-bridge \
LOGSEQ_BRIDGE_TOKEN=强随机token \
OPENCLAW_BASE_URL=http://127.0.0.1:5005 \
npm run start:openclaw
```

## 安全建议

- 必须设置 `BRIDGE_TOKEN`。
- 公网域名必须走 `wss://`。
- NAS 只暴露 `/logseq-bridge` 和可选 `/logseq/health`。
- 不要把 OpenClaw 内部端口直接暴露公网。
- 多设备时给每个 Logseq 设置不同 `Logseq Client ID`。

## systemd：Gateway

```ini
[Unit]
Description=Logseq OpenClaw Bridge Gateway
After=network.target

[Service]
Type=simple
WorkingDirectory=/opt/LogseqOpenClawChannel
Environment=PORT=8791
Environment=HOST=0.0.0.0
Environment=BRIDGE_TOKEN=change-me
ExecStart=/usr/bin/npm run start:gateway
Restart=always
RestartSec=3

[Install]
WantedBy=default.target
```

## systemd：OpenClaw Sidecar

```ini
[Unit]
Description=OpenClaw Logseq Bridge Client
After=network.target

[Service]
Type=simple
WorkingDirectory=/opt/LogseqOpenClawChannel
Environment=LOGSEQ_BRIDGE_URL=wss://ai.example.com/logseq-bridge
Environment=LOGSEQ_BRIDGE_TOKEN=change-me
Environment=OPENCLAW_BASE_URL=http://127.0.0.1:5005
Environment=OPENCLAW_AGENT_ID=1
ExecStart=/usr/bin/npm run start:openclaw
Restart=always
RestartSec=3

[Install]
WantedBy=default.target
```

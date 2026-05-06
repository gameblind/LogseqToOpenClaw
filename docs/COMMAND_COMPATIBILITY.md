# 旧 Logseq AI 插件命令迁移

这个项目保留旧插件的 slash command 入口，但不再在 Logseq 插件里直连各个 AI 服务。Logseq 插件只负责采集当前块、页面、附件路径和命令意图，然后通过 Bridge 发给 OpenClaw，由 OpenClaw 智能体选择工具完成任务。

## 命令覆盖

已注册旧插件入口：

- 对话/智能体：`ai`、`ai-think`、`aliai`、`ai-tools`、`qwen`、`aihey`
- 笔记/知识库：`ai-block`、`ai-summary`、`ai-graph`、`aiask`、`ai-format`、`ai-format-block`
- 视觉/文件：`ai-cv`、`ai-cv-mermaid`、`ai-vl`、`ai-vl-experts`、`ai-file`
- 图表：`ai-mermaid`、`ai-chart`、`ai-diagram`
- 图片：`ai-image`、`ai-imgedit`、`ai-image-comfyui`、`auto_generate_image`
- 音频/音乐：`recordvoice`、`ai-tts`、`ai-index-tts`、`ai-index-tts-clone`、`ai-qwen-tts`、`ai-local-tts`、`ai-music`
- 视频：`ai-qwen-t2v`、`ai-sora-t2v`、`ai-qwen-i2v`、`ai-qwen-query-task`
- 搜索/股票：`web-search`、`ai-stock`、`ai-stock-llm`、`ai-stock-llm-help`
- RAG/Halo：`rag-index-status`、`rag-index-build`、`halo-export-md`、`halo-publish`
- 新入口：`oc`、`oc-page`、`oc-save`、`oc-deliberate`

## OpenClaw 返回约定

普通对话可以直接返回 Markdown。复杂任务建议返回一个 JSON 对象，Logseq 插件会自动解析：

```json
{
  "success": true,
  "reply": "简短说明",
  "blocks": [
    {
      "content": "Logseq 子块",
      "children": [{ "content": "子块" }]
    }
  ],
  "assets": [
    {
      "type": "image",
      "url": "https://example.com/result.png",
      "title": "生成图片"
    }
  ],
  "actions": [
    {
      "type": "append_page",
      "page": "OpenClaw Memory",
      "content": "要写入的内容"
    }
  ]
}
```

支持的 `assets.type`：`image`、`audio`、`video`、`file`。

支持的 `actions.type`：`insert_block`、`insert_sibling`、`replace_block`、`append_page`、`append_journal`。

## 图表约定

Mermaid：

```json
{
  "reply": "已生成 Mermaid 图表",
  "blocks": [
    {
      "content": "{{renderer code_diagram,mermaid}}",
      "children": [
        { "content": "```mermaid\ngraph TD\nA-->B\n```" }
      ]
    }
  ]
}
```

Vega-Lite：

```json
{
  "reply": "已生成图表",
  "blocks": [
    {
      "content": "{{renderer code_diagram,vegalite}}",
      "children": [
        { "content": "```json\n{\"mark\":\"bar\",\"encoding\":{}}\n```" }
      ]
    }
  ]
}
```

## 注意

Logseq 本地附件路径可能只有 Logseq 客户端能访问。OpenClaw 如果跑在服务器上，视觉分析、图片编辑、图生视频等任务最好使用公网 URL、Tailscale 可访问 URL，或者通过其他 OpenClaw channel 上传文件。

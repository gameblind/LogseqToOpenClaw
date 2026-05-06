import type {
  LogseqAsset,
  LogseqChannelMessage,
  LogseqCommandMetadata,
  LogseqResponseContract
} from "@logseq-openclaw-channel/shared";

type Intent = NonNullable<LogseqChannelMessage["intent"]>;
type Mode = NonNullable<LogseqChannelMessage["mode"]>;
type AssetType = NonNullable<LogseqAsset["type"]>;
type ExpectedOutput = LogseqResponseContract["expected"];

export interface CommandSpec {
  name: string;
  title: string;
  task: string;
  category: string;
  intent?: Intent;
  mode?: Mode;
  includePage?: boolean;
  includeBlock?: boolean;
  requiresInput?: boolean;
  requiredAssets?: AssetType[];
  providerHint?: string;
  expected: ExpectedOutput;
  statusText?: string;
  usage?: string;
  instructions?: string[];
  legacyCommand?: boolean;
  localHandler?: "general-help" | "stock-help";
}

const COMMON_CONTRACT_RULES = [
  "简单问答可以直接返回 Markdown 文本。",
  "如果结果包含多个 Logseq 子块、媒体、写笔记动作或图表，请优先只返回一个 JSON 对象，不要包在代码块里。",
  "JSON 对象字段：success、reply、blocks、assets、actions、metadata。success 默认 true。",
  "blocks 使用 {\"content\":\"...\",\"children\":[...]}，适合插入到当前响应块下面。",
  "assets 使用 {\"type\":\"image|audio|video|file\",\"url\":\"...\",\"title\":\"...\"}，url 必须是 Logseq 客户端能访问的地址。",
  "actions 只在需要直接写入笔记时使用：append_page、append_journal、insert_block、insert_sibling、replace_block。",
  "不要把解释性前后缀放在 JSON 外面；如果不能完成，请返回 {\"success\":false,\"reply\":\"原因\"}。"
];

const EXPECTED_RULES: Record<ExpectedOutput, string[]> = {
  markdown: ["返回适合 Logseq 块阅读的 Markdown，避免过深标题和复杂嵌套。"],
  "logseq-blocks": ["优先用 blocks 表达层级结构；每个块内容保持短而清晰。"],
  mermaid: [
    "返回 Mermaid 图表时，使用 blocks：父块 content 为 {{renderer code_diagram,mermaid}}，子块 content 为 ```mermaid 代码块。"
  ],
  vegalite: [
    "返回 Vega-Lite 图表时，使用 blocks：父块 content 为 {{renderer code_diagram,vegalite}}，子块 content 为 ```json 代码块。"
  ],
  diagram: [
    "根据任务选择 mermaid、vegalite、tex、bpmn 或 erd；用 {{renderer code_diagram,<language>}} 加代码块。"
  ],
  image: ["生成或编辑图片后，把图片地址放入 assets，type 必须是 image。reply 只放简短说明。"],
  audio: ["生成语音或音乐后，把音频地址放入 assets，type 必须是 audio。reply 说明模型、标题或参数。"],
  video: ["生成视频或任务后，把视频地址放入 assets，type 必须是 video；若是异步任务，reply 写清任务 ID 和查询方式。"],
  file: ["文件分析结果返回 Markdown 或 blocks；如果产生文件下载地址，放入 assets，type 为 file。"],
  action: ["如果需要写入、追加、替换 Logseq 内容，优先返回 actions，并在 reply 简短说明。"]
};

const JSON_SHAPE = {
  success: true,
  reply: "给用户看的简短 Markdown 文本",
  blocks: [
    {
      content: "Logseq 子块内容",
      children: [{ content: "可选子块" }]
    }
  ],
  assets: [
    {
      type: "image|audio|video|file",
      url: "https://...",
      title: "可选标题",
      mimeType: "可选 MIME"
    }
  ],
  actions: [
    {
      type: "insert_block|insert_sibling|replace_block|append_page|append_journal",
      content: "要写入 Logseq 的内容",
      page: "append_page 可选页面名"
    }
  ],
  metadata: {
    task: "命令任务名",
    provider: "OpenClaw 或具体工具"
  }
};

function responseContract(expected: ExpectedOutput, description: string): LogseqResponseContract {
  return {
    version: "logseq-openclaw-response/v1",
    expected,
    description,
    rules: [...COMMON_CONTRACT_RULES, ...EXPECTED_RULES[expected]],
    jsonShape: JSON_SHAPE
  };
}

export function buildCommandMetadata(spec: CommandSpec): LogseqCommandMetadata {
  return {
    command: spec.name,
    legacyCommand: spec.legacyCommand,
    title: spec.title,
    task: spec.task,
    category: spec.category,
    providerHint: spec.providerHint,
    instructions: spec.instructions,
    outputContract: responseContract(spec.expected, spec.title)
  };
}

function command(spec: CommandSpec): CommandSpec {
  return {
    intent: "task",
    statusText: `正在执行 /${spec.name}...`,
    ...spec
  };
}

export const COMMAND_SPECS: CommandSpec[] = [
  command({
    name: "oc",
    title: "OpenClaw 对话",
    task: "agent.chat",
    category: "chat",
    intent: "chat",
    expected: "markdown",
    statusText: "正在发送给 OpenClaw..."
  }),
  command({
    name: "ai",
    title: "AI 对话",
    task: "agent.chat_with_page_context",
    category: "chat",
    intent: "chat",
    includePage: true,
    expected: "logseq-blocks",
    legacyCommand: true,
    instructions: ["基于当前问题和页面上下文回答，输出适合直接放进 Logseq 的结构化内容。"]
  }),
  command({
    name: "oc-page",
    title: "页面分析",
    task: "note.analyze_page",
    category: "note",
    intent: "page",
    includePage: true,
    expected: "logseq-blocks"
  }),
  command({
    name: "oc-save",
    title: "保存到知识库",
    task: "memory.save_to_logseq",
    category: "memory",
    intent: "save",
    includePage: true,
    expected: "action",
    instructions: ["提取值得长期保存的知识点；需要写入页面时返回 actions。"]
  }),
  command({
    name: "oc-deliberate",
    title: "深度思考",
    task: "agent.deliberate",
    category: "chat",
    intent: "chat",
    includePage: true,
    mode: "deliberate",
    expected: "logseq-blocks"
  }),
  command({
    name: "ai-block",
    title: "总结当前块和子块",
    task: "note.summarize_block",
    category: "note",
    includeBlock: true,
    expected: "logseq-blocks",
    legacyCommand: true
  }),
  command({
    name: "ai-think",
    title: "智能路由思考",
    task: "agent.smart_route",
    category: "agent",
    includePage: true,
    includeBlock: true,
    mode: "deliberate",
    expected: "logseq-blocks",
    legacyCommand: true,
    instructions: ["判断用户真实意图，必要时调用工具，最后给出可执行结论。"]
  }),
  command({
    name: "aliai",
    title: "阿里云模型对话",
    task: "agent.aliyun_chat",
    category: "chat",
    providerHint: "aliyun",
    expected: "markdown",
    legacyCommand: true
  }),
  command({
    name: "ai-tools",
    title: "工具调用智能体",
    task: "agent.function_calling",
    category: "agent",
    includePage: true,
    expected: "logseq-blocks",
    legacyCommand: true,
    instructions: ["优先使用 OpenClaw 可用工具完成任务，并总结调用过程和结果。"]
  }),
  command({
    name: "qwen",
    title: "Qwen 多模态智能体",
    task: "agent.qwen_multimodal",
    category: "vision",
    includePage: true,
    providerHint: "qwen",
    expected: "logseq-blocks",
    legacyCommand: true
  }),
  command({
    name: "aihey",
    title: "页面上下文助手",
    task: "agent.page_assistant",
    category: "chat",
    includePage: true,
    expected: "logseq-blocks",
    legacyCommand: true
  }),
  command({
    name: "recordvoice",
    title: "录音/语音输入",
    task: "audio.record_or_process",
    category: "audio",
    expected: "audio",
    legacyCommand: true,
    instructions: ["如果当前环境不能直接访问麦克风，请提示用户附加音频文件或通过 OpenClaw 其他 channel 上传。"]
  }),
  command({
    name: "ai-summary",
    title: "总结当前页面",
    task: "note.summarize_page",
    category: "note",
    includePage: true,
    expected: "logseq-blocks",
    legacyCommand: true
  }),
  command({
    name: "ai-graph",
    title: "基于双链和标签回答",
    task: "note.graph_context_qa",
    category: "note",
    includePage: true,
    requiresInput: true,
    expected: "logseq-blocks",
    usage: "请在 /ai-graph 后输入问题。"
  }),
  command({
    name: "ai-cv",
    title: "图片 OCR/视觉分析",
    task: "vision.ocr",
    category: "vision",
    requiredAssets: ["image"],
    expected: "logseq-blocks",
    legacyCommand: true
  }),
  command({
    name: "ai-cv-mermaid",
    title: "图片转 Mermaid",
    task: "vision.ocr_to_mermaid",
    category: "diagram",
    requiredAssets: ["image"],
    expected: "mermaid",
    legacyCommand: true
  }),
  command({
    name: "ai-vl",
    title: "多模态视觉分析",
    task: "vision.analyze_multimodal",
    category: "vision",
    includeBlock: true,
    expected: "logseq-blocks",
    legacyCommand: true
  }),
  command({
    name: "ai-vl-experts",
    title: "视觉专家列表",
    task: "vision.list_experts",
    category: "vision",
    expected: "logseq-blocks",
    legacyCommand: true
  }),
  command({
    name: "ai-mermaid",
    title: "文本生成 Mermaid",
    task: "diagram.mermaid_from_text",
    category: "diagram",
    requiresInput: true,
    expected: "mermaid",
    legacyCommand: true,
    usage: "请在 /ai-mermaid 后输入图表描述。"
  }),
  command({
    name: "ai-file",
    title: "文件分析",
    task: "file.analyze",
    category: "file",
    requiredAssets: ["file", "image", "audio", "video"],
    expected: "file",
    legacyCommand: true
  }),
  command({
    name: "ai-image",
    title: "图片生成",
    task: "image.generate",
    category: "image",
    requiresInput: true,
    expected: "image",
    legacyCommand: true,
    usage: "请在 /ai-image 后输入生图提示词。",
    instructions: ["如果当前块包含图片，可按图生图理解；生成后必须把图片 URL 放入 assets。"]
  }),
  command({
    name: "ai-imgedit",
    title: "图片编辑",
    task: "image.edit",
    category: "image",
    requiresInput: true,
    requiredAssets: ["image"],
    expected: "image",
    legacyCommand: true,
    usage: "请在 /ai-imgedit 后输入编辑提示词，并在块里放入要编辑的图片。"
  }),
  command({
    name: "ai-image-comfyui",
    title: "ComfyUI 图片生成",
    task: "image.generate_comfyui",
    category: "image",
    providerHint: "comfyui",
    requiresInput: true,
    expected: "image",
    legacyCommand: true,
    usage: "请在 /ai-image-comfyui 后输入生图提示词。"
  }),
  command({
    name: "ai-tts",
    title: "文本转语音",
    task: "audio.tts",
    category: "audio",
    requiresInput: true,
    expected: "audio",
    legacyCommand: true
  }),
  command({
    name: "ai-index-tts",
    title: "IndexTTS 文本转语音",
    task: "audio.index_tts",
    category: "audio",
    providerHint: "indextts",
    requiresInput: true,
    expected: "audio",
    legacyCommand: true
  }),
  command({
    name: "ai-index-tts-clone",
    title: "IndexTTS 音色克隆",
    task: "audio.index_tts_clone",
    category: "audio",
    providerHint: "indextts",
    requiresInput: true,
    expected: "audio",
    legacyCommand: true
  }),
  command({
    name: "ai-qwen-tts",
    title: "Qwen TTS",
    task: "audio.qwen_tts",
    category: "audio",
    providerHint: "qwen",
    requiresInput: true,
    expected: "audio",
    legacyCommand: true
  }),
  command({
    name: "ai-local-tts",
    title: "本地参考音色 TTS",
    task: "audio.local_reference_tts",
    category: "audio",
    requiresInput: true,
    expected: "audio",
    legacyCommand: true
  }),
  command({
    name: "ai-qwen-t2v",
    title: "Qwen 文生视频",
    task: "video.qwen_text_to_video",
    category: "video",
    providerHint: "qwen",
    requiresInput: true,
    expected: "video",
    legacyCommand: true
  }),
  command({
    name: "ai-sora-t2v",
    title: "Sora 文生视频",
    task: "video.sora_text_to_video",
    category: "video",
    providerHint: "sora",
    requiresInput: true,
    expected: "video",
    legacyCommand: true
  }),
  command({
    name: "ai-music",
    title: "音乐生成",
    task: "audio.music_generation",
    category: "audio",
    requiresInput: true,
    expected: "audio",
    legacyCommand: true
  }),
  command({
    name: "ai-qwen-i2v",
    title: "Qwen 图生视频",
    task: "video.qwen_image_to_video",
    category: "video",
    providerHint: "qwen",
    requiresInput: true,
    requiredAssets: ["image"],
    expected: "video",
    legacyCommand: true
  }),
  command({
    name: "ai-qwen-query-task",
    title: "查询 Qwen 媒体任务",
    task: "media.query_task",
    category: "video",
    requiresInput: true,
    expected: "markdown",
    legacyCommand: true
  }),
  command({
    name: "auto_generate_image",
    title: "简化图片生成",
    task: "image.generate_simple",
    category: "image",
    requiresInput: true,
    expected: "image",
    legacyCommand: true
  }),
  command({
    name: "ai-check",
    title: "错别字和文本检查",
    task: "text.spellcheck",
    category: "text",
    includeBlock: true,
    requiresInput: true,
    expected: "logseq-blocks",
    legacyCommand: true
  }),
  command({
    name: "aiask",
    title: "基于当前页面问答",
    task: "note.page_qa",
    category: "note",
    includePage: true,
    requiresInput: true,
    expected: "logseq-blocks",
    legacyCommand: true
  }),
  command({
    name: "ai-help",
    title: "AI 命令帮助",
    task: "help.commands",
    category: "help",
    expected: "logseq-blocks",
    legacyCommand: true,
    localHandler: "general-help"
  }),
  command({
    name: "web-search",
    title: "网络搜索",
    task: "research.web_search",
    category: "research",
    requiresInput: true,
    expected: "logseq-blocks",
    legacyCommand: true
  }),
  command({
    name: "ai-stock",
    title: "股票查询",
    task: "finance.stock_query",
    category: "finance",
    requiresInput: true,
    expected: "logseq-blocks",
    legacyCommand: true
  }),
  command({
    name: "ai-stock-llm",
    title: "LLM 股票助手",
    task: "finance.stock_agent",
    category: "finance",
    requiresInput: true,
    expected: "logseq-blocks",
    legacyCommand: true
  }),
  command({
    name: "ai-stock-llm-help",
    title: "股票助手帮助",
    task: "help.stock",
    category: "help",
    expected: "logseq-blocks",
    legacyCommand: true,
    localHandler: "stock-help"
  }),
  command({
    name: "ai-chart",
    title: "Vega-Lite 图表生成",
    task: "diagram.vegalite_chart",
    category: "diagram",
    includeBlock: true,
    expected: "vegalite",
    legacyCommand: true
  }),
  command({
    name: "ai-diagram",
    title: "多类型图表生成",
    task: "diagram.generate",
    category: "diagram",
    includeBlock: true,
    expected: "diagram",
    legacyCommand: true
  }),
  command({
    name: "ai-format",
    title: "格式化当前页面",
    task: "note.format_page",
    category: "note",
    includePage: true,
    expected: "action",
    legacyCommand: true,
    instructions: ["整理当前页面结构。若要替换或追加内容，请返回 actions。"]
  }),
  command({
    name: "ai-format-block",
    title: "格式化当前块",
    task: "note.format_block",
    category: "note",
    includeBlock: true,
    expected: "action",
    legacyCommand: true
  }),
  command({
    name: "halo-export-md",
    title: "导出 Halo Markdown",
    task: "publish.halo_export_markdown",
    category: "publish",
    includePage: true,
    expected: "action",
    legacyCommand: true,
    instructions: ["把当前页面转换为标准 Markdown；可用 insert_sibling 或 insert_block 返回导出内容。"]
  }),
  command({
    name: "halo-publish",
    title: "发布到 Halo",
    task: "publish.halo_publish",
    category: "publish",
    includePage: true,
    expected: "action",
    legacyCommand: true,
    instructions: ["如果 OpenClaw 有 Halo 工具就直接发布；否则返回标准 Markdown 和缺少配置的说明。"]
  }),
  command({
    name: "rag-index-status",
    title: "RAG 索引状态",
    task: "rag.index_status",
    category: "rag",
    expected: "logseq-blocks",
    legacyCommand: true
  }),
  command({
    name: "rag-index-build",
    title: "为当前页面构建 RAG 索引",
    task: "rag.index_page",
    category: "rag",
    includePage: true,
    expected: "action",
    legacyCommand: true,
    instructions: ["优先使用 OpenClaw 的记忆/RAG 能力索引当前页面；完成后返回状态说明。"]
  })
];

export function getCommandSpec(commandName: string): CommandSpec | undefined {
  return COMMAND_SPECS.find((spec) => spec.name === commandName);
}

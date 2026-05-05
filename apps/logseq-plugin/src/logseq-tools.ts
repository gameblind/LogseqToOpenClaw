import type {
  LogseqBlock,
  LogseqToolCommandPayload,
  LogseqToolResponsePayload
} from "@logseq-openclaw-channel/shared";

function blockToMarkdown(blocks: any[], depth = 0): string {
  const lines: string[] = [];
  for (const block of blocks || []) {
    if (block?.content) {
      lines.push(`${"  ".repeat(depth)}- ${block.content}`);
    }
    if (Array.isArray(block?.children) && block.children.length > 0) {
      lines.push(blockToMarkdown(block.children, depth + 1));
    }
  }
  return lines.filter(Boolean).join("\n");
}

function toLogseqBlocks(blocks: any[]): LogseqBlock[] {
  return (blocks || [])
    .filter((block) => block?.content)
    .map((block) => ({
      content: String(block.content),
      children: Array.isArray(block.children) ? toLogseqBlocks(block.children) : undefined
    }));
}

async function getAllPages(): Promise<any[]> {
  if (typeof logseq.Editor.getAllPages === "function") {
    return await logseq.Editor.getAllPages();
  }

  if (typeof logseq.DB.datascriptQuery === "function") {
    const rows = await logseq.DB.datascriptQuery(
      `[:find (pull ?p [*])
        :where
        [?p :block/name]
        [?p :block/original-name]]`
    );
    return (rows || []).map((row: any[]) => row?.[0]).filter(Boolean);
  }

  return [];
}

function pageNameOf(page: any): string {
  return String(page?.["original-name"] || page?.originalName || page?.name || page?.title || "");
}

function pageUpdatedAt(page: any): number {
  return Number(page?.["updated-at"] || page?.updatedAt || page?.updated_at || page?.journalDay || 0);
}

async function searchPages(payload: LogseqToolCommandPayload): Promise<LogseqToolResponsePayload> {
  const query = String(payload.query || "").trim().toLowerCase();
  const limit = Math.max(1, Math.min(Number(payload.limit || 10), 50));
  if (!query) {
    return { success: false, action: "search", error: "query is required" };
  }

  const pages = await getAllPages();
  const titleMatches: Array<Record<string, unknown>> = [];
  const contentMatches: Array<Record<string, unknown>> = [];

  for (const page of pages) {
    const name = pageNameOf(page);
    if (!name) continue;
    const lower = name.toLowerCase();
    if (lower.includes(query)) {
      titleMatches.push({ page: name, match: "title", updatedAt: pageUpdatedAt(page) });
      if (titleMatches.length >= limit) break;
    }
  }

  if (titleMatches.length < limit) {
    for (const page of pages) {
      const name = pageNameOf(page);
      if (!name || titleMatches.some((match) => match.page === name)) continue;
      const blocks = await logseq.Editor.getPageBlocksTree(name);
      const content = blockToMarkdown(blocks);
      const index = content.toLowerCase().indexOf(query);
      if (index >= 0) {
        contentMatches.push({
          page: name,
          match: "content",
          preview: content.slice(Math.max(0, index - 80), index + query.length + 160),
          updatedAt: pageUpdatedAt(page)
        });
        if (titleMatches.length + contentMatches.length >= limit) break;
      }
    }
  }

  return {
    success: true,
    action: "search",
    results: [...titleMatches, ...contentMatches].slice(0, limit)
  };
}

async function readPage(payload: LogseqToolCommandPayload): Promise<LogseqToolResponsePayload> {
  const page = String(payload.page || payload.title || "").trim();
  if (!page) {
    return { success: false, action: "read", error: "page is required" };
  }

  const blocks = await logseq.Editor.getPageBlocksTree(page);
  if (!blocks) {
    return { success: false, action: "read", page, error: "page not found" };
  }

  return {
    success: true,
    action: "read",
    page,
    content: blockToMarkdown(blocks),
    results: toLogseqBlocks(blocks) as unknown as Array<Record<string, unknown>>
  };
}

async function writePage(payload: LogseqToolCommandPayload): Promise<LogseqToolResponsePayload> {
  const title = String(payload.title || payload.page || "").trim();
  const content = String(payload.content || "").trim();
  if (!title) {
    return { success: false, action: "write", error: "title is required" };
  }
  if (!content) {
    return { success: false, action: "write", page: title, error: "content is required" };
  }

  await logseq.Editor.appendBlockInPage(title, content);
  return {
    success: true,
    action: "write",
    page: title,
    path: `pages/${title}.md`
  };
}

async function appendPage(payload: LogseqToolCommandPayload): Promise<LogseqToolResponsePayload> {
  const page = String(payload.page || payload.title || "").trim();
  const content = String(payload.content || "").trim();
  if (!page) {
    return { success: false, action: "append", error: "page is required" };
  }
  if (!content) {
    return { success: false, action: "append", page, error: "content is required" };
  }

  if (payload.blockUuid) {
    await logseq.Editor.insertBlock(payload.blockUuid, content, { sibling: false });
  } else {
    await logseq.Editor.appendBlockInPage(page, content);
  }

  return {
    success: true,
    action: "append",
    page,
    path: `pages/${page}.md`
  };
}

async function listRecent(payload: LogseqToolCommandPayload): Promise<LogseqToolResponsePayload> {
  const limit = Math.max(1, Math.min(Number(payload.limit || 10), 50));
  const pages = await getAllPages();
  const results = pages
    .map((page) => ({ page: pageNameOf(page), updatedAt: pageUpdatedAt(page) }))
    .filter((page) => page.page)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, limit);

  return {
    success: true,
    action: "list_recent",
    results
  };
}

export async function executeLogseqTool(
  payload: LogseqToolCommandPayload
): Promise<LogseqToolResponsePayload> {
  try {
    if (payload.action === "search") return await searchPages(payload);
    if (payload.action === "read") return await readPage(payload);
    if (payload.action === "write") return await writePage(payload);
    if (payload.action === "append") return await appendPage(payload);
    if (payload.action === "list_recent") return await listRecent(payload);
    return { success: false, error: `Unsupported action: ${String(payload.action)}` };
  } catch (error) {
    return {
      success: false,
      action: payload.action,
      error: error instanceof Error ? error.message : "Unknown Logseq tool error"
    };
  }
}

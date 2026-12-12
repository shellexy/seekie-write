import type { Ctx } from '@milkdown/kit/ctx'
import { editorViewCtx, parserCtx } from '@milkdown/kit/core'
import { Slice, type Node } from '@milkdown/kit/prose/model'
import { api } from '../lib/api'

/** 把文档节点按选区替换进去：单段落按行内内容插入，多块按块插入 */
function replaceWithParsed(ctx: Ctx, markdown: string, fallback: string): void {
  const view = ctx.get(editorViewCtx)

  let doc: Node
  try {
    doc = ctx.get(parserCtx)(markdown)
  } catch {
    view.dispatch(view.state.tr.insertText(fallback).scrollIntoView())
    view.focus()
    return
  }

  if (doc.childCount === 0) {
    view.dispatch(view.state.tr.insertText(fallback).scrollIntoView())
    view.focus()
    return
  }

  if (doc.childCount === 1 && doc.firstChild?.type.name === 'paragraph') {
    view.dispatch(
      view.state.tr.replaceSelection(new Slice(doc.firstChild.content, 0, 0)).scrollIntoView(),
    )
  } else {
    view.dispatch(view.state.tr.replaceSelection(new Slice(doc.content, 0, 0)).scrollIntoView())
  }
  view.focus()
}

/** 光标在代码块里时直接插原文，避免被解析成 Markdown 结构 */
function insertAsPlain(ctx: Ctx, text: string): void {
  const view = ctx.get(editorViewCtx)
  view.dispatch(view.state.tr.insertText(text).scrollIntoView())
  view.focus()
}

function inCodeBlock(ctx: Ctx): boolean {
  return ctx.get(editorViewCtx).state.selection.$from.parent.type.name === 'code_block'
}

/**
 * 把剪贴板纯文本转成 Markdown 后插入。
 *
 * - 单行文本按原样内联插入，避免把行内粘贴变成新段落。
 * - 多行文本先经 @mdgate/text 转 Markdown（单换行硬化成硬换行）；
 *   只有一个段落时按行内内容插入，多段落 / 列表才按块插入。
 * - 代码块内直接插入原文。
 */
export async function insertClipboardPlainText(ctx: Ctx, text: string): Promise<void> {
  const raw = text.replace(/\r\n?/g, '\n')
  if (!raw) return

  if (inCodeBlock(ctx)) {
    insertAsPlain(ctx, raw)
    return
  }

  if (!raw.includes('\n')) {
    insertAsPlain(ctx, raw)
    return
  }

  let markdown: string
  try {
    markdown = await api.text.toMarkdown(raw)
  } catch {
    insertAsPlain(ctx, raw)
    return
  }

  replaceWithParsed(ctx, markdown, raw)
}

/**
 * 把剪贴板内容当作 Markdown 源码解析后插入（右键「粘贴为 Markdown」）。
 *
 * 与纯文本粘贴的区别：不走 GfmEscape 转义，`**粗体**`、`# 标题` 等标记
 * 会直接生效；代码块内仍按原文插入。
 */
export function insertClipboardMarkdown(ctx: Ctx, text: string): void {
  const raw = text.replace(/\r\n?/g, '\n')
  if (!raw) return

  if (inCodeBlock(ctx)) {
    insertAsPlain(ctx, raw)
    return
  }

  replaceWithParsed(ctx, raw, raw)
}

/**
 * 强标记：命中任意一个即可认定剪贴板内容是 Markdown。
 * 都是普通纯文本里几乎不会出现的结构（行首 / 成对符号）。
 */
const STRONG_PATTERNS: RegExp[] = [
  /^ {0,3}(```|~~~)/m, // 围栏代码块
  /^ {0,3}#{1,6}[ \t]+\S/m, // ATX 标题
  /^ {0,3}[-*+][ \t]+\S/m, // 无序列表
  /^ {0,3}\d{1,9}[.)][ \t]+\S/m, // 有序列表
  /^ {0,3}>[ \t]?\S/m, // 引用
  /^ {0,3}(-{3,}|\*{3,}|_{3,})[ \t]*$/m, // 分割线
  /^[ \t]*\|?[ \t]*:?-{2,}:?[ \t]*(\|[ \t]*:?-{2,}:?[ \t]*)*\|[ \t]*$/m, // 表格分隔行
  /\[[^\]\n]+\]\([^)\n]*\)/, // 链接 / 图片
  /~~[^~\n]+~~/, // 删除线
  /(^|[^*\w])\*\*[^*\n]+\*\*([^*\w]|$)/, // 粗体 **
  /(^|[^_\w])__[^_\n]+__([^_\w]|$)/, // 粗体 __
]

/**
 * 弱标记：单个不足以判定（纯文本里 `2 * 3 * 4`、`__init__` 这类很容易撞上），
 * 累计两个以上再认定是 Markdown。
 */
const WEAK_PATTERNS: RegExp[] = [
  /(^|[^`])`[^`\n]+`([^`]|$)/, // 行内代码
  /(^|[^*\w])\*[^*\n]+\*([^*\w]|$)/, // 斜体 *
  /(^|[^_\w])_[^_\n]+_([^_\w]|$)/, // 斜体 _
  /^[ \t]*\|[^\n]*\|[ \t]*$/m, // 表格行（有竖线但没有分隔行）
]

function countMatches(patterns: RegExp[], text: string): number {
  let count = 0
  for (const pattern of patterns) {
    pattern.lastIndex = 0
    if (pattern.test(text)) count += 1
  }
  return count
}

/**
 * 判断剪贴板纯文本是否「长得像 Markdown」。
 *
 * 用于普通粘贴时的默认分流：有 Markdown 标记就按 Markdown 解析（标记生效），
 * 否则维持纯文本转义（每行一个段落）。
 */
export function looksLikeMarkdown(text: string): boolean {
  const raw = text.replace(/\r\n?/g, '\n')
  if (!raw.trim()) return false
  if (countMatches(STRONG_PATTERNS, raw) > 0) return true
  return countMatches(WEAK_PATTERNS, raw) >= 2
}

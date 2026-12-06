import type { PluginTimelineTransformerContribution } from "@getpaseo/plugin/client";
import { hasCodexReferences } from "../shared/codex-references";
import { markdownKind } from "../shared/contracts";
import { findFormulas } from "../shared/markdown-math";
import type { ReplyToggleMode } from "../shared/reader-settings";

export function assistantReplyView(mode: ReplyToggleMode, restored: boolean) {
  return {
    plain: mode !== "hidden" && restored,
    showToggle: mode !== "hidden",
    showLabel: mode === "full",
  };
}

export function assistantReplyKey({ messageId, text }: { text: string; messageId?: string }): string {
  return messageId ? `id:${messageId}` : `text:${text}`;
}

type AssistantTransformInput = Parameters<PluginTimelineTransformerContribution<"assistant_message">["transform"]>[0];

export function assistantReplacement({ item, phase }: AssistantTransformInput) {
  return {
    items: [{
      type: "plugin" as const, kind: markdownKind, version: 1,
      data: {
        text: item.text,
        phase,
        ...(item.messageId ? { messageId: item.messageId } : {}),
      },
    }],
  };
}

function canReplaceAssistant(text: string): boolean {
  return text.length <= 160_000 && Boolean(text.trim()) &&
    !/^ {0,3}(?:`{3,}|~{3,})\s*(?:ui|app)\b/m.test(text);
}

export function shouldReplaceAssistant(text: string, streaming = false): boolean {
  return canReplaceAssistant(text) &&
    (/(?:^|\n) {0,3}(?:`{3,}|~{3,})|\|[ \t]*:?-{2,}/.test(text) ||
      hasCodexReferences(text, streaming) || findFormulas(text).length > 0);
}

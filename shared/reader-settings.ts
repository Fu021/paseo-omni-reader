import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";
import { defaultModifiers, keyboardShortcuts, type KeyboardShortcut, type ModifiedShortcut } from "./reader-shortcuts";

const formulaSize = z.string().regex(/^(?:[5-9][0-9]|1[0-9]{2}|200)$/);
export const replyToggleModes = ["full", "icon", "hidden"] as const;
export const replyToggleMode = z.enum(replyToggleModes).default("full");
export type ReplyToggleMode = z.output<typeof replyToggleMode>;

export const readerSettings = defineSettings({
  id: "reader",
  scope: "host",
  version: 1,
  schema: z.object({
    inlineFormulaSize: formulaSize.default("100"),
    displayFormulaSize: formulaSize.default("100"),
    replyToggleMode,
    shortcuts: z.partialRecord(z.enum([
      ...Object.keys(keyboardShortcuts) as KeyboardShortcut[],
      ...Object.keys(defaultModifiers) as ModifiedShortcut[],
    ]), z.string().max(64)).default({}),
  }),
});

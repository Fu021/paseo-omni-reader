import { useRef } from "react";
import { useSettings } from "@getpaseo/plugin/client";
import { readerSettings } from "../shared/reader-settings";
import type { ReaderShortcuts } from "../shared/reader-shortcuts";

const defaults: ReaderShortcuts = {};

export function useReaderShortcuts() {
  const settings = useSettings(readerSettings);
  const current = useRef(defaults);
  current.current = settings.status === "ready" ? settings.values.shortcuts : defaults;
  return current;
}

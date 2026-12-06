import { decodeString } from "micromark-util-decode-string";
import { inlineReferenceLinks, markdownEvents } from "./markdown-references";

const referenceOpener = "\uE200";
const completeReference = /\uE200([a-z][a-z0-9_-]{0,63})(?:\uE202([^\uE200\uE201\r\n]{0,8192}))?\uE201/g;
const trailingReference = /\uE200([a-z][a-z0-9_-]{0,63})?(?:\uE202[^\uE200\uE201\r\n]{0,8192})?$/;
const fileCitationName = "codex-file-citation";
const fileCitationOpener = /:?codex-file-citation\{/g;
const fileCitationBody = /^((?:[^"{}\r\n]|"(?:[^"\\\r\n]|\\[^\r\n])*")*)(\}|(?:"(?:[^"\\\r\n]|\\[^\r\n])*\\?)?$)/;
const fileCitationAttribute = /[ \t]*([a-z][\w-]*)[ \t]*=[ \t]*("(?:[^"\\\r\n]|\\[^\r\n])*")(?=[ \t]|$)/gy;
const resourceScheme = /(?:project-file|library-file|visualize|sandbox|person)\\?:/;
const pageResource = /^(?:(?:audio|video|file):)?(?:project-file|library-file):[\w.-]+(?:#display=(?:minimal|full))?$|^visualize:[\w.-]+$/;
const sandboxResource = /^sandbox:\/mnt\/data\/[^?#]+$/;
const pageMention = /^person:[\w.%+-]+\?page_id=[\w.-]+#[\w-]+$/;
const resourceDestinations = [pageResource, sandboxResource, pageMention];
const opaqueTokens = new Set(["codeFenced", "codeIndented", "codeText", "htmlFlow", "htmlText", "definition", "autolink"]);

type LabelKind = "visualization" | "sourceUnavailable" | "referenceUnavailable" | "chatResource";
type Label = (kind: LabelKind, title?: string) => string;
type Range = { start: number; end: number };
type Reference = Range & (
  { kind: "marker"; name: string; payload?: string; pending?: boolean } |
  { kind: "resource"; name: string } |
  { kind: "file"; payload: string; pending?: boolean }
);

function mayHaveReferences(source: string): boolean {
  return source.includes(referenceOpener) || source.includes(fileCitationName) || resourceScheme.test(source);
}

function findReferences(source: string, streaming: boolean): Reference[] {
  if (!mayHaveReferences(source)) return [];
  const protectedRanges: Range[] = [];
  const references: Reference[] = [];
  const links: { range: Range; href?: string; label?: string; title?: string }[] = [];
  for (const [action, token] of markdownEvents(source)) {
    if (token.type === "link" || token.type === "image") {
      if (action === "enter") {
        const range = { start: token.start.offset, end: token.end.offset };
        links.push({ range });
        protectedRanges.push(range);
      } else {
        const link = links.pop();
        if (link?.href && isChatResource(link.href)) {
          references.push({ ...link.range, kind: "resource", name: link.label || link.title || "" });
        }
      }
    } else if (action === "enter") {
      if (opaqueTokens.has(token.type)) {
        protectedRanges.push({ start: token.start.offset, end: token.end.offset });
      }
      const link = links.at(-1);
      if (link && token.type === "resourceDestinationString") {
        link.href = decodeString(source.slice(token.start.offset, token.end.offset));
      } else if (link && token.type === "labelText") {
        link.label = decodeString(source.slice(token.start.offset, token.end.offset)).trim();
      } else if (link && token.type === "resourceTitleString") {
        link.title = decodeString(source.slice(token.start.offset, token.end.offset)).trim();
      }
    }
  }
  const directives: Reference[] = Array.from(source.matchAll(completeReference), (match) => ({
    kind: "marker", start: match.index, end: match.index + match[0].length, name: match[1], payload: match[2],
  }));
  const tail = trailingReference.exec(source);
  if (tail && (streaming || tail[0].includes("\uE202"))) {
    directives.push({ kind: "marker", start: tail.index, end: source.length, name: tail[1] ?? "", pending: streaming });
  }
  for (const opener of source.matchAll(fileCitationOpener)) {
    if (/[\w:/\\-]/.test(source[opener.index - 1] ?? "")) continue;
    const bodyStart = opener.index + opener[0].length;
    const body = fileCitationBody.exec(source.slice(bodyStart, bodyStart + 8192));
    if (!body) continue;
    const end = bodyStart + body[0].length;
    const complete = body[2] === "}";
    if (complete || end === source.length) {
      directives.push({ kind: "file", start: opener.index, end, payload: complete ? body[1] : "", pending: !complete && streaming });
    }
  }
  let rangeIndex = 0;
  let protectedUntil = 0;
  for (const directive of directives.sort((first, second) => first.start - second.start)) {
    while (protectedRanges[rangeIndex]?.start <= directive.start) {
      protectedUntil = Math.max(protectedUntil, protectedRanges[rangeIndex++].end);
    }
    if (directive.start >= protectedUntil) references.push(directive);
  }
  return references.sort((first, second) => first.start - second.start || second.end - first.end);
}

function isChatResource(href: string): boolean {
  return resourceDestinations.some((pattern) => pattern.test(href));
}

function pathFromPayload(value: string): string | undefined {
  const authored = value.trim();
  let target = authored;
  const linked = authored.startsWith("[");
  if (linked) {
    const events = markdownEvents(authored);
    const link = events.find(([action, token]) => action === "enter" && token.type === "link")?.[1];
    if (!link || link.start.offset !== 0 || link.end.offset !== authored.length) return;
    const destination = events.find(([action, token]) => action === "enter" && token.type === "resourceDestinationString")?.[1];
    if (!destination) return;
    target = decodeString(authored.slice(destination.start.offset, destination.end.offset));
  }
  const localUrl = /^(?:paseo:\/\/app|file:\/\/)(\/[^/?#][^?#]*)$/i.exec(target);
  const valueIsUrl = Boolean(localUrl) || linked;
  const path = (valueIsUrl ? decodeURIComponent(localUrl?.[1] ?? target) : target)
    .replace(/^\/(?=[A-Za-z]:\/)/, "");
  if (/[\x00-\x1F\x7F]/.test(path) || !/^(?:\/[^/\\]|[A-Za-z]:[\\/])/.test(path)) return;
  return /^[A-Za-z]:[\\/]/.test(path) ? path.replaceAll("\\", "/") : path;
}

function visualizationPath(payload: string | undefined): { path: string; title: string } | undefined {
  try {
    const data: unknown = JSON.parse(payload ?? "");
    if (!data || typeof data !== "object" || !("path" in data) || typeof data.path !== "string") return;
    const path = pathFromPayload(data.path);
    if (!path || !/\.html?$/i.test(path)) return;
    const caption = "title" in data && typeof data.title === "string" ? data.title.trim() : "";
    return { path, title: caption || path.split("/").at(-1)! };
  } catch {
    return;
  }
}

function escapeText(text: string): string {
  return text.replace(/[\x00-\x1F\x7F\uE200-\uE202]/g, " ").replace(/[!-/:-@[-`{-~]/g, (character) =>
    /[[\]()]/.test(character) ? `&#${character.charCodeAt(0)};` : `\\${character}`);
}

function fileCitationAttributes(payload: string): Map<string, string> | undefined {
  const attributes = new Map<string, string>();
  const text = payload.trim();
  let end = 0;
  for (const [attribute, name, value] of text.matchAll(fileCitationAttribute)) {
    if (attributes.has(name)) return;
    attributes.set(name, JSON.parse(value));
    end += attribute.length;
  }
  if (end === text.length) return attributes;
}

function fileLink(path: string, title: string): string {
  const href = path.split("/").map((part, index) =>
    index === 0 && /^[A-Za-z]:$/.test(part) ? part : encodeURIComponent(part)).join("/");
  return `[${escapeText(title)}](<${href}>)`;
}

function renderReference(reference: Reference, label: Label): string {
  if ("pending" in reference && reference.pending) return "";
  if (reference.kind === "resource") return escapeText(label("chatResource", reference.name));
  if (reference.kind === "file") {
    try {
      const attributes = fileCitationAttributes(reference.payload);
      const target = attributes?.get("path");
      if (target && attributes?.get("mode") === "live") return escapeText(label("chatResource"));
      const path = target && pathFromPayload(target);
      const title = path && path.split("/").at(-1);
      if (path && title) return fileLink(path, title);
    } catch {
      return escapeText(label("referenceUnavailable"));
    }
    return escapeText(label("referenceUnavailable"));
  }
  if (reference.name === "cite") return escapeText(label("sourceUnavailable"));
  if (reference.name === "visualize") {
    const figure = visualizationPath(reference.payload);
    if (figure) {
      try {
        return fileLink(figure.path, label("visualization", figure.title));
      } catch {
        return escapeText(label("referenceUnavailable"));
      }
    }
  }
  return escapeText(label("referenceUnavailable"));
}

export function hasCodexReferences(source: string, streaming = false): boolean {
  if (!mayHaveReferences(source)) return false;
  return findReferences(inlineReferenceLinks(source), streaming).length > 0;
}

export function formatCodexReferences(source: string, label: Label, streaming = false): string {
  let cursor = 0;
  const parts: string[] = [];
  for (const reference of findReferences(source, streaming)) {
    if (reference.start < cursor) continue;
    const rendered = renderReference(reference, label);
    parts.push(source.slice(cursor, reference.start));
    if (rendered.startsWith("[") && /[!\\]/.test(source[reference.start - 1] ?? "")) parts.push("\u2060");
    parts.push(rendered);
    cursor = reference.end;
  }
  return cursor ? parts.join("") + source.slice(cursor) : source;
}

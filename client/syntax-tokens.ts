import { refractor } from "refractor";
import batch from "refractor/batch";
import dart from "refractor/dart";
import docker from "refractor/docker";
import elixir from "refractor/elixir";
import graphql from "refractor/graphql";
import haskell from "refractor/haskell";
import hcl from "refractor/hcl";
import json5 from "refractor/json5";
import jsx from "refractor/jsx";
import latex from "refractor/latex";
import nix from "refractor/nix";
import powershell from "refractor/powershell";
import protobuf from "refractor/protobuf";
import scala from "refractor/scala";
import shellSession from "refractor/shell-session";
import toml from "refractor/toml";
import tsx from "refractor/tsx";

for (const grammar of [
  batch, dart, docker, elixir, graphql, haskell, hcl, json5, jsx, latex, nix,
  powershell, protobuf, scala, shellSession, toml, tsx,
]) {
  refractor.register(grammar);
}

const languageAliases = new Map([
  ["zsh", "bash"], ["ksh", "bash"], ["shell-script", "bash"], ["shellscript", "bash"],
  ["console", "shell-session"], ["terminal", "shell-session"], ["bash-session", "shell-session"],
  ["ps1", "powershell"], ["pwsh", "powershell"], ["powershell-session", "powershell"],
  ["cmd", "batch"], ["command", "bash"], ["c++", "cpp"], ["cc", "cpp"], ["cxx", "cpp"],
  ["c#", "csharp"], ["golang", "go"], ["rs", "rust"], ["python3", "python"],
  ["mjs", "javascript"], ["cjs", "javascript"], ["mts", "typescript"], ["cts", "typescript"],
  ["jsonc", "json5"], ["objective-c", "objectivec"], ["gql", "graphql"], ["tfvars", "hcl"],
  ["ex", "elixir"], ["exs", "elixir"], ["vue", "markup"], ["svelte", "markup"], ["astro", "markup"],
]);

export type SyntaxNode = ReturnType<typeof refractor.highlight>["children"][number];

export function syntaxTokens(source: string, language: string): SyntaxNode[] | undefined {
  const label = language.trim().split(/\s+/, 1)[0].toLowerCase().replace(/^[{.]+|}$/g, "")
    .replace(/^language-/, "");
  const grammar = languageAliases.get(label) ?? label;
  if (source.length > 32_768 || !grammar || !refractor.registered(grammar)) return;
  try { return refractor.highlight(source, grammar).children; } catch { return undefined; }
}

const tokenAliases = new Map([
  ["builtin", "function"], ["class-name", "class"],
  ["parameter", "variable"], ["assign-left", "variable"], ["environment", "variable"],
  ["key", "property"], ["attr-name", "attribute"], ["attr-value", "string"], ["char", "string"], ["code", "string"],
  ["constant", "literal"], ["boolean", "literal"], ["symbol", "literal"],
  ["regex", "regexp"], ["entity", "escape"], ["prolog", "comment"], ["doctype", "meta"],
  ["important", "meta"], ["shell-symbol", "meta"], ["selector", "tag"],
  ["namespace", "type"], ["title", "heading"], ["url", "link"],
]);
const tokenKinds = new Set([
  "keyword", "comment", "string", "number", "literal", "function", "definition",
  "class", "type", "tag", "attribute", "property", "variable", "operator",
  "punctuation", "regexp", "escape", "meta", "heading", "link", "inserted",
  "deleted", "bold", "italic",
]);

export function syntaxTokenKind(classes: unknown): string | undefined {
  if (!Array.isArray(classes)) return;
  for (const token of classes) {
    const kind = tokenAliases.get(token) ?? token;
    if (tokenKinds.has(kind)) return kind;
  }
}

import { useMemo } from "react";
import { Text, type TextStyle } from "react-native";
import type { Theme } from "./controls";
import { syntaxTokenKind, syntaxTokens, type SyntaxNode } from "./syntax-tokens";

export const codeFontStyle = { fontFamily: "monospace", fontSize: 13, lineHeight: 21 } as const;

function sourceTokenStyle(classes: unknown, colors: Theme["colors"], hostPalette: boolean): TextStyle | undefined {
  if (!Array.isArray(classes)) return;
  const kind = classes[1];
  if (typeof kind !== "string") return;
  if (hostPalette) {
    const sourceColor = kind === "title" ? "heading" : kind === "url" ? "link" : kind === "code" ? "string"
      : kind === "prolog" ? "comment" : kind === "class-name" ? "class" : kind === "attr-value" ? "string" : kind;
    return {
      color: `var(--colors-syntax-${sourceColor}, ${colors.foreground})`,
      ...(kind === "italic" ? { fontStyle: "italic" } : kind === "bold" ? { fontWeight: "700" } : {}),
    };
  }
  if (kind === "comment" || kind === "punctuation" || kind === "prolog") return { color: colors.foregroundMuted };
  if (kind === "string" || kind === "inserted" || kind === "attr-value") return { color: colors.statusSuccess };
  if (kind === "number" || kind === "constant" || kind === "boolean") return { color: colors.statusWarning };
  if (kind === "deleted") return { color: colors.statusDanger };
  if (kind === "italic") return { fontStyle: "italic" };
  if (kind === "bold" || kind === "title") return { fontWeight: "700", color: colors.accent };
  if (kind === "keyword" || kind === "tag" || kind === "url" || kind === "function" ||
    kind === "class-name" || kind === "property") return { color: colors.accent };
}

function codeTokenStyle(classes: unknown, colors: Theme["colors"], hostPalette: boolean): TextStyle | undefined {
  const kind = syntaxTokenKind(classes);
  if (!kind) return;
  if (kind === "italic") return { fontStyle: "italic" };
  if (kind === "bold") return { fontWeight: "700" };
  const fallback = kind === "comment" || kind === "punctuation" || kind === "operator" ? colors.foregroundMuted
    : kind === "string" || kind === "inserted" || kind === "regexp" ? colors.statusSuccess
    : kind === "number" || kind === "literal" || kind === "variable" || kind === "escape" ? colors.statusWarning
    : kind === "deleted" ? colors.statusDanger : colors.accent;
  return {
    color: hostPalette ? `var(--colors-syntax-${kind}, ${fallback})` : fallback,
    ...(kind === "heading" ? { fontWeight: "700" } : {}),
  };
}

function renderSyntax(nodes: readonly SyntaxNode[], styleFor: (classes: unknown) => TextStyle | undefined): React.ReactNode {
  return nodes.map((node, index) => {
    if (node.type === "text") return node.value;
    if (node.type === "element") {
      return <Text key={index} style={styleFor(node.properties.className)}>
        {renderSyntax(node.children, styleFor)}
      </Text>;
    }
    return null;
  });
}

export function Syntax({ source, language, theme, hostPalette = false, codeFence = false }: {
  source: string; language: string; theme: Theme; hostPalette?: boolean; codeFence?: boolean;
}) {
  const tokens = useMemo(() => syntaxTokens(source, language), [source, language]);
  const tokenStyle = codeFence ? codeTokenStyle : sourceTokenStyle;
  return tokens ? renderSyntax(tokens, (classes) => tokenStyle(classes, theme.colors, hostPalette)) : source;
}

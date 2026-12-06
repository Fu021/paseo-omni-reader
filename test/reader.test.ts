import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import { access, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { strToU8, zipSync } from "fflate";
import { findFormulas, formulaKey, markdownParser } from "../shared/markdown-math";
import { assistantReplacement, assistantReplyView, shouldReplaceAssistant } from "../client/assistant-turn";
import { messageSchema } from "../shared/contracts";
import { readerSettings } from "../shared/reader-settings";
import { allowedShortcut, conflictingShortcut, matchesModifier, matchesShortcut, normalizeShortcut } from "../shared/reader-shortcuts";
import { inlineMathMarker, readingBlocks, type InlineMath } from "../shared/reading-blocks";
import { shareAndroidFile } from "../client/android-file-share";
import { syntaxTokenKind, syntaxTokens, type SyntaxNode } from "../client/syntax-tokens";
import { createPageRenderQueue } from "../client/page-render-queue";
import { constrain, fitPagePosition, fitPages, jumpToPage, pageAt, pageBounds, visiblePages, zoomAt } from "../client/pdf-geometry";
import { constrainGrid, panAndPinch, zoomAround, zoomGridScroll, type Contact, type Position } from "../client/viewport-geometry";
import { createEngine } from "../server/engine";
import { openWithDefaultApp } from "../server/external-file";
import { createOfficePreview } from "../server/office-preview";
import { loadOffice } from "../server/office-xml";
import { inspectPdf, inspectPdfPages, rasterizePdf, rasterizePdfPage } from "../server/pdf-engine";
import { loadMarkdownPage, markdownPageBytes } from "../server/markdown-page";
import { makeLargePdf } from "./pdf-fixture";

test("claims assistant messages only when Omni Reader can enhance them", () => {
  assert.equal(shouldReplaceAssistant("Read [the PDF](./report.pdf)."), false);
  assert.equal(shouldReplaceAssistant("Price: $20 and $30."), false);
  assert.equal(shouldReplaceAssistant(String.raw`中文 \(\frac{a+b`), false);
  assert.equal(shouldReplaceAssistant(String.raw`中文 \(\frac{a+b}{2}\) English`), true);
  assert.equal(shouldReplaceAssistant("```ui\n$x^2$\n```"), false);
  assert.equal(shouldReplaceAssistant("| A | B |\n| --- | --- |\n| C | D |"), true);
  assert.equal(shouldReplaceAssistant("```ts\nconst price = '$a$';\n```"), true);
});

test("highlights Bash commands, shell transcripts, and common fence aliases", () => {
  const code = "export NAME='潮汐'\nprintf '%s\\n' \"$NAME\" # comment";
  const reply = ["Math: $x^2$.", "", "```{.Bash}", code, "```"].join("\n");
  const block = readingBlocks(reply, findFormulas(reply), new Map()).find((item) => item.kind === "code");
  assert.equal(block?.text, code);
  const summarize = (nodes: SyntaxNode[]): string[] => nodes.flatMap((node) => {
    if (node.type !== "element") return [];
    const kind = syntaxTokenKind(node.properties.className);
    const content = node.children.map((child) => child.type === "text" ? child.value : "").join("");
    return [...(kind && content ? [`${kind}:${content}`] : []), ...summarize(node.children)];
  });
  const bash = summarize(syntaxTokens(code, block!.language)!);
  for (const token of ["function:export", "variable:NAME", "string:'潮汐'", "variable:$NAME", "comment:# comment"]) {
    assert.ok(bash.includes(token), `${token} missing from ${JSON.stringify(bash)}`);
  }
  const console = summarize(syntaxTokens("$ npm run test\nTest completed", "console")!);
  assert.ok(console.includes("function:npm"));
  assert.ok(!console.some((token) => token.includes("Test completed")));
  for (const [language, source] of [
    ["zsh", "echo $HOME"], ["pwsh", "Write-Host $env:HOME"], ["dockerfile", "FROM node:22"],
    ["python3", "print('潮汐')"], ["toml", 'title = "潮汐"'], ["jsonc", '{ "name": "潮汐" // Notes\n}'],
  ]) {
    assert.ok(summarize(syntaxTokens(source, language)!).length, `${language} has no styled tokens`);
  }
  assert.equal(syntaxTokens(code, "unknown-language"), undefined);
  assert.equal(syntaxTokens(code.repeat(1000), "bash"), undefined);
});

test("keeps multilingual code fence contents and applies syntax highlighting across common languages", () => {
  const fixtures = [
    ["js", 'const message = "你好";', "keyword", "const"],
    ["language-TypeScript", 'const count: number = 42;', "keyword", "const"],
    ["jsx", '<Greeting title="你好" />', "attribute", "title"],
    ["tsx", '<Greeting title="你好" />', "attribute", "title"],
    ["python", 'def greet():\n    return "你好"', "keyword", "def"],
    ["rs", 'fn greet() -> &str { "你好" }', "keyword", "fn"],
    ["golang", 'func greet() string { return "你好" }', "keyword", "func"],
    ["c", 'int count = 42;', "keyword", "int"],
    ["c++", 'namespace reader { int count = 42; }', "keyword", "namespace"],
    ["c#", 'public string Greeting = "你好";', "keyword", "public"],
    ["java", 'public class Reader { int count = 42; }', "keyword", "public"],
    ["kotlin", 'val message = "你好"', "keyword", "val"],
    ["swift", 'let message = "你好"', "keyword", "let"],
    ["dart", 'final message = "你好";', "keyword", "final"],
    ["ruby", 'def greet; "你好"; end', "keyword", "def"],
    ["php", '<?php function greet() { return "你好"; }', "keyword", "function"],
    ["lua", 'local message = "你好"', "keyword", "local"],
    ["ex", 'defmodule Reader do\nend', "keyword", "defmodule"],
    ["scala", 'val message = "你好"', "keyword", "val"],
    ["sql", "SELECT name FROM documents;", "keyword", "SELECT"],
    ["html", '<p title="你好">Hello</p>', "attribute", "title"],
    ["css", '.reader { font-size: 16px; }', "property", "font-size"],
    ["json", '{ "name": "你好" }', "property", '"name"'],
    ["yaml", 'message: "你好"', "property", "message"],
    ["diff", "-旧内容\n+新内容", "inserted", "新内容"],
  ] as const;
  const source = fixtures.map(([language, code]) => `~~~${language}\n${code}\n~~~`).join("\n\n");
  const blocks = readingBlocks(source, findFormulas(source), new Map());
  assert.equal(blocks.length, fixtures.length);
  for (const [index, [language, code, expectedKind, expectedContent]] of fixtures.entries()) {
    const block = blocks[index];
    assert.deepEqual(block, { kind: "code", language, text: code });
    const tokens = syntaxTokens(code, language);
    assert.ok(tokens, `${language} has no registered grammar`);
    const content = (nodes: SyntaxNode[]): string => nodes.map((node) =>
      node.type === "text" ? node.value : node.type === "element" ? content(node.children) : "").join("");
    const hasToken = (nodes: SyntaxNode[]): boolean => nodes.some((node) => node.type === "element" &&
      ((syntaxTokenKind(node.properties.className) === expectedKind && content(node.children).includes(expectedContent))
        || hasToken(node.children)));
    assert.equal(content(tokens), code);
    assert.ok(hasToken(tokens), `${language} must highlight ${expectedContent} as ${expectedKind}`);
  }
});

test("keeps one projected reply with the original text throughout streaming", () => {
  const item = { type: "assistant_message", text: "$a+b$", messageId: "math" } as const;
  for (const phase of ["streaming", "complete"] as const) {
    const projected = assistantReplacement({ item, phase });
    assert.equal(projected.items.length, 1);
    assert.deepEqual(messageSchema.parse(projected.items[0].data), { text: item.text, phase, messageId: item.messageId });
  }
});

test("keeps independent whole percentages for both formula sizes", () => {
  const defaults = { inlineFormulaSize: "100", displayFormulaSize: "100", replyToggleMode: "full", shortcuts: {} };
  assert.deepEqual(readerSettings.schema.parse({}), defaults);
  for (const field of ["inlineFormulaSize", "displayFormulaSize"]) {
    for (const size of ["50", "101", "200"]) {
      assert.deepEqual(readerSettings.schema.parse({ [field]: size }), { ...defaults, [field]: size });
    }
    for (const size of ["", "49", "50.5", "100%", "201"]) {
      assert.equal(readerSettings.schema.safeParse({ [field]: size }).success, false);
    }
  }
});

test("defaults existing reader settings to the full reply view toggle", () => {
  const previous = { inlineFormulaSize: "115", displayFormulaSize: "85", shortcuts: { find: "F3" } };
  assert.deepEqual(readerSettings.schema.parse(previous), { ...previous, replyToggleMode: "full" });
  for (const mode of ["full", "icon", "hidden"] as const) {
    assert.deepEqual(readerSettings.schema.parse({ ...previous, replyToggleMode: mode }),
      { ...previous, replyToggleMode: mode });
  }
  assert.equal(readerSettings.schema.safeParse({ ...previous, replyToggleMode: "unknown" }).success, false);
});

test("shows enhanced replies while the toggle is hidden and retains per-reply view choices", () => {
  for (const mode of ["full", "icon"] as const) {
    assert.deepEqual(assistantReplyView(mode, false), { plain: false, showToggle: true, showLabel: mode === "full" });
    assert.deepEqual(assistantReplyView(mode, true), { plain: true, showToggle: true, showLabel: mode === "full" });
  }
  for (const restored of [false, true]) {
    assert.deepEqual(assistantReplyView("hidden", restored), { plain: false, showToggle: false, showLabel: false });
  }
  assert.equal(shouldReplaceAssistant("A plain reply without any rich formatting."), false);
});

test("keeps existing reader bindings and supports independent overrides and disabling", () => {
  const base = { altKey: false, ctrlKey: false, metaKey: false, shiftKey: false };
  const defaults = readerSettings.schema.parse({ inlineFormulaSize: "115" });
  assert.deepEqual(defaults.shortcuts, {});
  assert.equal(matchesShortcut({ ...base, ctrlKey: true, key: "f" }, defaults.shortcuts, "find"), true);
  assert.equal(matchesShortcut({ ...base, metaKey: true, key: "f" }, defaults.shortcuts, "find"), true);
  assert.equal(matchesShortcut({ ...base, shiftKey: true, key: "+" }, defaults.shortcuts, "zoomIn"), true);
  assert.equal(matchesShortcut({ ...base, ctrlKey: true, key: "=" }, defaults.shortcuts, "zoomIn"), true);
  assert.equal(normalizeShortcut(" Shift + option + f "), "Alt+Shift+F");
  assert.equal(normalizeShortcut("Control++"), "Ctrl+Plus");
  assert.equal(normalizeShortcut("Ctrl+Command+Ctrl/Cmd+f"), undefined);
  assert.equal(normalizeShortcut("Ctrl+Ctrl+f"), undefined);
  assert.equal(normalizeShortcut("constructor"), undefined);
  const configured = readerSettings.schema.parse({ ...defaults, shortcuts: { find: "F3", zoomIn: "none", forcePan: "Alt", wheelZoom: "none" } });
  assert.equal(configured.inlineFormulaSize, "115");
  assert.equal(matchesShortcut({ ...base, ctrlKey: true, key: "f" }, configured.shortcuts, "find"), false);
  assert.equal(matchesShortcut({ ...base, key: "F3" }, configured.shortcuts, "find"), true);
  assert.equal(matchesShortcut({ ...base, shiftKey: true, key: "+" }, configured.shortcuts, "zoomIn"), false);
  assert.equal(matchesModifier(base, defaults.shortcuts, "forcePan"), false);
  assert.equal(matchesModifier(base, defaults.shortcuts, "forcePan", true), true);
  assert.equal(matchesModifier({ ...base, ctrlKey: true }, defaults.shortcuts, "wheelZoom"), true);
  assert.equal(matchesModifier({ ...base, altKey: true }, configured.shortcuts, "forcePan"), true);
  assert.equal(matchesModifier(base, { forcePan: "none" }, "forcePan", true), false);
  assert.equal(matchesModifier({ ...base, altKey: true, shiftKey: true }, configured.shortcuts, "forcePan"), false);
  assert.equal(matchesModifier({ ...base, ctrlKey: true }, configured.shortcuts, "wheelZoom"), false);
  assert.equal(allowedShortcut("nextMatch", "K"), false);
  assert.equal(allowedShortcut("nextMatch", "Ctrl+K"), true);
  assert.equal(conflictingShortcut("zoomIn", { zoomIn: "Ctrl+F" }), "find");
  assert.equal(conflictingShortcut("zoomIn", { zoomIn: "Escape" }), undefined);
  assert.equal(conflictingShortcut("nextMatch", { nextMatch: "Shift+Enter" }), "previousMatch");
  assert.equal(conflictingShortcut("panLeft", { panLeft: "Space" }), "forcePan");
  assert.equal(conflictingShortcut("forcePan", { panLeft: "Space" }), "panLeft");
  assert.equal(matchesShortcut({ ...base, key: "º", code: "Digit0", altKey: true }, { resetZoom: "Alt+0" }, "resetZoom"), true);
});

test("scales inline formula geometry without changing the rendered asset or display formulas", () => {
  const text = "Inline $a+b$.\n\n$$\na+b\n$$";
  const spans = findFormulas(text);
  const image = { uris: ["data:image/png;base64,aGVsbG8="], width: 40, height: 30, baseline: 20 };
  const images = new Map(spans.map((span) => [formulaKey(span), image]));
  const nativeMath: InlineMath[] = [];
  const native = readingBlocks(text, spans, images, false, nativeMath, 1.5);
  assert.deepEqual(nativeMath, [{ tex: "a+b", image: { ...image, width: 60, height: 45, baseline: 30 } }]);
  assert.ok(native.some((block) => block.kind === "formula" && block.image === image));
  const web = readingBlocks(text, spans, images, true, undefined, 1.5);
  assert.ok(web.some((block) => block.kind === "markdown" && block.text.includes("omni-latex:60:45:15:a%2Bb")));
  assert.ok(web.some((block) => block.kind === "formula" && block.image === image));
});

test("opens the Android share sheet with the file panel's local URI and MIME type", async (context) => {
  const originalExpo = Object.getOwnPropertyDescriptor(globalThis, "expo");
  const shareAsync = context.mock.fn(async (_url: string, _options: { dialogTitle: string; mimeType?: string }) => {});
  const file = { url: context.mock.fn(async () => "file:///cache/preview.pdf"), mimeType: "application/pdf" };
  const setExpo = (value: unknown) => Object.defineProperty(globalThis, "expo", { configurable: true, value });
  try {
    setExpo(undefined);
    assert.equal(await shareAndroidFile(file, "Report.pdf"), false);
    assert.equal(file.url.mock.callCount(), 0);

    setExpo({ modules: { ExpoSharing: { shareAsync } } });
    assert.equal(await shareAndroidFile(file, "Report.pdf"), true);
    assert.deepEqual(shareAsync.mock.calls[0].arguments, [
      "file:///cache/preview.pdf", { dialogTitle: "Report.pdf", mimeType: "application/pdf" },
    ]);
    assert.equal(await shareAndroidFile({ ...file, url: async () => "https://example.test/report.pdf" }, "Report.pdf"), false);
    assert.equal(shareAsync.mock.callCount(), 1);
  } finally {
    if (originalExpo) Object.defineProperty(globalThis, "expo", originalExpo);
    else Reflect.deleteProperty(globalThis, "expo");
  }
});

test("preserves workspace links and replaces only genuine LaTeX, including a table cell", () => {
  const text = [
    String.raw`中文 \(E=mc^2\) English $a+b$，打开 [PDF](./大文件.pdf) 和 [代码](./src/math.ts#L31)。`,
    "",
    "| 项目 | Formula |",
    "| --- | --- |",
    String.raw`| norm | $\left|x\right|$ |`,
    "",
    String.raw`\[`,
    String.raw`\int_0^1 x^2\,dx=\frac13`,
    String.raw`\]`,
    "",
    "Cost $20 and $30, `echo \"$HOME\"`, and [Markdown](./file-$cash$.md).",
    String.raw`\$escaped$`,
    "",
    "```sh", "echo $unused$", "```", "",
    "    $literal$", "",
    "```math", "q^2", "```",
  ].join("\n");
  const spans = findFormulas(text);
  assert.deepEqual(spans.map((span) => span.tex), [
    "E=mc^2", "a+b", String.raw`\left|x\right|`, String.raw`\int_0^1 x^2\,dx=\frac13`, "q^2",
  ]);
  const image = { uris: ["data:image/png;base64,aGVsbG8="], width: 30, height: 12 };
  const blocks = readingBlocks(text, spans, new Map(spans.map((span) => [formulaKey(span), image])), true);
  const result = blocks.flatMap((block) => block.kind === "markdown" || block.kind === "code" ? [block.text] : []).join("\n");
  assert.match(result, /中文 !\[E=mc\^2\]\(data:image\/png;base64,aGVsbG8= "omni-latex:30:12:2:E%3Dmc%5E2"\) English/);
  assert.ok(result.includes("[PDF](./大文件.pdf)"));
  assert.ok(result.includes("[代码](./src/math.ts#L31)"));
  assert.ok(result.includes("[Markdown](./file-$cash$.md)"));
  assert.ok(result.includes("echo $unused$"));
  assert.ok(result.includes(String.raw`\$escaped$`));
  const table = blocks.find((block) => block.kind === "table");
  assert.equal(table?.rows[1].length, 2);
  assert.match(table?.rows[1][1] ?? "", /data:image\/png/);
  assert.equal(blocks.filter(({ kind }) => kind === "formula").length, 2);
});

test("recognizes each completed formula in a streamed reply and keeps its source while the image loads", () => {
  const first = String.raw`中文 \(\frac{a+b}{2}\) English`;
  assert.equal(findFormulas(String.raw`中文 \(\frac{a+b`).length, 0);
  assert.deepEqual(findFormulas(first + " and $x^").map(formulaKey), [String.raw`inline:\frac{a+b}{2}`]);
  const next = first + " and $x^2$.\n\n" + String.raw`\(y=3\)` + "\n\n````math\nz=4\n```";
  const spans = findFormulas(next);
  assert.deepEqual(spans.map(formulaKey), [String.raw`inline:\frac{a+b}{2}`, "inline:x^2", "display:y=3"]);
  const blocks = readingBlocks(next, spans, new Map());
  assert.match(blocks[0].kind === "markdown" ? blocks[0].text : "", /\\\\\(\\\\frac/);
  assert.deepEqual(blocks[1], { kind: "formula", image: undefined, tex: "y=3", source: String.raw`\(y=3\)` });
  assert.equal(findFormulas(next + "\n````").at(-1)?.tex, "z=4\n```");
});

test("renders formulas in Markdown link labels without consuming link destinations, titles, or code", () => {
  const source = [
    String.raw`> **系数**：\(x_{\text{左}}\)，[$x^2$](<./核对($raw$).md> '$标题$')`,
    "",
    '<span title="$hidden$">$y^2$</span>',
    "",
    '``literal `$z$` `` and $k=1$.',
    "",
    "[见 $w^2$][proof]",
    "",
    '[proof]: <./历史($unused$).md> "Price $5"',
    "",
    "URL <https://example.test/$opaque$> then $v^2$",
  ].join("\r\n");
  const spans = findFormulas(source);
  assert.deepEqual(spans.map(formulaKey), [String.raw`inline:x_{\text{左}}`, "inline:x^2", "inline:y^2", "inline:k=1", "inline:w^2", "inline:v^2"]);

  const image = { uris: ["data:image/png;base64,AA=="], width: 24, height: 18 };
  const [block] = readingBlocks(source, spans, new Map(spans.map((span) => [formulaKey(span), image])), true);
  assert.equal(block.kind, "markdown");
  const children = markdownParser.parse(block.text, {}).flatMap((token) => token.children ?? []);
  assert.equal(children.filter(({ type }) => type === "image").length, spans.length);
  assert.deepEqual(children.filter(({ type }) => type === "link_open").map((token) => [
    decodeURI(String(token.attrGet("href") ?? "")), token.attrGet("title"),
  ]), [
    ["./核对($raw$).md", "$标题$"], ["./历史($unused$).md", "Price $5"], ["https://example.test/$opaque$", null],
  ]);
  assert.ok(children.some(({ type, content }) => type === "code_inline" && content.includes("`$z$`")));
  assert.ok(children.some(({ type, content }) => type === "html_inline" && content === '<span title="$hidden$">'));
});

test("waits for a full tilde fence in CRLF Markdown and keeps escaped delimiters literal", () => {
  const prose = String.raw`金额 \$20.50，转义 \\(y^2\\)，正文 \(\text{金额 \$1}\)，写成 $a\$b$。`;
  const tex = String.raw`\begin{gathered}a^2\\b^2\end{gathered}`;
  const open = [prose, "", "~~~~ Math  ", tex].join("\r\n");
  const inline = [String.raw`inline:\text{金额 \$1}`, String.raw`inline:a\$b`];
  assert.deepEqual(findFormulas(`${open}\r\n~~~`).map(formulaKey), inline);

  const closed = [open, "~~~~~", "", "~~~text", "$literal$", "~~~"].join("\r\n");
  const spans = findFormulas(closed);
  assert.deepEqual(spans.map(formulaKey), [...inline, `display:${tex}`]);
  assert.equal(spans[2].block, true);
  assert.equal(closed.slice(spans[2].start, spans[2].end), `~~~~ Math  \r\n${tex}\r\n~~~~~\r\n`);
});

test("keeps multiline inline formulas with surrounding list text and standalone formulas as blocks", () => {
  const list = String.raw`1. 固定乘子，求本轮的
   \(x_k\)
2. 用本轮的
   \(x_k\)
   更新乘子`;
  const listSpans = findFormulas(list);
  assert.deepEqual(listSpans.map(({ tex, display, block }) => ({ tex, display, block })), [
    { tex: "x_k", display: false, block: false },
    { tex: "x_k", display: false, block: false },
  ]);
  const image = { uris: ["data:image/png;base64,aGVsbG8="], width: 24, height: 18, baseline: 13 };
  const images = new Map(listSpans.map((span) => [formulaKey(span), image]));
  const nativeMath: InlineMath[] = [];
  assert.deepEqual(readingBlocks(list, listSpans, images, false, nativeMath), [{
    kind: "markdown", text: "1. 固定乘子，求本轮的 \uE000omni0\uE001\n2. 用本轮的 \uE000omni1\uE001 更新乘子",
  }]);
  assert.deepEqual(nativeMath, [{ image, tex: "x_k" }, { image, tex: "x_k" }]);
  const [web] = readingBlocks(list, listSpans, images, true);
  assert.equal(web.kind, "markdown");
  const tokens = markdownParser.parse(web.text, {});
  assert.equal(tokens.filter(({ type }) => type === "list_item_open").length, 2);
  assert.deepEqual(tokens.filter(({ type }) => type === "inline").map(({ children }) =>
    children?.map(({ type }) => type)), [["text", "image"], ["text", "image", "text"]]);

  const paragraph = String.raw`文字
\(x_k\)
文字`;
  assert.deepEqual(findFormulas(paragraph).map(({ display, block }) => ({ display, block })), [
    { display: false, block: false },
  ]);

  const blocks = String.raw`before

\(y=3\)

\[z=4\]

$$q=5$$`;
  assert.deepEqual(findFormulas(blocks).map(({ tex, display, block }) => ({ tex, display, block })), [
    { tex: "y=3", display: true, block: true },
    { tex: "z=4", display: true, block: true },
    { tex: "q=5", display: true, block: true },
  ]);
});

test("joins soft wraps around inline formulas in nested lists, quotes, and adjacent formula lines", () => {
  const cases = [
    {
      source: ["1. Outer", "   - 中文", "     $a_1$", "     and English.", "   - Next item"].join("\n"),
      expected: "1. Outer\n   - 中文 \uE000omni0\uE001 and English.\n   - Next item",
    },
    {
      source: ["> 中文", String.raw`> \(a_1\)`, "> and English."].join("\r\n"),
      expected: "> 中文 \uE000omni0\uE001 and English.",
    },
    {
      source: ["3. $a_1$", String.raw`   \(a_2\)`, "   and English."].join("\n"),
      expected: "3. \uE000omni0\uE001 \uE000omni1\uE001 and English.",
    },
    {
      source: ["单个空格 ", "$a_1$", "接着读"].join("\n"),
      expected: "单个空格 \uE000omni0\uE001 接着读",
    },
  ];
  const image = { uris: ["data:image/png;base64,aGVsbG8="], width: 24, height: 18 };
  for (const { source, expected } of cases) {
    const spans = findFormulas(source);
    const images = new Map(spans.map((span) => [formulaKey(span), image]));
    assert.deepEqual(readingBlocks(source, spans, images, false, []), [{ kind: "markdown", text: expected }]);
  }
});

test("retains intentional breaks, paragraph boundaries, and escapes around formulas", () => {
  const source = [
    "1. 故意换行  ",
    String.raw`   \(x_1\)` + "\\",
    "   continued",
    "",
    "   new paragraph",
    "2. Next item",
    "   $x_2$\\",
    "   after backslash",
    "3. Literal " + "\\\\",
    "   $x_3$",
    "",
    String.raw`\(x_4\)`,
  ].join("\n");
  const image = { uris: ["data:image/png;base64,aGVsbG8="], width: 24, height: 18 };
  const spans = findFormulas(source);
  const images = new Map(spans.map((span) => [formulaKey(span), image]));
  const [text, formula] = readingBlocks(source, spans, images, false, []);
  assert.equal(formula.kind, "formula");
  assert.equal(text.kind, "markdown");
  assert.equal(text.text, [
    "1. 故意换行  ",
    "   \uE000omni0\uE001\\",
    "   continued",
    "",
    "   new paragraph",
    "2. Next item \uE000omni1\uE001\\",
    "   after backslash",
    "3. Literal " + "\\\\" + " \uE000omni2\uE001",
    "",
    "",
  ].join("\n"));
  const tokens = markdownParser.parse(text.text, {});
  assert.equal(tokens.flatMap(({ children }) => children ?? []).filter(({ type }) => type === "hardbreak").length, 3);

  const pending = readingBlocks("中文\n$x_1$\nEnglish", findFormulas("中文\n$x_1$\nEnglish"), new Map());
  assert.deepEqual(pending, [{ kind: "markdown", text: "中文 $x\\_1$ English" }]);
});

test("keeps consecutive equations inline around Chinese punctuation and Latin notation", () => {
  const text = String.raw`整理就是 \(4x_1+3x_2=18\)、\(3x_1+4x_2=18\)。两式相减得 \(x_1=x_2\)，再代回得 \(7x_1=18\)。因此本轮的 \(x_k=(18/7,18/7)^{\mathsf T}\)。`;
  const spans = findFormulas(text);
  assert.deepEqual(spans.map(formulaKey), [
    "inline:4x_1+3x_2=18", "inline:3x_1+4x_2=18", "inline:x_1=x_2", "inline:7x_1=18", String.raw`inline:x_k=(18/7,18/7)^{\mathsf T}`,
  ]);
  const image = { uris: ["data:image/png;base64,aGVsbG8="], width: 40, height: 18 };
  const images = new Map(spans.map((span) => [formulaKey(span), image]));
  const [block] = readingBlocks(text, spans, images, true);
  assert.equal(block.kind, "markdown");
  const [paragraph] = markdownParser.parse(block.text, {}).filter(({ type }) => type === "inline");
  assert.deepEqual(paragraph.children?.map(({ type, content }) => type === "image" ? "math" : content), [
    "整理就是 ", "math", "、", "math", "。两式相减得 ", "math", "，再代回得 ", "math", "。因此本轮的 ", "math", "。",
  ]);
});

test("renders formulas while the document queue is full", async () => {
  const folder = await mkdtemp(join(tmpdir(), "omni-worker-"));
  const engine = createEngine();
  try {
    const pdf = { kind: "pdf", root: folder, path: "missing.pdf", page: 1, pixels: 256 } as const;
    const documents = Promise.allSettled(Array.from({ length: 24 }, () => engine.dispatch(pdf)));
    const { images } = await engine.dispatch({
      kind: "math", platform: "web", color: "#16181a",
      formulas: [{ tex: String.raw`\frac{a+b}{2}`, display: false }],
    });
    assert.match(images[0]?.uris[0] ?? "", /^data:image\/svg\+xml;base64,/);
    assert.equal((await documents).filter(({ status }) => status === "rejected").length, 24);
  } finally {
    engine.stop();
    await rm(folder, { recursive: true, force: true });
  }
});

test("keeps native math as individual attachments and retains chat links", () => {
  const text = String.raw`中文 $\frac{a+b}{2}$ English [PDF](./report.pdf) [TS](./example.ts#L31).`;
  const spans = findFormulas(text);
  const image = { uris: ["data:image/png;base64,aGVsbG8="], width: 55, height: 29, baseline: 20 };
  const attachments: InlineMath[] = [];
  const [block] = readingBlocks(text, spans, new Map([[formulaKey(spans[0]), image]]), false, attachments);
  assert.equal(block.kind, "markdown");
  assert.match(block.text, inlineMathMarker);
  assert.match(block.text, /\[PDF\]\(\.\/report\.pdf\) \[TS\]\(\.\/example\.ts#L31\)/);
  assert.doesNotMatch(block.text, /data:image/);
  assert.deepEqual(attachments, [{ image, tex: String.raw`\frac{a+b}{2}` }]);
});

test("keeps Markdown line links in enhanced chat messages on web and native", () => {
  const links = [
    "[history](/home/coder/paseo-omni-reader/AGENTS.md:19)",
    "[bare](OVERVIEW.md:17)",
    "[range](./OVERVIEW.md:17:2-21:8)",
    "[Chinese](./docs/%E6%BD%AE%E6%B1%90%20notes.MD#L17C2-L23C5)",
    "[parentheses](<./docs/notes.markdown(17,2-23,5)>)",
    "[literal](./docs/notes.md%2817%29)",
    "[file URL](file:///workspace/notes.md#L3-L11)",
    "[website](https://example.test/notes.md#L17)",
    "[heading](./notes.md#summary)",
  ];
  const text = `$x^2$ ${links.join(" · ")}`;
  const spans = findFormulas(text);
  const image = { uris: ["data:image/png;base64,aGVsbG8="], width: 45, height: 25, baseline: 17 };
  for (const web of [true, false]) {
    const [block] = readingBlocks(text, spans, new Map([[formulaKey(spans[0]), image]]), web, []);
    assert.equal(block.kind, "markdown");
    assert.ok(block.text.endsWith(links.join(" · ")));
  }
});

test("workspace preview and external opening reject paths and symlinks outside the selected root", async () => {
  const folder = await mkdtemp(join(tmpdir(), "omni-path-"));
  const outside = await mkdtemp(join(tmpdir(), "omni-outside-"));
  try {
    const secret = join(outside, "outside.pdf");
    await writeFile(secret, "outside");
    await symlink(secret, join(folder, "alias.pdf"), "file");
    for (const path of [secret, "alias.pdf"]) {
      await assert.rejects(rasterizePdf(folder, path, 1, 640), /outside the workspace/);
      await assert.rejects(openWithDefaultApp(folder, path), /outside the workspace/);
    }
  } finally {
    await Promise.all([folder, outside].map((path) => rm(path, { recursive: true, force: true })));
  }
});

test("passes the original path to the system opener without Electron daemon flags",
  { skip: process.platform !== "linux" }, async () => {
    const folder = await mkdtemp(join(tmpdir(), "omni-opener-"));
    const originalEnv = process.env;
    try {
      const filename = "中文 [rep] $1.pdf";
      const target = join(folder, filename);
      const trace = join(folder, "opened");
      await writeFile(target, "%PDF-1.7");
      await writeFile(join(folder, "gio"), [
        "#!/bin/sh",
        '[ -z "$ELECTRON_RUN_AS_NODE" ] && [ -z "$PASEO_DESKTOP_MANAGED" ] && [ "$1" = open ] || exit 1',
        'printf "%s" "$2" > "$OMNI_TEST_OPENER_TRACE"',
      ].join("\n"), { mode: 0o700 });
      process.env = {
        ...originalEnv, PATH: folder, ELECTRON_RUN_AS_NODE: "1", PASEO_DESKTOP_MANAGED: "1", OMNI_TEST_OPENER_TRACE: trace,
      };
      await openWithDefaultApp(folder, filename);
      assert.equal(await readFile(trace, "utf8"), target);
    } finally {
      process.env = originalEnv;
      await rm(folder, { recursive: true, force: true });
    }
  });

test("continues between portrait and landscape pages that each fit entirely at 100%", () => {
  const viewport = { width: 600, height: 500 };
  const layout = fitPages([{ count: 1, width: 750, height: 1_000 }, { count: 2, width: 1_200, height: 600 }], viewport);
  assert.deepEqual(pageBounds(layout, 1), { width: 375, height: 500, top: 0 });
  assert.deepEqual(pageBounds(layout, 2), { width: 600, height: 300, top: 512 });
  assert.deepEqual(pageBounds(layout, 3), { width: 600, height: 300, top: 824 });
  assert.equal(pageAt(layout, 511), 1);
  assert.equal(pageAt(layout, 512), 2);
  assert.equal(pageAt(layout, 824), 3);
  const fitted = constrain({ x: 0, y: 0, scale: 1 }, layout);
  assert.deepEqual(visiblePages(layout, fitted), { first: 1, last: 1 });
  assert.deepEqual(visiblePages(layout, { ...fitted, y: -12 }), { first: 1, last: 1 });
  assert.deepEqual(visiblePages(layout, { ...fitted, y: -13 }), { first: 1, last: 2 });
  assert.deepEqual(visiblePages(layout, { ...fitted, y: -500 }), { first: 2, last: 3 });
  assert.deepEqual(jumpToPage(fitted, 3, layout), { x: 0, y: -824, scale: 1 });
  const zoomed = zoomAt(fitted, 2, { x: 300, y: 80 }, layout);
  assert.deepEqual(zoomed, { x: -300, y: -80, scale: 2 });
  assert.deepEqual(visiblePages(layout, zoomed), { first: 1, last: 1 });
});

test("fills the reader width or fits the whole page according to the selected mode", () => {
  const pages = [{ count: 2, width: 612, height: 792 }];
  const phone = fitPages(pages, { width: 390, height: 700 });
  assert.deepEqual(fitPagePosition(phone, 2, "width"), fitPagePosition(phone, 2, "page"));
  const desktop = fitPages(pages, { width: 800, height: 500 });
  const fit = fitPagePosition(desktop, 2, "width");
  const page = pageBounds(desktop, 2);
  assert.ok(Math.abs(page.width * fit.scale - 800) < 0.001);
  assert.ok(Math.abs(page.top * fit.scale + fit.y) < 0.001);
  assert.equal(fitPagePosition(desktop, 2, "page").scale, 1);
  assert.ok(page.height * fit.scale > 500);
});

test("skips obsolete PDF and Office page requests before they reach the renderer", async () => {
  const enqueue = createPageRenderQueue();
  const active = new AbortController();
  const obsolete = new AbortController();
  const calls: number[] = [];
  let resolveFirstPage!: (page: number) => void;
  const firstPage = new Promise<number>((resolve) => { resolveFirstPage = resolve; });
  const running = enqueue(active.signal, () => {
    calls.push(1);
    return firstPage;
  });
  const oldPage = enqueue(obsolete.signal, async () => {
    calls.push(2);
    return 2;
  });
  const newPage = enqueue(active.signal, async () => {
    calls.push(8);
    return 8;
  });
  await Promise.resolve();
  assert.deepEqual(calls, [1]);
  obsolete.abort();
  resolveFirstPage(1);
  assert.equal(await running, 1);
  await assert.rejects(oldPage, /cancelled/);
  assert.equal(await newPage, 8);
  assert.deepEqual(calls, [1, 8]);
});

test("mouse drag and touch pinch/pan work at the upper edge of a zoomed PDF page", () => {
  const layout = fitPages([{ count: 2, width: 600, height: 800 }], { width: 360, height: 400 });
  const moveContacts = (position: Position, previous: Contact[], next: Contact[]) =>
    constrain(panAndPinch(position, previous, next), layout);
  const fitted = constrain({ x: 0, y: 0, scale: 1 }, layout);
  const mouse = [{ id: 1, x: 320, y: 35 }];
  const zoomed = constrain({ x: 0, y: 0, scale: 2 }, layout);
  const dragged = moveContacts(zoomed, mouse, [{ id: 1, x: 70, y: 35 }]);
  assert.deepEqual(dragged, { x: -240, y: 0, scale: 2 });
  const fingers = [{ id: 1, x: 130, y: 35 }, { id: 2, x: 230, y: 35 }];
  const pinched = moveContacts(fitted, fingers, [{ ...fingers[0], x: 60 }, { ...fingers[1], x: 300 }]);
  assert.equal(pinched.scale, 2.4);
  assert.equal(moveContacts(fitted, fingers, [{ ...fingers[0], x: -900 }, fingers[1]]).scale, 4);
  const panned = moveContacts(pinched, mouse, [{ id: 1, x: 30, y: 35 }]);
  assert.ok(panned.x < pinched.x);
  assert.equal(panned.y, pinched.y);
});

test("keeps the Excel gesture midpoint over the same cell and pans both axes after lifting a finger", () => {
  const viewport = { width: 300, height: 500 };
  const content = { width: 1_200, height: 4_000 };
  const before = { x: -80, y: -140, scale: 1 };
  const previous = [{ id: 1, x: 70, y: 80 }, { id: 2, x: 170, y: 80 }];
  const next = [{ id: 1, x: 30, y: 100 }, { id: 2, x: 230, y: 100 }];
  const pinched = constrainGrid(panAndPinch(before, previous, next), viewport, content);
  assert.deepEqual(pinched, { x: -270, y: -340, scale: 2 });
  assert.equal((130 - pinched.x) / pinched.scale, 120 - before.x);
  assert.equal((100 - pinched.y) / pinched.scale, 80 - before.y);
  assert.strictEqual(panAndPinch(pinched, next, next.slice(1)), pinched);
  const panned = panAndPinch(pinched, next.slice(1), [{ id: 2, x: 160, y: 50 }]);
  assert.deepEqual(panned, { x: -340, y: -390, scale: 2 });
  const reset = zoomAround(panned, 1, { x: 150, y: 250 });
  assert.deepEqual(reset, { x: -95, y: -70, scale: 1 });
  assert.deepEqual(constrainGrid({ x: -999, y: -999, scale: 0.25 }, viewport, content),
    { x: 0, y: -500, scale: 0.25 });
});

test("keeps a scrolled Excel cell under the wheel pointer with frozen tracks and clamps both scroll axes", () => {
  const viewport = { width: 600, height: 450 };
  const content = { width: 2_000, height: 3_000 };
  const frozen = { width: 120, height: 30 };
  const before = { x: 400, y: 500, scale: 1 };
  const anchor = { x: 320, y: 180 };
  const zoomed = zoomGridScroll(before, 2, anchor, viewport, content, frozen);
  assert.deepEqual(zoomed, { x: 1_080, y: 1_180, scale: 2 });
  assert.deepEqual(zoomGridScroll(zoomed, 1, anchor, viewport, content, frozen), before);
  assert.deepEqual(zoomGridScroll(before, 2, { x: 30, y: 10 }, viewport, content, frozen),
    { x: 800, y: 1_000, scale: 2 });
  assert.deepEqual(zoomGridScroll({ x: 1_520, y: 2_580, scale: 1 }, 0.25, anchor, viewport, content, frozen),
    { x: 0, y: 307.5, scale: 0.25 });
});

test("reads Markdown larger than 1 MiB in sections without splitting formulas or changing source links", async () => {
  const folder = await mkdtemp(join(tmpdir(), "omni-markdown-"));
  try {
    const directory = join(folder, "notes");
    await mkdir(directory);
    const path = join(directory, "test.md");
    const tex = String.raw`\frac{a+b}{2}`;
    const source = "a".repeat(markdownPageBytes - 7) + ` $${tex}$ [PDF](../report.pdf)\n\n` +
      "中文 and English.\n\n".repeat(70_000);
    assert.ok(Buffer.byteLength(source) > 1024 * 1024);
    await writeFile(path, source);
    let page = await loadMarkdownPage(folder, path, 0);
    assert.ok(page.nextOffset);
    assert.match(page.markdown, /\[PDF\]\(\.\/report\.pdf\)/);
    assert.equal(findFormulas(page.markdown)[0]?.tex, tex);
    const chunks = [page.source];
    while (page.nextOffset !== null) {
      page = await loadMarkdownPage(folder, path, page.nextOffset, page.revision, page.fence);
      chunks.push(page.source);
    }
    assert.equal(chunks.join(""), source);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test("continues a long Markdown table without changing its source or the blocks after it", async () => {
  const folder = await mkdtemp(join(tmpdir(), "omni-markdown-table-"));
  const path = join(folder, "table.md");
  const header = "| Station | Reading |\n| --- | --- |\n";
  const rows = Array.from({ length: 1700 }, (_, index) => `| Station ${index} | 水位 $x^2$ ${"observed ".repeat(7)}|\n`);
  const source = "Introduction.\n\n" + header + rows.join("") + "\n### End of table\n\n" + "Another paragraph.\n\n".repeat(1800);
  try {
    await writeFile(path, source);
    let page = await loadMarkdownPage(folder, path, 0);
    const chunks = [page.source];
    assert.ok(page.table);
    let continuedPages = 0;
    let rowCount = 0;
    let foundHeading = false;
    while (true) {
      const tokens = markdownParser.parse(page.markdown, {});
      rowCount += tokens.filter(({ type, level }) => type === "tr_open" && level === 2).length -
        tokens.filter(({ type }) => type === "table_open").length;
      foundHeading ||= tokens.some(({ type, content }) => type === "inline" && content === "End of table");
      if (page.nextOffset === null) break;
      const previous = page;
      page = await loadMarkdownPage(folder, path, previous.nextOffset!, previous.revision, previous.fence, previous.table);
      if (previous.table) {
        assert.ok(page.markdown.startsWith(header));
        assert.ok(!page.source.includes(header));
        assert.equal(markdownParser.parse(page.markdown, {})[0]?.type, "table_open");
        continuedPages++;
      }
      chunks.push(page.source);
    }
    assert.ok(continuedPages > 1);
    assert.ok(foundHeading);
    assert.equal(rowCount, rows.length);
    assert.equal(chunks.join(""), source);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test("keeps fractions readable between the rules of a display array", async () => {
  const tex = String.raw`\begin{array}{c|rrrrrrr|r}
\text{基变量}&x_1&x_2&x_3&x_4&x_5&u_1&u_2&b\\ \hline
x_1&1&0&\frac13&-\frac13&0&\frac13&0&\frac23\\
u_2&0&0&\frac73&\frac23&0&-\frac23&1&\frac23\\
x_2&0&1&\frac23&\frac43&-1&-\frac43&0&\frac13\\ \hline
w&0&0&\frac73&\frac23&0&-\frac53&0&\frac23
\end{array}`;
  const column = String.raw`\begin{array}{c|r}
\text{基变量}&b\\ \hline
x_1&\frac13\\
u_2&\frac73\\
x_2&\frac23\\ \hline
w&\frac53
\end{array}`;
  const engine = createEngine();
  try {
    const formulas = [tex, column, String.raw`\frac13`].map((tex) => ({ tex, display: true }));
    const { images: [array, detail, fraction] } = await engine.dispatch({ kind: "math", color: "#dddddd", platform: "web", formulas });
    assert.ok(array && detail && fraction);
    const svg = (uri: string) => Buffer.from(uri.split(",")[1], "base64").toString("utf8");
    const glyph = /<path [^>]*transform="translate\([\d.-]+ ([\d.-]+)\) scale\(([\d.]+) [^)]+\)" d="([^"]+)"/g;
    const denominator = [...svg(fraction.uris[0]).matchAll(glyph)].at(-1);
    assert.ok(denominator);
    const denominators = [...svg(detail.uris[0]).matchAll(glyph)].filter((match) => match[3] === denominator[3]);
    assert.equal(denominators.length, 4);
    assert.ok(denominators.every((match) => match[2] === denominator[2]), "array denominators should match display fraction size");
    const rows = [...new Set(denominators.map((match) => Number(match[1])))].sort((left, right) => left - right);
    assert.equal(rows.length, 4);
    assert.ok(rows.slice(1).every((row, index) => row - rows[index] >= 2.4), "fraction rows must leave at least 2.4 em between baselines");
    assert.equal(array.height, detail.height);
    const { images: [mobile] } = await engine.dispatch({ kind: "math", color: "#dddddd", platform: "ios", formulas: [formulas[0]] });
    assert.match(mobile?.uris[0] ?? "", /^data:image\/png;base64,/);
    assert.equal(mobile?.height, array.height);
  } finally {
    engine.stop();
  }
});

test("preserves delimiters, explicit fraction styles, and compact matrices in LaTeX arrays", async () => {
  const bracketed = String.raw`\left[\begin{array}{r|c}
a_{\text{初}}&{\frac{\sqrt[3]{2}}{3}}\\[0.7em] \hline\hline
-b&\frac{1+\frac12}{3}
\end{array}\right]`;
  const array = (fraction: string) => String.raw`\begin{array}{c}${fraction}13\\${fraction}23\end{array}`;
  const matrix = String.raw`\begin{smallmatrix}\frac13\\\frac23\end{smallmatrix}`;
  const engine = createEngine();
  try {
    const formulas = [
      bracketed, String.raw`\textstyle${bracketed}`, array("\\frac"), array("\\dfrac"), array("\\tfrac"),
      matrix, String.raw`\textstyle${matrix}`,
    ].map((tex) => ({ tex, display: true }));
    const { images: [roomy, compact, automatic, display, text, small, smallInText] } = await engine.dispatch({
      kind: "math", color: "#dddddd", platform: "web", formulas,
    });
    assert.ok(roomy && compact && automatic && display && text && small && smallInText);
    assert.ok(roomy.height > compact.height);
    const svg = (uri: string) => Buffer.from(uri.split(",")[1], "base64").toString("utf8");
    const rules = [...svg(roomy.uris[0]).matchAll(/<line x1="([\d.]+)" y1="([\d.]+)" x2="([\d.]+)" y2="\2"/g)]
      .filter(([, left, , right]) => Number(right) - Number(left) > 4);
    assert.equal(rules.length, 2);
    assert.ok(Number(rules[1][2]) > Number(rules[0][2]));
    assert.deepEqual(automatic, display);
    assert.ok(text.width < automatic.width);
    assert.match(svg(text.uris[0]), /scale\(0\.00070000 -0\.00070000\)/);
    assert.deepEqual(small, smallInText);
  } finally {
    engine.stop();
  }
});

test("keeps tall arrays renderable when extra spacing would exceed the formula budget", async () => {
  const array = (row: string, rows: number) => String.raw`\begin{array}{c}${Array<string>(rows).fill(row).join("\\\\")}\end{array}`;
  const fraction = String.raw`\frac13`;
  const tall = array(fraction, 8);
  const engine = createEngine();
  try {
    const formulas = [
      tall, String.raw`\textstyle${tall}`, array(fraction, 16), array("1".repeat(120), 1),
    ].map((tex) => ({ tex, display: true }));
    const { images: [fallback, compact, tooTall, tooWide] } = await engine.dispatch({
      kind: "math", color: "#dddddd", platform: "web", formulas,
    });
    assert.ok(compact);
    assert.deepEqual(fallback, compact);
    assert.equal(tooTall, null);
    assert.equal(tooWide, null);
  } finally {
    engine.stop();
  }
});

test("keeps empty array cells aligned with a one-sided delimiter and preserves dashed rules", async () => {
  const cells = String.raw`\left.\begin{array}{rl|r}
a&=\frac12&\\
b&&-\frac23\\[0.2em]
&\frac13&0
\end{array}\right`;
  const dashed = String.raw`\begin{array}{c:r}\frac12&\frac34\\\hdashline -\frac56&\frac78\end{array}`;
  const solid = dashed.replace("{c:r}", "{c|r}").replace("\\hdashline", "\\hline");
  const engine = createEngine();
  try {
    const formulas = [`${cells}\\}`, `${cells}.`, dashed, solid].map((tex) => ({ tex, display: true }));
    const { images: [brace, invisible, dashedRule, solidRule] } = await engine.dispatch({
      kind: "math", color: "#dddddd", platform: "web", formulas,
    });
    assert.ok(brace && invisible && dashedRule && solidRule);
    assert.ok(brace.width > invisible.width);
    assert.equal(brace.height, invisible.height);
    assert.equal(brace.baseline, invisible.baseline);
    assert.deepEqual([dashedRule.width, dashedRule.height, dashedRule.baseline], [solidRule.width, solidRule.height, solidRule.baseline]);
    assert.match(Buffer.from(dashedRule.uris[0].split(",")[1], "base64").toString(), /<line [^>]+stroke-dasharray=/);
    assert.doesNotMatch(Buffer.from(solidRule.uris[0].split(",")[1], "base64").toString(), /stroke-dasharray=/);
  } finally {
    engine.stop();
  }
});

test("preserves TeX comments, escaped percent signs, and compact binomial arrays", async () => {
  const row = String.raw`\begin{darray}{l|r}\text{折扣 25\% \& 税率}&\frac12`;
  const uncommented = row + String.raw` \\\hline b&\frac23\end{darray}`;
  const commented = row + String.raw` % ignored & \\ \end{not-an-array}` + "\n" + String.raw`\\\hline b&\frac23\end{darray}`;
  const binomials = String.raw`\begin{array}{r|c}1&\binom32\\\hline 2&\binom43\end{array}`;
  const engine = createEngine();
  try {
    const formulas = [commented, uncommented, uncommented.replaceAll("\\frac", "\\dfrac"), binomials, `\\textstyle${binomials}`]
      .map((tex) => ({ tex, display: true }));
    const { images: [comment, plain, explicit, compact, text] } = await engine.dispatch({
      kind: "math", color: "#dddddd", platform: "web", formulas,
    });
    assert.ok(plain && compact);
    assert.deepEqual(comment, plain);
    assert.deepEqual(explicit, plain);
    assert.deepEqual(compact, text);
  } finally {
    engine.stop();
  }
});

test("renders aligned equations around an invalid array in a mixed formula batch", async () => {
  const samples = [
    String.raw`\begin{aligned}x_{\text{左}}&=\frac12 && \text{when } x\ge0\\[0.25em] y&=-\frac12 && \text{其余}\end{aligned}`,
    String.raw`\begin{array}{r}\frac12 & \frac34\end{aligned}`,
    String.raw`\begin{alignedat}{2} a&=\frac12 &\quad b&=\frac23\\ c&=\sqrt2 & d&=\sqrt3\end{alignedat}`,
    String.raw`\begin{gathered}\sum_{\substack{i>0\\j<0}}a_{ij}\\\text{合计}\end{gathered}`,
  ];
  const engine = createEngine();
  try {
    const formulas = samples.map((tex) => ({ tex, display: true }));
    const { images: web } = await engine.dispatch({ kind: "math", color: "#dddddd", platform: "web", formulas });
    const { images: mobile } = await engine.dispatch({ kind: "math", color: "#dddddd", platform: "ios", formulas });
    assert.equal(web[1], null);
    assert.equal(mobile[1], null);
    for (const index of [0, 2, 3]) {
      const svg = web[index];
      const bitmap = mobile[index];
      assert.ok(svg && bitmap, samples[index]);
      assert.match(svg.uris[0], /^data:image\/svg\+xml;base64,/);
      assert.match(bitmap.uris[0], /^data:image\/png;base64,/);
      assert.deepEqual([bitmap.width, bitmap.height, bitmap.baseline], [svg.width, svg.height, svg.baseline]);
    }
  } finally {
    engine.stop();
  }
});

test("renders Chinese labels in nested scripts, braces, and annotated arrows", async () => {
  const samples = [
    String.raw`\underbrace{\frac{\text{有效}^{\text{上}}}{x_{\text{下}}}}_{\text{观测}}\xrightarrow[\text{回退}]{\text{收敛}}\begin{cases}1&x\ge0\\-1&x<0\end{cases}`,
    String.raw`\sqrt[\text{阶}]{\frac{\sum_{i_{\text{起}}}^{n_{\text{止}}} x_i}{n}}\overset{\text{充分}}{\Longrightarrow}x_{\text{均值}}>0`,
  ];
  const engine = createEngine();
  try {
    const formulas = samples.map((tex) => ({ tex, display: true }));
    const { images: web } = await engine.dispatch({ kind: "math", color: "#dddddd", platform: "web", formulas });
    const { images: android } = await engine.dispatch({ kind: "math", color: "#dddddd", platform: "android", formulas });
    for (const [index, image] of web.entries()) {
      const bitmap = android[index];
      assert.ok(image && bitmap);
      assert.match(image.uris[0], /^data:image\/svg\+xml;base64,/);
      assert.match(bitmap.uris[0], /^data:image\/png;base64,/);
      assert.deepEqual([bitmap.width, bitmap.height, bitmap.baseline], [image.width, image.height, image.baseline]);
    }
  } finally {
    engine.stop();
  }
});

test("renders formula pixels and selects pages in a PDF larger than 1 MiB using the packaged worker", async () => {
  const folder = await mkdtemp(join(tmpdir(), "omni-render-"));
  const engine = createEngine();
  try {
    const pdf = makeLargePdf();
    assert.ok(pdf.byteLength > 1024 * 1024);
    await writeFile(join(folder, "report.pdf"), pdf);
    assert.deepEqual(await engine.dispatch({ kind: "pdf-layout", root: folder, path: "report.pdf" }),
      [{ count: 2, width: 600, height: 800 }]);
    const math = await engine.dispatch({
      kind: "math", color: "#dddddd", platform: "web",
      formulas: [
        { tex: "E=mc^2", display: false }, { tex: "\\frac{a+b}{2}", display: true },
        { tex: "\\frac{a+b}{2}", display: false },
        { tex: "\\unknowncommand{x}", display: false },
        { tex: String.raw`G\text{ 负定}\quad\Longleftrightarrow\quad-G\text{ 正定}.`, display: true },
      ],
    });
    const [equation, display, fraction, invalid, chinese] = math.images;
    for (const image of [equation, display, fraction, chinese]) {
      assert.match(image?.uris[0] ?? "", /^data:image\/svg\+xml;base64,/);
    }
    const svg = (uri: string) => Buffer.from(uri.split(",")[1], "base64").toString("utf8");
    const glyphs = (uri: string) => svg(uri).match(/<path [^>]+>/g);
    assert.ok(display && fraction && chinese);
    assert.equal(glyphs(fraction.uris[0])?.length, 4);
    assert.match(svg(fraction.uris[0]), /<line /);
    assert.ok(fraction.width >= display.width * 1.3 && fraction.height >= display.height * 1.3);
    assert.deepEqual(glyphs(fraction.uris[0]), glyphs(display.uris[0]));
    const chineseGlyphs = glyphs(chinese.uris[0]);
    assert.ok(chineseGlyphs && chineseGlyphs.length >= 8);
    const repeatedGlyph = chineseGlyphs[2]?.match(/ d="([^"]+)"/)?.[1];
    assert.ok(repeatedGlyph && chineseGlyphs.filter((glyph) => glyph.includes(repeatedGlyph)).length === 2);
    assert.doesNotMatch(svg(chinese.uris[0]), /<(?:text|image)\b/);
    assert.equal(invalid, null);
    for (const platform of ["ios", "android"] as const) {
      const { images: [formula, mixed] } = await engine.dispatch({
        kind: "math", color: "#dddddd", platform,
        formulas: [
          { tex: "\\frac{a+b}{2}", display: false },
          { tex: String.raw`G\text{ 负定}\quad\Longleftrightarrow\quad-G\text{ 正定}.`, display: true },
        ],
      });
      assert.ok(formula && formula.uris.length === 1);
      assert.equal(formula.width, fraction.width);
      assert.equal(formula.height, fraction.height);
      assert.ok(formula.baseline && formula.baseline > 40 && formula.height - formula.baseline > 20);
      const png = Buffer.from(formula.uris[0].split(",")[1], "base64");
      assert.equal(png.readUInt32BE(16), formula.width * 3);
      assert.equal(png.readUInt32BE(20), formula.height * 3);
      assert.ok(mixed && mixed.width === chinese.width && mixed.baseline === chinese.baseline);
      assert.match(mixed.uris[0], /^data:image\/png;base64,/);
    }
    const first = await engine.dispatch({ kind: "pdf", root: folder, path: "report.pdf", page: 1, pixels: 640 });
    const second = await engine.dispatch({ kind: "pdf", root: folder, path: "report.pdf", page: 2, pixels: 640 });
    assert.deepEqual([first.page, second.page, second.pages, second.width, second.height], [1, 2, 2, 600, 800]);
    assert.match(second.uri, /^data:image\/jpeg;base64,\/9j\//);
    assert.notEqual(first.uri, second.uri);
    assert.equal((await engine.dispatch({ kind: "pdf-text", root: folder, path: "report.pdf", page: 1 })).text, "");
    const pageText = await engine.dispatch({ kind: "pdf-text", root: folder, path: "report.pdf", page: 2 });
    assert.match(pageText.text, /Tidal observatory marker/);
    const query = "OBSERVATORY marker";
    const start = pageText.text.toLowerCase().indexOf(query.toLowerCase());
    assert.ok(pageText.glyphs?.some(([offset]) => offset === start));
    assert.deepEqual(await engine.dispatch({ kind: "pdf-search", root: folder, path: "report.pdf", query,
      options: { matchCase: false, wholeWord: true, regex: false } }),
    { matches: [[2, start, start + query.length]], limited: false, invalidPattern: false });
    const tide = pageText.text.indexOf("潮汐");
    assert.ok(tide >= 0 && pageText.glyphs?.some(([offset, , left, , right]) => offset === tide && right > left));
    assert.deepEqual((await engine.dispatch({ kind: "pdf-search", root: folder, path: "report.pdf", query: "潮汐",
      options: { matchCase: true, wholeWord: false, regex: false } })).matches, [[2, tide, tide + 2]]);
  } finally {
    engine.stop();
    await rm(folder, { recursive: true, force: true });
  }
});

test("reuses page layouts and rendered pages across documents and refreshes edited files", async () => {
  const folder = await mkdtemp(join(tmpdir(), "omni-page-cache-"));
  const document = makeLargePdf();
  const path = join(folder, "report.pdf");
  try {
    const original = async () => document;
    const key = `${folder}:office-original`;
    const originalLayout = await inspectPdfPages(key, original);
    const first = await rasterizePdfPage(key, original, 2, 256);
    await inspectPdfPages(`${folder}:other-document`, original);
    const noReload = async () => { throw new Error("A cached document was loaded again."); };
    assert.deepEqual(await inspectPdfPages(key, noReload), originalLayout);
    assert.deepEqual(await rasterizePdfPage(key, noReload, 2, 256), first);
    const larger = await rasterizePdfPage(key, original, 2, 512);
    assert.notEqual(larger.uri, first.uri);

    await writeFile(path, document);
    assert.deepEqual(await inspectPdf(folder, path), originalLayout);
    const before = await rasterizePdf(folder, path, 2, 256);
    const edited = document.toString().replaceAll("[0 0 600 800]", "[0 0 800 600]")
      .replace("0 0.8 0.4 rg", "1 0.2 0.1 rg");
    await writeFile(path, `${edited}\n`);
    assert.deepEqual(await inspectPdf(folder, path), [{ count: 2, width: 800, height: 600 }]);
    const after = await rasterizePdf(folder, path, 2, 256);
    assert.notEqual(after.uri, before.uri);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test("parses OOXML .rels and XML parts with a leading UTF-8 BOM for formatted Office previews", async () => {
  const folder = await mkdtemp(join(tmpdir(), "omni-ooxml-bom-"));
  const engine = createEngine();
  const office = createOfficePreview(engine);
  const withBom = (xml: string) => Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), strToU8(xml)]);
  const docx = Buffer.from(zipSync({
    "[Content_Types].xml": withBom(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
      `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
      `<Default Extension="xml" ContentType="application/xml"/>` +
      `<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>` +
      `</Types>`,
    ),
    "_rels/.rels": withBom(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>` +
      `</Relationships>`,
    ),
    "word/_rels/document.xml.rels": withBom(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>`,
    ),
    "word/document.xml": withBom(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
      `<w:body><w:p><w:r><w:t>UTF-8 BOM DOCX</w:t></w:r></w:p></w:body>` +
      `</w:document>`,
    ),
  }));
  const path = join(folder, "bom.docx");
  try {
    const parts = await loadOffice(docx, (name) => name.endsWith(".rels") || name.endsWith(".xml"));
    assert.equal(parts.get("word/_rels/document.xml.rels")?.documentElement?.localName, "Relationships");
    assert.equal(parts.get("word/document.xml")?.documentElement?.localName, "document");

    await writeFile(path, docx);
    let layout = await office.layoutStatus(folder, path);
    while (layout === "loading") layout = await office.layoutStatus(folder, path);
    assert.ok(Array.isArray(layout) && layout.reduce((count, group) => count + group.count, 0) >= 1);
  } finally {
    office.stop();
    engine.stop();
    await rm(folder, { recursive: true, force: true });
  }
});

test("resolves cross-platform system font candidates and embeds serif/bold faces in DOCX previews", async () => {
  const require = createRequire(import.meta.url);
  const workerPath = join(process.cwd(), "server", "office-worker.cjs");
  const { systemFontPaths } = require(workerPath) as {
    systemFontPaths: (platform?: string, env?: Record<string, string | undefined>) => string[];
  };
  assert.ok(systemFontPaths("linux").some((font) => font.endsWith("LiberationSerif-Bold.ttf")));
  assert.ok(systemFontPaths("darwin").some((font) => font.endsWith("Times New Roman Bold.ttf")));
  assert.ok(systemFontPaths("win32", { WINDIR: "D:\\Windows" }).includes("D:\\Windows\\Fonts\\timesbd.ttf"));

  const office = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const docx = Buffer.from(zipSync({
    "[Content_Types].xml": strToU8(
      `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
      `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
      `<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>` +
      `</Types>`,
    ),
    "_rels/.rels": strToU8(
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>` +
      `</Relationships>`,
    ),
    "word/document.xml": strToU8(
      `<w:document xmlns:w="${office}"><w:body>` +
      `<w:p><w:r><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman"/></w:rPr><w:t>China’s serif body</w:t></w:r></w:p>` +
      `<w:p><w:r><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman"/><w:b/></w:rPr><w:t>Bold serif heading</w:t></w:r></w:p>` +
      `<w:p><w:r><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman"/><w:i/></w:rPr><w:t>Italic serif</w:t></w:r></w:p>` +
      `<w:p><w:r><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman"/><w:b/><w:i/></w:rPr><w:t>Bold italic serif</w:t></w:r></w:p>` +
      `<w:p><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:b/></w:rPr><w:t>Bold sans</w:t></w:r></w:p>` +
      `<w:p><w:r><w:rPr><w:rFonts w:eastAsia="Noto Sans SC"/></w:rPr><w:t>中文排版验收</w:t></w:r></w:p>` +
      `</w:body></w:document>`,
    ),
  }));

  const pdf = await new Promise<Buffer>((resolve, reject) => {
    const worker = execFile(process.execPath, [workerPath, "docx", String(docx.byteLength)], {
      encoding: "buffer",
      maxBuffer: 16 * 1024 * 1024,
    }, (error, stdout) => {
      if (error) reject(error);
      else resolve(stdout);
    });
    worker.stdin?.end(docx);
  });

  const fonts = [...pdf.toString("latin1").matchAll(/\/BaseFont\s*\/([^\s/>]+)/g)].map((match) => match[1]);
  assert.ok(fonts.some((name) => /NotoSansSC-Regular/.test(name)), `expected Noto Sans SC fallback in ${fonts.join(", ")}`);

  const candidates = systemFontPaths();
  if (process.env.OMNI_TEST_FONT_DIR) candidates.push(join(process.env.OMNI_TEST_FONT_DIR, "LiberationSerif-Bold.ttf"));
  const hasHostSerif = (await Promise.all(
    candidates.filter((font) => /LiberationSerif-Bold|Times New Roman Bold|timesbd\.ttf/i.test(font))
      .map((font) => access(font).then(() => true, () => false)),
  )).some(Boolean);
  if (process.env.OMNI_TEST_SYSTEM_FONTS === "1") assert.ok(hasHostSerif, "CI requires a Liberation Serif font");
  if (hasHostSerif) {
    assert.ok(fonts.some((name) => /(?:LiberationSerif|TimesNewRoman)(?:-Bold|PS-BoldMT)/i.test(name)),
      `expected bold serif font in ${fonts.join(", ")}`);
    assert.ok(fonts.some((name) => /(?:LiberationSerif|TimesNewRoman)(?:-Italic|PS-ItalicMT)/i.test(name)),
      `expected italic serif font in ${fonts.join(", ")}`);
    assert.ok(fonts.some((name) => /(?:LiberationSerif|TimesNewRoman)(?:-BoldItalic|PS-BoldItalicMT)/i.test(name)),
      `expected bold italic serif font in ${fonts.join(", ")}`);
    assert.ok(fonts.some((name) => /(?:LiberationSans|Arial)(?:-Bold|PS-BoldMT|-BoldMT)/i.test(name)),
      `expected bold sans font in ${fonts.join(", ")}`);
  }

  const folder = await mkdtemp(join(tmpdir(), "omni-office-fonts-"));
  const engine = createEngine();
  const officePreview = createOfficePreview(engine);
  const path = join(folder, "fonts.docx");
  try {
    await writeFile(path, docx);
    let layout = await officePreview.layoutStatus(folder, path);
    while (layout === "loading") layout = await officePreview.layoutStatus(folder, path);
    assert.ok(Array.isArray(layout) && layout.reduce((count, group) => count + group.count, 0) >= 1);
    const page = await officePreview.text(folder, path, 1);
    assert.match(page?.text ?? "", /China’s serif body/);
    assert.match(page?.text ?? "", /中文排版验收/);
  } finally {
    officePreview.stop();
    engine.stop();
    await rm(folder, { recursive: true, force: true });
  }
});

test("extracts requested Office fonts, prioritizes substitutions, and enforces memory caps", async () => {
  const require = createRequire(import.meta.url);
  const fontsModulePath = join(process.cwd(), "server", "office-fonts.cjs");
  const {
    extractDocumentFontInfo,
    extractDocumentFonts,
    readFontNameTableMetadata,
    readSelectedFonts,
    selectSystemFonts,
    systemFontDirectories,
  } = require(fontsModulePath) as {
    extractDocumentFontInfo: (content: Buffer, extension: string) => Promise<{
      fonts: Set<string>;
      scripts: { hasCjk: boolean; hasKana: boolean; hasHangul: boolean };
    }>;
    extractDocumentFonts: (content: Buffer, extension: string) => Promise<Set<string>>;
    readFontNameTableMetadata: (filePath: string) => Promise<{ path: string; families: string[]; styles: string[] } | null>;
    readSelectedFonts: (paths: string[], options?: { maxFileBytes?: number; maxTotalBytes?: number; maxFiles?: number }) => Promise<Buffer[]>;
    selectSystemFonts: (
      discovered: Array<{ path: string; families: string[]; styles: string[] }>,
      requested: string[],
      scripts?: { hasCjk: boolean; hasKana: boolean; hasHangul: boolean },
    ) => string[];
    systemFontDirectories: (platform?: string, env?: Record<string, string | undefined>) => string[];
  };

  assert.ok(systemFontDirectories("linux", { HOME: "/home/tester" }).includes("/usr/share/fonts"));
  assert.ok(systemFontDirectories("linux", { HOME: "/home/tester" }).includes("/home/tester/.local/share/fonts"));
  assert.ok(systemFontDirectories("darwin", { HOME: "/Users/tester" }).includes("/System/Library/Fonts"));
  assert.ok(systemFontDirectories("darwin", { HOME: "/Users/tester" }).includes("/Users/tester/Library/Fonts"));
  assert.ok(systemFontDirectories("win32", { WINDIR: "D:\\Windows", LOCALAPPDATA: "D:\\Users\\t\\AppData\\Local" }).includes("D:\\Windows\\Fonts"));

  const themeXml = strToU8(
    `<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:fontScheme><a:majorFont>` +
    `<a:latin typeface="Calibri"/><a:ea typeface="ＭＳ 明朝"/>` +
    `<a:font script="Hans" typeface="宋体"/><a:font script="Jpan" typeface="ＭＳ ゴシック"/><a:font script="Hang" typeface="맑은 고딕"/>` +
    `</a:majorFont></a:fontScheme></a:theme>`,
  );
  const stylesXml = strToU8(
    `<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
    `<w:style w:type="paragraph" w:styleId="Base"><w:rPr><w:rFonts w:ascii="Georgia"/></w:rPr></w:style>` +
    `<w:style w:type="paragraph" w:styleId="Normal" w:default="true"><w:basedOn w:val="Base"/></w:style>` +
    `<w:style w:type="paragraph" w:styleId="Inherited"><w:basedOn w:val="Parent"/></w:style>` +
    `<w:style w:type="paragraph" w:styleId="Parent"><w:basedOn w:val="Grandparent"/><w:rPr><w:rFonts w:ascii="Cambria"/></w:rPr></w:style>` +
    `<w:style w:type="paragraph" w:styleId="Grandparent"><w:basedOn w:val="Inherited"/><w:rPr><w:rFonts w:ascii="Tahoma"/></w:rPr></w:style>` +
    `<w:style w:type="paragraph" w:styleId="UnusedCode"><w:rPr><w:rFonts w:ascii="Consolas"/></w:rPr></w:style>` +
    `</w:styles>`,
  );
  const fontTableXml = strToU8(
    `<w:fonts xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
    `<w:font w:name="SimSun"/><w:font w:name="Symbol"/></w:fonts>`,
  );

  const latinOnlyDocx = Buffer.from(zipSync({
    "word/document.xml": strToU8(
      `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>` +
      `<w:p><w:pPr><w:pStyle w:val='Inherited'/></w:pPr><w:r><w:rPr><w:lang w:eastAsia="en-US"/><w:rFonts w:ascii="Times New Roman" w:eastAsia="宋体"/></w:rPr><w:t>Hi</w:t></w:r></w:p>` +
      `</w:body></w:document>`,
    ),
    "word/styles.xml": stylesXml,
    "word/fontTable.xml": fontTableXml,
    "word/theme/theme1.xml": themeXml,
  }));
  const latinInfo = await extractDocumentFontInfo(latinOnlyDocx, "docx");
  assert.deepEqual(latinInfo.scripts, { hasCjk: false, hasKana: false, hasHangul: false });
  assert.ok(latinInfo.fonts.has("Times New Roman"));
  assert.ok(latinInfo.fonts.has("Calibri"));
  assert.ok(latinInfo.fonts.has("Georgia"));
  assert.ok(latinInfo.fonts.has("Cambria"));
  assert.ok(latinInfo.fonts.has("Tahoma"));
  assert.equal(latinInfo.fonts.has("宋体"), false);
  assert.equal(latinInfo.fonts.has("SimSun"), false);
  assert.equal(latinInfo.fonts.has("Consolas"), false);
  assert.equal(latinInfo.fonts.has("ＭＳ 明朝"), false);
  assert.equal(latinInfo.fonts.has("ＭＳ ゴシック"), false);
  assert.equal(latinInfo.fonts.has("맑은 고딕"), false);
  assert.equal(latinInfo.fonts.has("en-US"), false);

  const cjkDocx = Buffer.from(zipSync({
    "word/document.xml": strToU8(
      `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>` +
      `<w:p><w:r><w:rPr><w:rFonts w:ascii="Times New Roman" w:eastAsia="宋体"/></w:rPr><w:t>你好 Hi</w:t></w:r></w:p>` +
      `</w:body></w:document>`,
    ),
    "word/theme/theme1.xml": themeXml,
  }));
  const cjkInfo = await extractDocumentFontInfo(cjkDocx, "docx");
  assert.deepEqual(cjkInfo.scripts, { hasCjk: true, hasKana: false, hasHangul: false });
  assert.ok(cjkInfo.fonts.has("Times New Roman"));
  assert.ok(cjkInfo.fonts.has("宋体"));
  assert.ok(cjkInfo.fonts.has("Calibri"));
  assert.equal(cjkInfo.fonts.has("ＭＳ ゴシック"), false);
  assert.equal(cjkInfo.fonts.has("맑은 고딕"), false);
  assert.equal((await extractDocumentFonts(Buffer.from("not-a-zip"), "docx")).size, 0);

  const selected = selectSystemFonts([
    { path: "/fonts/Unrelated.ttf", families: ["unrelatedfont"], styles: ["regular"] },
    { path: "/fonts/NotoSerifCJK-Regular.ttc", families: ["notoserifcjksc"], styles: ["regular"] },
    { path: "/fonts/NotoSerifCJK-Thin.ttc", families: ["notoserifcjksc"], styles: ["thin"] },
    { path: "/fonts/LiberationSerif-Regular.ttf", families: ["liberationserif"], styles: ["regular"] },
  ], ["宋体", "Times New Roman"], { hasCjk: true, hasKana: false, hasHangul: false });
  assert.deepEqual(selected, [
    "/fonts/LiberationSerif-Regular.ttf",
    "/fonts/NotoSerifCJK-Regular.ttc",
  ]);

  const selectedLatinOnly = selectSystemFonts([
    { path: "/fonts/NotoSerifCJK-Regular.ttc", families: ["notoserifcjksc"], styles: ["regular"] },
    { path: "/fonts/LiberationSerif-Regular.ttf", families: ["liberationserif"], styles: ["regular"] },
  ], ["Times New Roman"], { hasCjk: false, hasKana: false, hasHangul: false });
  assert.deepEqual(selectedLatinOnly, ["/fonts/LiberationSerif-Regular.ttf"]);
  const mixedScripts = { hasCjk: true, hasKana: false, hasHangul: false };
  const discovered = [
    { path: "/fonts/times.ttf", families: ["timesnewroman"], styles: ["regular"] },
    { path: "/fonts/NotoSansSC-Regular.otf", families: ["notosanssc"], styles: ["regular"] },
    { path: "/fonts/NotoSerifCJK-Regular.ttc", families: ["notoserifcjksc"], styles: ["regular"] },
    { path: "/fonts/LiberationSerif-Regular.ttf", families: ["liberationserif"], styles: ["regular"] },
    { path: "/fonts/LiberationSerif-Bold.ttf", families: ["liberationserif"], styles: ["bold"] },
    { path: "/fonts/LiberationSerif-Italic.ttf", families: ["liberationserif"], styles: ["italic"] },
    { path: "/fonts/LiberationSerif-BoldItalic.ttf", families: ["liberationserif"], styles: ["bold italic"] },
    { path: "/fonts/DejaVuSansMono.ttf", families: ["dejavusansmono"], styles: ["book"] },
    { path: "/fonts/DejaVuSansMono-Oblique.ttf", families: ["dejavusansmono"], styles: ["oblique"] },
    { path: "/fonts/DejaVuSansMono-BoldOblique.ttf", families: ["dejavusansmono"], styles: ["bold oblique"] },
  ];
  assert.deepEqual(selectSystemFonts(discovered, ["Times New Roman", "Noto Sans SC"], mixedScripts), [
    "/fonts/LiberationSerif-Regular.ttf", "/fonts/LiberationSerif-Bold.ttf",
    "/fonts/LiberationSerif-Italic.ttf", "/fonts/LiberationSerif-BoldItalic.ttf",
  ]);
  assert.deepEqual(selectSystemFonts(discovered, ["Courier New"]), [
    "/fonts/DejaVuSansMono.ttf", "/fonts/DejaVuSansMono-Oblique.ttf", "/fonts/DejaVuSansMono-BoldOblique.ttf",
  ]);
  assert.deepEqual(selectSystemFonts([...discovered, {
    path: "/fonts/times-complete.ttc", families: ["timesnewroman"], styles: ["bold", "italic", "bold italic", "light"],
  }], ["Times New Roman"], mixedScripts), ["/fonts/times.ttf", "/fonts/times-complete.ttc"]);

  const buildSfntWithNameTable = (records: Array<{ platformID: number; encodingID: number; nameID: number; text: string }>) => {
    const strings: Buffer[] = [];
    let strOffset = 0;
    const recBufs = records.map((rec) => {
      const encoded = rec.platformID === 1
        ? Buffer.from(rec.text, "latin1")
        : (() => {
            const b = Buffer.from(rec.text, "utf16le");
            b.swap16();
            return b;
          })();
      const entry = Buffer.alloc(12);
      entry.writeUInt16BE(rec.platformID, 0);
      entry.writeUInt16BE(rec.encodingID, 2);
      entry.writeUInt16BE(0x0409, 4);
      entry.writeUInt16BE(rec.nameID, 6);
      entry.writeUInt16BE(encoded.length, 8);
      entry.writeUInt16BE(strOffset, 10);
      strings.push(encoded);
      strOffset += encoded.length;
      return entry;
    });
    const nameHeader = Buffer.alloc(6);
    nameHeader.writeUInt16BE(0, 0);
    nameHeader.writeUInt16BE(records.length, 2);
    const stringStorageOffset = 6 + records.length * 12;
    nameHeader.writeUInt16BE(stringStorageOffset, 4);
    const nameTable = Buffer.concat([nameHeader, ...recBufs, ...strings]);

    const sfntOffsetTable = Buffer.alloc(12);
    sfntOffsetTable.writeUInt32BE(0x00010000, 0);
    sfntOffsetTable.writeUInt16BE(1, 4);
    const tableRecord = Buffer.alloc(16);
    tableRecord.write("name", 0, "ascii");
    tableRecord.writeUInt32BE(12 + 16, 8);
    tableRecord.writeUInt32BE(nameTable.length, 12);
    return Buffer.concat([sfntOffsetTable, tableRecord, nameTable]);
  };

  const tempDir = await mkdtemp(join(tmpdir(), "omni-font-caps-"));
  try {
    const ttfPath = join(tempDir, "weirdname.ttf");
    await writeFile(ttfPath, buildSfntWithNameTable([
      { platformID: 3, encodingID: 1, nameID: 1, text: "Microsoft YaHei" },
      { platformID: 3, encodingID: 1, nameID: 16, text: "微软雅黑" },
      { platformID: 3, encodingID: 1, nameID: 2, text: "Bold" },
    ]));
    const ttfMeta = await readFontNameTableMetadata(ttfPath);
    assert.ok(ttfMeta);
    assert.ok(ttfMeta.families.includes("microsoftyahei"));
    assert.ok(ttfMeta.families.includes("微软雅黑"));
    assert.deepEqual(ttfMeta.styles, ["bold"]);

    const face1 = buildSfntWithNameTable([
      { platformID: 1, encodingID: 0, nameID: 1, text: "SimSun" },
      { platformID: 3, encodingID: 1, nameID: 1, text: "宋体" },
      { platformID: 3, encodingID: 1, nameID: 2, text: "Regular" },
    ]);
    const face2 = buildSfntWithNameTable([
      { platformID: 3, encodingID: 1, nameID: 1, text: "NSimSun" },
      { platformID: 3, encodingID: 1, nameID: 1, text: "新宋体" },
      { platformID: 3, encodingID: 1, nameID: 2, text: "Regular" },
    ]);
    const ttcHeaderSize = 12 + 2 * 4;
    const face1Offset = ttcHeaderSize;
    const face2Offset = ttcHeaderSize + face1.length;
    // Patch table offsets inside face1 and face2 to be absolute file offsets
    face1.writeUInt32BE(face1Offset + 12 + 16, 12 + 8);
    face2.writeUInt32BE(face2Offset + 12 + 16, 12 + 8);
    const ttcHeader = Buffer.alloc(ttcHeaderSize);
    ttcHeader.write("ttcf", 0, "ascii");
    ttcHeader.writeUInt16BE(1, 4);
    ttcHeader.writeUInt16BE(0, 6);
    ttcHeader.writeUInt32BE(2, 8);
    ttcHeader.writeUInt32BE(face1Offset, 12);
    ttcHeader.writeUInt32BE(face2Offset, 16);
    const ttcPath = join(tempDir, "collection.ttc");
    await writeFile(ttcPath, Buffer.concat([ttcHeader, face1, face2]));
    const ttcMeta = await readFontNameTableMetadata(ttcPath);
    assert.ok(ttcMeta);
    assert.ok(ttcMeta.families.includes("simsun"));
    assert.ok(ttcMeta.families.includes("宋体"));
    assert.ok(ttcMeta.families.includes("nsimsun"));
    assert.ok(ttcMeta.families.includes("新宋体"));
    assert.deepEqual(ttcMeta.styles, ["regular"]);

    const badFontPath = join(tempDir, "broken.ttf");
    await writeFile(badFontPath, Buffer.from("not-a-font"));
    assert.equal(await readFontNameTableMetadata(badFontPath), null);

    const smallA = join(tempDir, "a.ttf");
    const smallB = join(tempDir, "b.ttf");
    const hugeC = join(tempDir, "c.ttf");
    await writeFile(smallA, Buffer.alloc(1024, 1));
    await writeFile(smallB, Buffer.alloc(1024, 2));
    await writeFile(hugeC, Buffer.alloc(4096, 3));
    const loaded = await readSelectedFonts(
      [join(tempDir, "missing.ttf"), hugeC, smallA, smallB],
      { maxFileBytes: 2048, maxTotalBytes: 1500, maxFiles: 4 },
    );
    assert.equal(loaded.length, 1);
    assert.equal(loaded[0].byteLength, 1024);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

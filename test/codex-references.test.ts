import assert from "node:assert/strict";
import { test } from "node:test";
import { assistantReplacement, shouldReplaceAssistant } from "../client/assistant-turn";
import { formatCodexReferences, hasCodexReferences } from "../shared/codex-references";
import { findFormulas, markdownParser } from "../shared/markdown-math";
import { inlineReferenceLinks } from "../shared/markdown-references";

const marker = (type: string, payload: string) => `\uE200${type}\uE202${payload}\uE201`;
const figure = (path: string, title?: string) => marker("visualize", JSON.stringify({ path, title, mode: "wide" }));
const fileCitation = (path: string, purpose = "output") => `:codex-file-citation{path=${JSON.stringify(path)} purpose="${purpose}"}`;
const format = (source: string, streaming?: boolean) => formatCodexReferences(source, (kind, title) =>
  kind === "visualization" ? `打开可视化：${title}` : kind === "chatResource" ? title ? `ChatGPT: ${title}` : "Open in ChatGPT" : kind, streaming);

test("renders Codex file citations as Markdown links to workspace files", () => {
  const slide = fileCitation("/workspace/组会01/交付/组会01_VGGT_MUSt3R_初稿.pptx").slice(1);
  const worksheet = fileCitation(String.raw`C:\Work\Sheet #1 (draft).xlsx`, "source");
  const documentation = String.raw`:codex-file-citation{purpose="source" path="/repo/a {b}| \"c\" $x$.md"}`;
  const source = `已生成${slide}。See ${worksheet} and ${documentation}. 用 $x^2$。`;
  assert.equal(shouldReplaceAssistant(slide), true);
  assert.equal(shouldReplaceAssistant(source), true);
  const output = format(source);
  assert.deepEqual(findFormulas(output).map(({ tex }) => tex), ["x^2"]);
  const links = markdownParser.parseInline(output, {})[0].children!
    .flatMap((token, index, tokens) => token.type === "link_open" ? [[token.attrGet("href"), tokens[index + 1].content]] : []);
  assert.deepEqual(links, [
    ["/workspace/%E7%BB%84%E4%BC%9A01/%E4%BA%A4%E4%BB%98/%E7%BB%84%E4%BC%9A01_VGGT_MUSt3R_%E5%88%9D%E7%A8%BF.pptx", "组会01_VGGT_MUSt3R_初稿.pptx"],
    ["C:/Work/Sheet%20%231%20(draft).xlsx", "Sheet #1 (draft).xlsx"],
    ["/repo/a%20%7Bb%7D%7C%20%22c%22%20%24x%24.md", 'a {b}| "c" $x$.md'],
  ]);
  assert.match(markdownParser.render(format(`| Output |\n| --- |\n| ${documentation} |`)), /<td><a href="\/repo\//);
});

test("keeps file citation examples literal and suppresses incomplete streamed citations", () => {
  const sample = fileCitation('/repo/a "b" {draft}.pptx');
  for (let length = sample.indexOf("{") + 1; length < sample.length; length++) {
    const source = `Created ${sample.slice(0, length)}`;
    assert.equal(format(source, true), "Created ", source);
    assert.equal(shouldReplaceAssistant(source, true), true);
  }
  const source = `1. ${sample}`;
  const item = { type: "assistant_message", text: source, messageId: "output" } as const;
  assert.equal(assistantReplacement({ item, phase: "complete" }).items[0].data.text, source);
  for (const literal of [
    `\`${sample}\``, `    ${sample}`, `~~~text\n${sample}\n~~~`,
    `[${sample}](https://example.com)`, `\\${sample}`, `prefix-${sample.slice(1)}`,
  ]) {
    assert.equal(hasCodexReferences(literal), false, literal);
    assert.equal(format(literal), literal);
  }
  assert.equal(format(`Created ${sample.slice(0, -1)}`), "Created referenceUnavailable");
});

test("falls back for unsupported or malformed Codex file citation targets", () => {
  for (const target of [
    "https://example.com/report.pptx", "javascript:alert(1)", "file://remote/report.pptx",
    "//remote/report.pptx", "paseo://app//remote/report.pptx", "/repo/date\nreport.pptx", "../report.pptx", "/repo/",
  ]) {
    assert.equal(format(fileCitation(target)), "referenceUnavailable", target);
  }
  assert.equal(format(String.raw`:codex-file-citation{path="/repo/\Q.pptx" purpose="output"}`), "referenceUnavailable");
  assert.equal(format(':codex-file-citation{path="/repo/a.md" path="/repo/b.md"}'), "referenceUnavailable");
  assert.equal(format(':codex-file-citation{path="artifact:123" mode="live" purpose="output"}'), "Open in ChatGPT");
  assert.match(markdownParser.render(format(`!${fileCitation("/repo/report.pdf")}`)), /<a href="\/repo\/report\.pdf">/);
});

test("opens visualizations from raw paths and Paseo-linked payloads through the host's Markdown links", () => {
  for (const [path, href] of [
    ["/home/user/charts/等高线 #1%.html", "/home/user/charts/%E7%AD%89%E9%AB%98%E7%BA%BF%20%231%25.html"],
    ["[/home/user/chart.html](paseo://app/home/user/chart.html)", "/home/user/chart.html"],
    ["[Chart](<paseo://app/home/user/x%20(y).html>)", "/home/user/x%20(y).html"],
    ["file:///home/user/%2520.htm", "/home/user/%2520.htm"],
    [String.raw`C:\Charts\trial 1.HTML`, "C:/Charts/trial%201.HTML"],
  ]) {
    const source = `Before ${figure(path, "图 [A]")} after.`;
    assert.equal(shouldReplaceAssistant(source), true);
    const tokens = markdownParser.parseInline(format(source), {})[0].children!;
    assert.deepEqual(tokens.map((token) => [token.type, token.content]), [
      ["text", "Before "], ["link_open", ""], ["text", "打开可视化：图 [A]"], ["link_close", ""], ["text", " after."],
    ]);
    assert.equal(tokens[1].attrGet("href"), href);
  }
});

test("ignores link injection and keeps unresolvable references readable", () => {
  for (const path of [
    "https://evil.test/x.html", "javascript:alert(1).html", "//evil.test/x.html",
    "file://remote/path.html", "paseo://other/path.html", "paseo://app//remote/x.html",
    "paseo://app/path/%GG.html", "/x\n.html", "/x.pdf", "../report.html",
    "paseo://app/x.html?redirect=https://evil.test",
  ]) {
    assert.equal(format(figure(path)), "referenceUnavailable", path);
  }
  assert.equal(format(marker("visualize", "{malformed json}")), "referenceUnavailable");
  assert.equal(format(`Text${marker("cite", "turn0search1\uE202turn0search2")}.`), "TextsourceUnavailable.");
  assert.equal(format(`Text ${marker("future_widget", '{"path":"/repo/example.html"}')} remains.`),
    "Text referenceUnavailable remains.");
  const rendered = markdownParser.render(format(`!${figure("/x.html", "`](javascript:alert(1))<img> | $x$")}`));
  assert.match(rendered, /<a href="\/x\.html">/);
  assert.doesNotMatch(rendered, /<img|href="javascript:/);
  assert.equal(findFormulas(format(figure("/x.html", "$x$"))).length, 0);
});

test("falls back to the title for ChatGPT Pages resources and generated sandbox files", () => {
  const source = [
    "![Chart](visualize:file-1)", "[Report](project-file:project-1)", "![Photo](library-file:img-1#display=full)",
    '![](video:library-file:video-1 "Video")', '![](audio:project-file:audio-1 "Audio")',
    '![](file:library-file:attachment-1 "Attachment")', "[Site](https://example.com/visualize:file-1)",
    "[Summary](sandbox:/mnt/data/summary%20final.pdf)", "![Screenshot](sandbox:/mnt/data/screenshot.png)",
    "[@Example Person](person:acct%3A1?page_id=page-1#5bd9b190-496d-48b0-a8a4-5cb4b69dd9be)",
  ].join("\n");
  const rendered = markdownParser.render(format(source));
  for (const title of ["Chart", "Report", "Photo", "Video", "Audio", "Attachment", "Summary", "Screenshot", "@Example Person"]) {
    assert.match(rendered, new RegExp(`ChatGPT: ${title}`));
  }
  assert.match(rendered, /<a href="https:\/\/example\.com\/visualize:file-1">Site<\/a>/);
  assert.doesNotMatch(rendered, /<img|href="project-file:/);
  const escaped = String.raw`![](video\:library-file\:video-1 "Escaped video")`;
  assert.equal(shouldReplaceAssistant(escaped), true);
  assert.match(markdownParser.render(format(escaped)), /ChatGPT: Escaped video/);
});

test("preserves Markdown literal ranges and unrelated private-use characters", () => {
  const sample = figure("/home/user/charts/chart.html");
  for (const source of [
    `Literal \`${sample}\`.`,
    `> ~~~text\r\n> ${sample}\r\n> ~~~`,
    `    ${sample}`,
    `[Link](<https://example.com> "${sample}")`.replaceAll('"path"', '\\"path\\"').replaceAll('"mode"', '\\"mode\\"')
      .replaceAll('"/home/user/charts/chart.html"', '\\"/home/user/charts/chart.html\\"').replaceAll('"wide"', '\\"wide\\"'),
    `<pre>${sample}</pre>`,
    "`[Report](project-file:project-1)`",
    "Text \uE200 and \uE201 \uE202, with \uE000omni0\uE001 and \uE777.",
  ]) {
    assert.equal(hasCodexReferences(source), false, source);
    assert.equal(format(source), source);
  }
  assert.equal(format(`\`\`\`text\n${sample}\n\`\`\`\n\n${sample}`),
    `\`\`\`text\n${sample}\n\`\`\`\n\n[打开可视化：chart\\.html](</home/user/charts/chart.html>)`);
});

test("hides partial markers during streaming, preserves the original reply, and keeps adjacent formulas and prose", () => {
  const sample = figure("/chart.html");
  for (let length = 1; length < sample.length; length++) {
    const text = `正文 $x^2$ ${sample.slice(0, length)}`;
    assert.equal(format(text, true), "正文 $x^2$ ");
    assert.equal(shouldReplaceAssistant(text, true), true);
  }
  const text = `${sample} and $x^2$. Next line.\nAnother line.`;
  const item = { type: "assistant_message", text, messageId: "codex" } as const;
  assert.equal(assistantReplacement({ item, phase: "complete" }).items[0].data.text, text);
  assert.equal(findFormulas(format(text))[0]?.tex, "x^2");
  assert.match(format(text), /Next line\.\nAnother line\.$/);
  assert.equal(format("first\n\uE200visualize\uE202{"), "first\nreferenceUnavailable");
});

test("separates neighboring references while preserving tables and normal destinations", () => {
  const source = [
    "| Output | Next |", "| --- | --- |",
    `| ${figure("/weekly.html", "Week | 月")} | ${marker("cite", "turn0search1")}${figure("/trace.htm")} |`,
    "", "[Workspace HTML](/workspace/visualize:demo.html)",
  ].join("\n");
  const rendered = markdownParser.render(format(source));
  assert.match(rendered, /<td><a href="\/weekly\.html">打开可视化：Week \| 月<\/a><\/td>/);
  assert.match(rendered, /sourceUnavailable<a href="\/trace\.htm">/);
  assert.match(rendered, /href="\/workspace\/visualize:demo\.html"/);
  const definedLink = "[Notes][artifact]\n\n[artifact]: sandbox:/mnt/data/notes.txt";
  assert.equal(shouldReplaceAssistant(definedLink), true);
  assert.match(markdownParser.render(format(inlineReferenceLinks(definedLink))), /<p>ChatGPT: Notes<\/p>/);
});

test("renders fallback labels and visualization titles with brackets as text, not LaTeX", () => {
  const source = `${marker("cite", "turn0search1")} [Report](sandbox:/mnt/data/report.pdf) ${figure("/chart.html", "Chart [A] (detail)")} $x$`;
  const output = formatCodexReferences(source, (kind, title) => {
    if (kind === "sourceUnavailable") return "[Source unavailable]";
    if (kind === "chatResource") return `${title} (available in ChatGPT)`;
    return title ?? "";
  });
  assert.deepEqual(findFormulas(output).map(({ tex }) => tex), ["x"]);
  assert.match(markdownParser.render(output),
    /\[Source unavailable\] Report \(available in ChatGPT\) <a href="\/chart\.html">Chart \[A\] \(detail\)<\/a>/);
});

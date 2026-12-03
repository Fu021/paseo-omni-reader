const { execFile } = require("node:child_process");
const { readdir, readFile, stat } = require("node:fs/promises");
const { homedir } = require("node:os");
const { basename, extname, join, win32 } = require("node:path");
const { promisify } = require("node:util");
const { fromBufferPromise } = require("yauzl");

const execFileAsync = promisify(execFile);

const FONT_EXTENSIONS = new Set([".ttf", ".otf", ".ttc", ".otc"]);
const MAX_XML_ENTRY_BYTES = 8 * 1024 * 1024;
const MAX_XML_TOTAL_BYTES = 32 * 1024 * 1024;
const DEFAULT_MAX_FILE_BYTES = 48 * 1024 * 1024;
const DEFAULT_MAX_TOTAL_BYTES = 140 * 1024 * 1024;
const DEFAULT_MAX_FILES = 48;

const FILENAME_FAMILY_ALIASES = {
  times: "timesnewroman",
  timesbd: "timesnewroman",
  timesi: "timesnewroman",
  timesbi: "timesnewroman",
  arial: "arial",
  arialbd: "arial",
  ariali: "arial",
  arialbi: "arial",
  cour: "couriernew",
  courbd: "couriernew",
  couri: "couriernew",
  courbi: "couriernew",
  calibri: "calibri",
  calibrib: "calibri",
  calibrii: "calibri",
  calibriz: "calibri",
  calibril: "calibri",
  calibrili: "calibri",
  cambria: "cambria",
  cambriab: "cambria",
  cambriai: "cambria",
  cambriaz: "cambria",
  georgia: "georgia",
  georgiab: "georgia",
  georgiai: "georgia",
  georgiaz: "georgia",
  verdana: "verdana",
  verdanab: "verdana",
  verdanai: "verdana",
  verdanaz: "verdana",
  tahoma: "tahoma",
  tahomabd: "tahoma",
  trebuc: "trebuchetms",
  trebucbd: "trebuchetms",
  trebucit: "trebuchetms",
  trebucbi: "trebuchetms",
  consola: "consolas",
  consolab: "consolas",
  consolai: "consolas",
  consolaz: "consolas",
  simsun: "simsun",
  simsunb: "simsun",
  simhei: "simhei",
  msyh: "microsoftyahei",
  msyhbd: "microsoftyahei",
  msyhl: "microsoftyahei",
  simkai: "kaiti",
  simfang: "fangsong",
  deng: "dengxian",
  dengb: "dengxian",
  dengl: "dengxian",
  pingfang: "pingfangsc",
  songti: "songtisc",
  stsong: "stsong",
  stheiti: "stheiti",
  stkaiti: "stkaiti",
  stfangsong: "stfangsong",
};

const FONT_SUBSTITUTIONS = {
  timesnewroman: ["timesnewroman", "liberationserif", "caladea", "dejavuserif", "notoserif", "nimbusroman"],
  times: ["timesnewroman", "liberationserif", "caladea", "dejavuserif", "nimbusroman"],
  georgia: ["georgia", "liberationserif", "caladea", "dejavuserif"],
  cambria: ["cambria", "caladea", "liberationserif", "dejavuserif"],
  arial: ["arial", "liberationsans", "carlito", "dejavusans", "notosans", "nimbussans"],
  helvetica: ["helvetica", "arial", "liberationsans", "carlito", "dejavusans", "nimbussans"],
  calibri: ["calibri", "carlito", "liberationsans", "dejavusans"],
  verdana: ["verdana", "dejavusans", "liberationsans", "carlito"],
  tahoma: ["tahoma", "dejavusans", "liberationsans"],
  trebuchetms: ["trebuchetms", "liberationsans", "carlito", "dejavusans"],
  segoeui: ["segoeui", "liberationsans", "carlito", "dejavusans"],
  couriernew: ["couriernew", "liberationmono", "dejavusansmono", "notosansmono", "nimbusmono"],
  consolas: ["consolas", "liberationmono", "dejavusansmono", "notosansmono"],
  monaco: ["monaco", "liberationmono", "dejavusansmono"],
  menlo: ["menlo", "liberationmono", "dejavusansmono"],
  宋体: ["simsun", "宋体", "stsong", "songtisc", "notoserifcjksc", "notoserifsc", "sourcehanserifsc", "wqyzenhei"],
  simsun: ["simsun", "宋体", "stsong", "songtisc", "notoserifcjksc", "notoserifsc", "sourcehanserifsc"],
  新宋体: ["nsimsun", "simsun", "宋体", "songtisc", "notoserifcjksc", "notoserifsc"],
  nsimsun: ["nsimsun", "simsun", "宋体", "songtisc", "notoserifcjksc", "notoserifsc"],
  仿宋: ["fangsong", "仿宋", "stfangsong", "notoserifcjksc", "notoserifsc"],
  fangsong: ["fangsong", "仿宋", "stfangsong", "notoserifcjksc", "notoserifsc"],
  黑体: ["simhei", "黑体", "stheiti", "heitisc", "notosanscjksc", "notosanssc", "sourcehansanssc", "wqyzenhei"],
  simhei: ["simhei", "黑体", "stheiti", "heitisc", "notosanscjksc", "notosanssc", "sourcehansanssc", "wqyzenhei"],
  微软雅黑: ["microsoftyahei", "微软雅黑", "pingfangsc", "notosanscjksc", "notosanssc", "sourcehansanssc", "wqyzenhei"],
  microsoftyahei: ["microsoftyahei", "微软雅黑", "pingfangsc", "notosanscjksc", "notosanssc", "sourcehansanssc", "wqyzenhei"],
  等线: ["dengxian", "等线", "pingfangsc", "notosanscjksc", "notosanssc", "sourcehansanssc"],
  dengxian: ["dengxian", "等线", "pingfangsc", "notosanscjksc", "notosanssc", "sourcehansanssc"],
  苹方: ["pingfangsc", "苹方", "notosanscjksc", "notosanssc", "microsoftyahei"],
  pingfangsc: ["pingfangsc", "苹方", "notosanscjksc", "notosanssc", "microsoftyahei"],
  楷体: ["kaiti", "楷体", "stkaiti", "kaitisc", "notoserifcjksc"],
  kaiti: ["kaiti", "楷体", "stkaiti", "kaitisc", "notoserifcjksc"],
  notosanssc: ["notosanssc", "notosanscjksc", "sourcehansanssc", "microsoftyahei", "pingfangsc"],
  notoserifsc: ["notoserifsc", "notoserifcjksc", "sourcehanserifsc", "simsun", "songtisc"],
};

const CORE_BASELINE_FAMILIES = [
  "liberationserif",
  "liberationsans",
  "liberationmono",
  "carlito",
  "caladea",
  "dejavuserif",
  "dejavusans",
  "dejavusansmono",
  "timesnewroman",
  "arial",
  "couriernew",
  "notoserifcjksc",
  "notosanscjksc",
  "notoserifsc",
  "notosanssc",
  "simsun",
  "microsoftyahei",
  "pingfangsc",
  "songtisc",
  "wqyzenhei",
];

function normalizeFontKey(name) {
  return String(name || "")
    .trim()
    .toLowerCase()
    .replace(/[\s\-_'".,]+/g, "");
}

function decodeXmlEntities(text) {
  return text
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function isRelevantOfficeXml(fileName, extension) {
  const lower = fileName.toLowerCase();
  if (!lower.endsWith(".xml")) return false;
  if (extension === "docx") {
    return (
      lower === "word/document.xml" ||
      lower === "word/styles.xml" ||
      lower === "word/fonttable.xml" ||
      lower.startsWith("word/theme/") ||
      lower.startsWith("word/header") ||
      lower.startsWith("word/footer") ||
      lower === "word/footnotes.xml" ||
      lower === "word/endnotes.xml"
    );
  }
  if (extension === "pptx") {
    return (
      lower === "ppt/presentation.xml" ||
      lower.startsWith("ppt/slides/slide") ||
      lower.startsWith("ppt/slidelayouts/") ||
      lower.startsWith("ppt/slidemasters/") ||
      lower.startsWith("ppt/theme/")
    );
  }
  if (extension === "xlsx") {
    return (
      lower === "xl/styles.xml" ||
      lower === "xl/sharedstrings.xml" ||
      lower.startsWith("xl/worksheets/sheet") ||
      lower.startsWith("xl/theme/")
    );
  }
  return false;
}

function extractFontsFromXml(xml, out) {
  for (const tag of xml.matchAll(/<w:rFonts\b[^>]*>/g)) {
    for (const match of tag[0].matchAll(/\bw:(?:ascii|eastAsia|hAnsi|cs)="([^"]+)"/g)) {
      const name = decodeXmlEntities(match[1]).trim();
      if (name && !name.startsWith("+")) out.add(name);
    }
  }
  const patterns = [
    /<w:font\b[^>]*\bw:name="([^"]+)"/g,
    /\btypeface="([^"]+)"/g,
    /<name\b[^>]*\bval="([^"]+)"/g,
  ];
  for (const regex of patterns) {
    for (const match of xml.matchAll(regex)) {
      const name = decodeXmlEntities(match[1]).trim();
      if (name && !name.startsWith("+")) out.add(name);
    }
  }
}

async function extractDocumentFonts(content, extension) {
  const fonts = new Set();
  if (!Buffer.isBuffer(content) && !(content instanceof Uint8Array)) return fonts;
  if (!["docx", "pptx", "xlsx"].includes(String(extension || "").toLowerCase())) return fonts;

  const buffer = Buffer.isBuffer(content) ? content : Buffer.from(content);
  const archive = await fromBufferPromise(buffer, { lazyEntries: true, validateEntrySizes: true }).catch(() => null);
  if (!archive) return fonts;

  let totalBytes = 0;
  try {
    for await (const entry of archive.eachEntry()) {
      if (!isRelevantOfficeXml(entry.fileName, extension.toLowerCase())) continue;
      if (entry.uncompressedSize > MAX_XML_ENTRY_BYTES) continue;
      if (totalBytes + entry.uncompressedSize > MAX_XML_TOTAL_BYTES) break;
      totalBytes += entry.uncompressedSize;
      const stream = await archive.openReadStreamPromise(entry);
      const chunks = [];
      for await (const chunk of stream) chunks.push(chunk);
      extractFontsFromXml(Buffer.concat(chunks).toString("utf8"), fonts);
    }
  } catch {
    return fonts;
  } finally {
    archive.close();
  }
  return fonts;
}

function systemFontDirectories(platform = process.platform, env = process.env) {
  const home = env.HOME || env.USERPROFILE || homedir();
  if (platform === "linux") {
    return [
      "/usr/share/fonts",
      "/usr/local/share/fonts",
      home ? join(home, ".local", "share", "fonts") : "",
      home ? join(home, ".fonts") : "",
    ].filter(Boolean);
  }
  if (platform === "darwin") {
    return [
      "/System/Library/Fonts",
      "/Library/Fonts",
      home ? join(home, "Library", "Fonts") : "",
    ].filter(Boolean);
  }
  if (platform === "win32") {
    return [
      win32.join(env.WINDIR || env.SystemRoot || "C:\\Windows", "Fonts"),
      env.LOCALAPPDATA ? win32.join(env.LOCALAPPDATA, "Microsoft", "Windows", "Fonts") : "",
    ].filter(Boolean);
  }
  return [];
}

function systemFontPaths(platform = process.platform, env = process.env) {
  const paths = [];
  if (platform === "linux") {
    const linuxGroups = [
      [
        ["/usr/share/fonts/truetype/liberation", "/usr/share/fonts/liberation-serif", "/usr/share/fonts/liberation", "/usr/local/share/fonts"],
        ["LiberationSerif-Regular.ttf", "LiberationSerif-Bold.ttf", "LiberationSerif-Italic.ttf", "LiberationSerif-BoldItalic.ttf"],
      ],
      [
        ["/usr/share/fonts/truetype/liberation", "/usr/share/fonts/liberation-sans", "/usr/share/fonts/liberation", "/usr/local/share/fonts"],
        ["LiberationSans-Regular.ttf", "LiberationSans-Bold.ttf", "LiberationSans-Italic.ttf", "LiberationSans-BoldItalic.ttf"],
      ],
      [
        ["/usr/share/fonts/truetype/liberation", "/usr/share/fonts/liberation-mono", "/usr/share/fonts/liberation", "/usr/local/share/fonts"],
        ["LiberationMono-Regular.ttf", "LiberationMono-Bold.ttf", "LiberationMono-Italic.ttf", "LiberationMono-BoldItalic.ttf"],
      ],
      [
        ["/usr/share/fonts/truetype/dejavu", "/usr/share/fonts/dejavu"],
        [
          "DejaVuSerif.ttf", "DejaVuSerif-Bold.ttf", "DejaVuSerif-Italic.ttf", "DejaVuSerif-BoldItalic.ttf",
          "DejaVuSans.ttf", "DejaVuSans-Bold.ttf", "DejaVuSans-Oblique.ttf", "DejaVuSans-BoldOblique.ttf",
          "DejaVuSansMono.ttf", "DejaVuSansMono-Bold.ttf", "DejaVuSansMono-Oblique.ttf", "DejaVuSansMono-BoldOblique.ttf",
        ],
      ],
      [
        ["/usr/share/fonts/truetype/crosextra", "/usr/share/fonts/google-crosextra-carlito"],
        ["Carlito-Regular.ttf", "Carlito-Bold.ttf", "Carlito-Italic.ttf", "Carlito-BoldItalic.ttf"],
      ],
      [
        ["/usr/share/fonts/truetype/crosextra", "/usr/share/fonts/google-crosextra-caladea"],
        ["Caladea-Regular.ttf", "Caladea-Bold.ttf", "Caladea-Italic.ttf", "Caladea-BoldItalic.ttf"],
      ],
    ];
    for (const [directories, files] of linuxGroups) {
      for (const directory of directories) {
        for (const file of files) paths.push(join(directory, file));
      }
    }
  } else if (platform === "darwin") {
    const directory = "/System/Library/Fonts/Supplemental";
    for (const file of [
      "Times New Roman.ttf", "Times New Roman Bold.ttf", "Times New Roman Italic.ttf", "Times New Roman Bold Italic.ttf",
      "Arial.ttf", "Arial Bold.ttf", "Arial Italic.ttf", "Arial Bold Italic.ttf",
      "Courier New.ttf", "Courier New Bold.ttf", "Courier New Italic.ttf", "Courier New Bold Italic.ttf",
      "Georgia.ttf", "Georgia Bold.ttf", "Georgia Italic.ttf", "Georgia Bold Italic.ttf",
      "Verdana.ttf", "Verdana Bold.ttf", "Verdana Italic.ttf", "Verdana Bold Italic.ttf",
      "Tahoma.ttf", "Tahoma Bold.ttf",
      "Trebuchet MS.ttf", "Trebuchet MS Bold.ttf", "Trebuchet MS Italic.ttf", "Trebuchet MS Bold Italic.ttf",
    ]) {
      paths.push(join(directory, file));
    }
  } else if (platform === "win32") {
    const directory = win32.join(env.WINDIR || env.SystemRoot || "C:\\Windows", "Fonts");
    for (const file of [
      "times.ttf", "timesbd.ttf", "timesi.ttf", "timesbi.ttf",
      "arial.ttf", "arialbd.ttf", "ariali.ttf", "arialbi.ttf",
      "cour.ttf", "courbd.ttf", "couri.ttf", "courbi.ttf",
      "calibri.ttf", "calibrib.ttf", "calibrii.ttf", "calibriz.ttf", "calibril.ttf", "calibrili.ttf",
      "cambria.ttc", "cambriab.ttf", "cambriai.ttf", "cambriaz.ttf",
      "georgia.ttf", "georgiab.ttf", "georgiai.ttf", "georgiaz.ttf",
      "verdana.ttf", "verdanab.ttf", "verdanai.ttf", "verdanaz.ttf",
      "tahoma.ttf", "tahomabd.ttf",
      "trebuc.ttf", "trebucbd.ttf", "trebucit.ttf", "trebucbi.ttf",
      "consola.ttf", "consolab.ttf", "consolai.ttf", "consolaz.ttf",
    ]) {
      paths.push(win32.join(directory, file));
    }
  }
  return [...new Set(paths)];
}

async function discoverViaFcList() {
  try {
    const { stdout } = await execFileAsync(
      "fc-list",
      ["--format=%{family}\t%{style}\t%{file}\n"],
      { timeout: 2_000, maxBuffer: 8 * 1024 * 1024, encoding: "utf8" },
    );
    const byPath = new Map();
    for (const line of stdout.split(/\r?\n/)) {
      if (!line) continue;
      const [rawFamilies, rawStyles, filePath] = line.split("\t");
      if (!filePath || !FONT_EXTENSIONS.has(extname(filePath).toLowerCase())) continue;
      const existing = byPath.get(filePath) || { path: filePath, families: new Set(), styles: new Set() };
      for (const fam of (rawFamilies || "").split(",")) {
        const key = normalizeFontKey(fam);
        if (key) existing.families.add(key);
      }
      for (const sty of (rawStyles || "").split(",")) {
        const s = sty.trim().toLowerCase();
        if (s) existing.styles.add(s);
      }
      byPath.set(filePath, existing);
    }
    return [...byPath.values()].map((entry) => ({
      path: entry.path,
      families: [...entry.families],
      styles: [...entry.styles],
    }));
  } catch {
    return null;
  }
}

async function walkFontDirectories(directories, maxDepth = 6) {
  const results = [];
  const seenDirs = new Set();
  const seenFiles = new Set();

  async function walk(dir, depth) {
    if (depth > maxDepth || seenDirs.has(dir)) return;
    seenDirs.add(dir);
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const fullPath = join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(fullPath, depth + 1);
      } else if (entry.isFile() || entry.isSymbolicLink()) {
        if (!FONT_EXTENSIONS.has(extname(entry.name).toLowerCase())) continue;
        if (seenFiles.has(fullPath)) continue;
        seenFiles.add(fullPath);
        results.push(inferFontEntryFromPath(fullPath));
      }
    }
  }

  for (const directory of directories) {
    await walk(directory, 0);
  }
  return results;
}

function inferFontEntryFromPath(filePath) {
  const stem = basename(filePath, extname(filePath));
  const lowerStem = stem.toLowerCase();
  const families = new Set();

  const alias = FILENAME_FAMILY_ALIASES[lowerStem];
  if (alias) families.add(alias);

  const stripped = stem.replace(/(?:[-_\s]+(?:Regular|Bold|Italic|Oblique|BoldItalic|Bold Italic|BoldOblique|Light|Thin|Medium|SemiBold|ExtraLight|Black))+$/i, "");
  const normStripped = normalizeFontKey(stripped);
  if (normStripped) families.add(normStripped);

  const normFull = normalizeFontKey(stem);
  if (normFull) families.add(normFull);

  const styles = new Set();
  if (/bold\s*italic|bold\s*oblique|bi$|z$/i.test(lowerStem)) styles.add("bold italic");
  else if (/bold|bd$/i.test(lowerStem)) styles.add("bold");
  else if (/italic|oblique|i$|it$/i.test(lowerStem)) styles.add("italic");
  else if (/thin|extralight|light|medium|semibold|black|heavy/i.test(lowerStem)) styles.add("other");
  else styles.add("regular");

  return {
    path: filePath,
    families: [...families],
    styles: [...styles],
  };
}

async function discoverSystemFonts({ platform = process.platform, env = process.env, useFcList = true } = {}) {
  if (platform === "linux" && useFcList) {
    const fcEntries = await discoverViaFcList();
    if (fcEntries && fcEntries.length > 0) return fcEntries;
  }
  return walkFontDirectories(systemFontDirectories(platform, env));
}

function isCoreStyle(styles) {
  if (!styles || styles.length === 0) return true;
  return styles.some((s) => s === "regular" || s === "bold" || s === "italic" || s === "bold italic" || s === "roman" || s === "book");
}

function selectSystemFonts(discovered, requestedFonts = []) {
  const directTargets = new Set();
  const subTargets = new Set();

  for (const raw of requestedFonts) {
    const key = normalizeFontKey(raw);
    if (!key) continue;
    directTargets.add(key);
    const subs = FONT_SUBSTITUTIONS[key];
    if (subs) {
      for (const sub of subs) subTargets.add(sub);
    }
  }

  const baselineTargets = new Set(CORE_BASELINE_FAMILIES);
  const tier1 = [];
  const tier2 = [];
  const tier3 = [];
  const seen = new Set();

  for (const entry of discovered) {
    if (!entry || !entry.path || seen.has(entry.path)) continue;
    const families = entry.families || [];
    const coreStyle = isCoreStyle(entry.styles);

    const matchesDirect = families.some((f) => directTargets.has(f));
    const matchesSub = families.some((f) => subTargets.has(f));
    const matchesBaseline = families.some((f) => baselineTargets.has(f));

    if (matchesDirect) {
      seen.add(entry.path);
      tier1.push({ entry, score: coreStyle ? 0 : 1 });
    } else if (matchesSub && coreStyle) {
      seen.add(entry.path);
      tier2.push({ entry, score: 0 });
    } else if (matchesBaseline && coreStyle) {
      seen.add(entry.path);
      tier3.push({ entry, score: 0 });
    }
  }

  tier1.sort((a, b) => a.score - b.score);
  return [...tier1, ...tier2, ...tier3].map((item) => item.entry.path);
}

async function readSelectedFonts(paths, {
  maxFileBytes = DEFAULT_MAX_FILE_BYTES,
  maxTotalBytes = DEFAULT_MAX_TOTAL_BYTES,
  maxFiles = DEFAULT_MAX_FILES,
} = {}) {
  const buffers = [];
  let totalBytes = 0;

  for (const filePath of paths) {
    if (buffers.length >= maxFiles || totalBytes >= maxTotalBytes) break;
    try {
      const info = await stat(filePath);
      if (!info.isFile() || info.size <= 0 || info.size > maxFileBytes) continue;
      if (totalBytes + info.size > maxTotalBytes) continue;
      const buf = await readFile(filePath);
      totalBytes += buf.byteLength;
      buffers.push(buf);
    } catch {
      // Ignore unreadable or vanished font files
    }
  }
  return buffers;
}

async function loadFontsForDocument(content, extension, options = {}) {
  const [requestedFonts, discovered] = await Promise.all([
    extractDocumentFonts(content, extension),
    discoverSystemFonts(options),
  ]);
  const selectedPaths = selectSystemFonts(discovered, [...requestedFonts]);
  return readSelectedFonts(selectedPaths, options);
}

module.exports = {
  CORE_BASELINE_FAMILIES,
  DEFAULT_MAX_FILE_BYTES,
  DEFAULT_MAX_FILES,
  DEFAULT_MAX_TOTAL_BYTES,
  FONT_SUBSTITUTIONS,
  discoverSystemFonts,
  extractDocumentFonts,
  inferFontEntryFromPath,
  loadFontsForDocument,
  normalizeFontKey,
  readSelectedFonts,
  selectSystemFonts,
  systemFontDirectories,
  systemFontPaths,
};

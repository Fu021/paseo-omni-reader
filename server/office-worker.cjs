const { readFile } = require("node:fs/promises");
const { join, win32 } = require("node:path");

const fontName = "NotoSansSC-Regular.otf";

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

async function readSystemFonts(platform = process.platform, env = process.env) {
  const loaded = await Promise.all(
    systemFontPaths(platform, env).map((path) => readFile(path).catch(() => null)),
  );
  return loaded.filter(Boolean);
}

async function readInput(size) {
  if (!Number.isSafeInteger(size) || size <= 0) throw new Error("Invalid Office input size.");
  const content = Buffer.allocUnsafe(size);
  let offset = 0;
  for await (const chunk of process.stdin) {
    if (offset + chunk.byteLength > size) throw new Error("Invalid Office input size.");
    offset += chunk.copy(content, offset);
  }
  if (offset !== size) throw new Error("Incomplete Office input.");
  return content;
}

async function renderOffice() {
  const [, , extension, size] = process.argv;
  const [content, bundledFont, systemFonts] = await Promise.all([
    readInput(Number(size)),
    readFile(join(__dirname, "generated", fontName)),
    readSystemFonts(),
  ]);
  const { Office2PdfConverter } = require("../vendor/office2pdf/office2pdf.cjs");
  const converter = new Office2PdfConverter();
  for (const font of systemFonts) {
    try {
      converter.registerFont(font);
    } catch {}
  }
  converter.registerFont(bundledFont);
  converter.setLastResortFontFamily("Noto Sans SC");
  const result = converter.convertToPdf(content, extension);
  try {
    process.stdout.write(result.pdf);
  } finally {
    result.free();
  }
}

if (require.main === module) {
  renderOffice().catch(() => {
    process.exitCode = 1;
  });
}

module.exports = { systemFontPaths };

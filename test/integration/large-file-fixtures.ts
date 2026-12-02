import { open } from "node:fs/promises";
import { pdfFileLimit } from "../../shared/file-limits";

const MiB = 1024 * 1024;

export async function writeLargeText(path: string, target: number, start: string, body: string, end: string) {
  const file = await open(path, "w");
  const chunk = Buffer.from(body.repeat(Math.floor(MiB / Buffer.byteLength(body))));
  try {
    await file.writeFile(start);
    const remaining = target - Buffer.byteLength(start + end);
    for (let written = 0; written + chunk.length < remaining; written += chunk.length) await file.writeFile(chunk);
    await file.writeFile(end);
  } finally {
    await file.close();
  }
}

export async function writeScans(path: string) {
  const file = await open(path, "w");
  const pages = 8;
  const width = 3200;
  const height = Math.floor((pdfFileLimit - MiB) / (pages * width * 3));
  const pixels = Buffer.alloc(width * height * 3);
  const offsets = [0];
  let size = 0;
  const write = async (value: string | Buffer) => {
    await file.writeFile(value);
    size += typeof value === "string" ? Buffer.byteLength(value) : value.byteLength;
  };
  const object = async (value: string | (string | Buffer)[]) => {
    const number = offsets.length;
    offsets.push(size);
    await write(`${number} 0 obj\n`);
    for (const part of typeof value === "string" ? [value] : value) await write(part);
    await write("\nendobj\n");
  };
  try {
    await write("%PDF-1.4\n");
    await object("<< /Type /Catalog /Pages 2 0 R >>");
    await object(`<< /Type /Pages /Count ${pages} /Kids [${Array.from({ length: pages }, (_, index) => `${4 + index * 3} 0 R`).join(" ")}] >>`);
    await object("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
    for (let page = 1; page <= pages; page++) {
      const number = offsets.length;
      const contents = `q 620 0 0 540 0 40 cm /Scan Do Q\n0 0 0 rg BT /F1 24 Tf 20 600 Td (Scan page ${page}) Tj ET`;
      await object(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 620 640] /Contents ${number + 1} 0 R
        /Resources << /XObject << /Scan ${number + 2} 0 R >> /Font << /F1 3 0 R >> >> >>`);
      await object(`<< /Length ${contents.length} >>\nstream\n${contents}\nendstream`);
      pixels.fill(40 + page * 18);
      pixels.fill(210 - page * 15, Math.floor(pixels.length / 3));
      await object([`<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height}
        /ColorSpace /DeviceRGB /BitsPerComponent 8 /Length ${pixels.length} >>\nstream\n`, pixels, "\nendstream"]);
    }
    const xref = size;
    await write(`xref\n0 ${offsets.length}\n0000000000 65535 f \n${offsets.slice(1).map((offset) =>
      `${String(offset).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  } finally {
    await file.close();
  }
  return pages;
}

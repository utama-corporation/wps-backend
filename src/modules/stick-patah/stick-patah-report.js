const sharp = require("sharp");
const { generateReportPdf } = require("../../core/utils/pdf/report-generator");
const svc = require("./stick-patah-service");
const cfg = require("./stick-patah-config");

/* ============================================================
 * Laporan SO Stick Patah (per SO) dan Rangkuman Stick Patah (per tahun),
 * HTML -> PDF lewat report-generator (puppeteer), tanpa report microservice.
 * Format mengikuti "FORMAT STICK PATAH" dari user.
 * ==========================================================*/

const esc = (v) =>
  String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const pad = (n) => String(n).padStart(2, "0");
const BULAN = ["Januari", "Februari", "Maret", "April", "Mei", "Juni", "Juli", "Agustus", "September", "Oktober", "November", "Desember"];

function fmtTanggal(iso) {
  const [y, m, d] = String(iso).split("-").map(Number);
  return `${d} ${BULAN[m - 1]} ${y}`;
}
const fmtWaktu = (d) =>
  `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;

const num = (n) => (Number(n) || 0).toLocaleString("id-ID");

function footer(printedBy, title) {
  return `
    <div style="width:100%;font-size:6pt;font-family:Arial,sans-serif;color:#000;padding:0 10mm;display:flex;justify-content:space-between;">
      <span>${esc(title)} · Dicetak oleh ${esc(printedBy || "-")} pada ${esc(fmtWaktu(new Date()))}</span>
      <span>Halaman <span class="pageNumber"></span> dari <span class="totalPages"></span></span>
    </div>`;
}

const BASE_CSS = `
  * { box-sizing: border-box; }
  body { margin: 0; font-family: Arial, sans-serif; font-size: 9pt; color: #000; }
  h1 { margin: 0 0 2mm; text-align: center; font-size: 12pt; }
  .sub { margin: 0 0 5mm; text-align: center; font-size: 9pt; }
  table { width: 100%; border-collapse: collapse; }
  th, td { border: 1px solid #000; padding: 3px 5px; }
  th { background: #f1f1f1; text-align: center; }
  .c { text-align: center; }
  .b { font-weight: 700; }
  .tot td { font-weight: 700; background: #f7f7f7; }
`;

/* ---------------- Laporan SO Stick Patah ---------------- */

/** Foto dikecilkan dulu agar PDF tetap ringan. */
async function fotoDataUri(key) {
  const buf = await svc.readFoto(key);
  if (!buf) return null;
  try {
    const small = await sharp(buf).resize({ width: 640, withoutEnlargement: true }).jpeg({ quality: 70 }).toBuffer();
    return `data:image/jpeg;base64,${small.toString("base64")}`;
  } catch {
    return null;
  }
}

function soHtml(so, fotoBlocks) {
  const cols = cfg.WARNA.map((w) => w.kolom.toLowerCase());
  const rows = so.rows;
  const total = Object.fromEntries(cols.map((c) => [c, rows.reduce((s, r) => s + (r[c] || 0), 0)]));
  const body = rows
    .map((r, i) => {
      const isi = cols.some((c) => r[c] > 0);
      return `<tr>
        <td class="c">${i + 1}</td>
        <td>${esc(r.nama)}</td>
        ${cols.map((c) => `<td class="c${r[c] > 0 ? " b" : ""}">${num(r[c])}</td>`).join("")}
        <td class="c${isi ? " b" : ""}">${esc(r.keterangan || (isi ? "Patah" : "-"))}</td>
      </tr>`;
    })
    .join("");
  const ket = cfg.KETERANGAN_WARNA.map((k, i) => `<tr><td style="border:0;width:6mm;vertical-align:top">${i + 1}</td><td style="border:0">${esc(k)}</td></tr>`).join("");
  const foto = fotoBlocks.length
    ? fotoBlocks
        .map(
          (b) => `<div class="divisi">
            <div class="dn">${esc(b.nama)}</div>
            <div class="grid">${b.uris
              .map((u) => (u ? `<img src="${u}" />` : `<div class="miss">Foto tidak dapat dimuat</div>`))
              .join("")}</div>
          </div>`,
        )
        .join("")
    : `<p style="color:#555">Belum ada foto dokumentasi.</p>`;

  return `<!doctype html><html><head><meta charset="utf-8"/><style>
    ${BASE_CSS}
    .meta { margin: 0 0 4mm; }
    .ket { margin: 4mm 0 6mm; }
    h2 { font-size: 10pt; margin: 6mm 0 3mm; }
    .divisi { page-break-inside: avoid; margin: 0 0 5mm; }
    .dn { font-weight: 700; margin: 0 0 2mm; }
    .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 3mm; }
    .grid img { width: 100%; height: 66mm; object-fit: contain; background: #f3f3f3; border: 1px solid #999; }
    .miss { height: 66mm; border: 1px dashed #999; display: flex; align-items: center; justify-content: center; color: #777; }
  </style></head><body>
    <h1>Hasil SO Stick Patah dan Pendek</h1>
    <p class="sub">Periode ${esc(fmtTanggal(so.tanggal))} · ${esc(so.noStickPatah)}</p>
    ${so.catatan ? `<p class="meta">Catatan: ${esc(so.catatan)}</p>` : ""}
    <table>
      <thead><tr>
        <th style="width:7mm">No</th><th>Divisi</th>
        ${cfg.WARNA.map((w) => `<th style="width:16mm">${esc(w.nama)}</th>`).join("")}
        <th style="width:30mm">Keterangan</th>
      </tr></thead>
      <tbody>
        ${body}
        <tr class="tot"><td colspan="2" class="c">TOTAL</td>${cols.map((c) => `<td class="c">${num(total[c])}</td>`).join("")}<td></td></tr>
      </tbody>
    </table>
    <div class="ket"><div class="b">Keterangan:</div><table style="width:auto">${ket}</table></div>
    <h2>Dokumentasi Foto Stick Patah</h2>
    ${foto}
  </body></html>`;
}

/** @returns {Promise<Buffer>} PDF satu SO; `no` atau `tanggal` (SO terakhir s.d. tanggal itu). */
async function generateSo({ no, tanggal } = {}, printedBy) {
  const noSo = no ? String(no) : await svc.findNoByTanggal(tanggal);
  const so = await svc.get(noSo, { withUrls: false });
  const fotoBlocks = [];
  for (const r of so.rows) {
    if (!r.foto.length) continue;
    fotoBlocks.push({ nama: r.nama, uris: await Promise.all(r.foto.map((f) => fotoDataUri(f.objectKey))) });
  }
  return generateReportPdf(soHtml(so, fotoBlocks), {
    format: "A4",
    orientation: "portrait",
    title: `SO Stick Patah ${so.noStickPatah}`,
    margin: { top: "12mm", right: "10mm", bottom: "14mm", left: "10mm" },
    footerTemplate: footer(printedBy, `SO Stick Patah ${so.noStickPatah}`),
  });
}

/* ---------------- Rangkuman Stick Patah ---------------- */

const WARNA_HEAD = {
  HITAM: { bg: "#000000", fg: "#ffffff" },
  MERAH: { bg: "#C00000", fg: "#ffffff" },
  KUNING: { bg: "#FFD966", fg: "#000000" },
  HIJAU: { bg: "#2E7D32", fg: "#ffffff" },
  BIRU: { bg: "#1565C0", fg: "#ffffff" },
};

/**
 * Kolom rangkuman: kelompok warna dari config, ditambah divisi lain yang
 * ternyata punya data warna itu; warna di luar config yang berisi data ikut
 * sebagai kelompok baru. Nilai: data[bulan][kodeDivisi][kolomWarna].
 */
function buildGroups(rows) {
  const data = {};
  for (const r of rows) {
    data[r.Bulan] ??= {};
    data[r.Bulan][r.KodeDivisi] = r;
  }
  const ada = (warna, kode) => rows.some((r) => r.KodeDivisi === kode && (r[warna.kolom] || 0) > 0);
  const groups = [];
  for (const w of cfg.WARNA) {
    const base = cfg.RANGKUMAN.find((g) => g.warna === w.kode)?.divisi ?? [];
    const extra = cfg.DIVISI.map((d) => d.kode).filter((k) => !base.includes(k) && ada(w, k));
    const kodes = [...base, ...extra];
    if (!kodes.length) continue;
    groups.push({
      warna: w,
      divisi: kodes.map((k) => cfg.divisiByKode.get(k) ?? { kode: k, singkat: k, nama: k }),
    });
  }
  const val = (bulan, kode, kolom) => data[bulan]?.[kode]?.[kolom] || 0;
  return { groups, val };
}

/** Grafik batang berkelompok per warna: x = divisi, batang = bulan berisi data. */
function chartSvg(group, val) {
  const months = BULAN.map((_, i) => i + 1).filter((m) => group.divisi.some((d) => val(m, d.kode, group.warna.kolom) > 0));
  if (!months.length) return `<p style="color:#555">Tidak ada stick ${esc(group.warna.nama.toLowerCase())} patah tahun ini.</p>`;
  const PALETTE = ["#257de0", "#f47230", "#00b894", "#f2a600", "#ee7fac", "#008a17", "#6a4ce2", "#ec4647", "#8d6e63", "#455a64", "#9e9d24", "#00838f"];
  const W = 1000, H = 230, left = 34, right = 10, top = 22, bottom = 44;
  const max = Math.max(1, ...group.divisi.flatMap((d) => months.map((m) => val(m, d.kode, group.warna.kolom))));
  const step = Math.max(1, Math.ceil(max / 4));
  const niceMax = step * 4;
  const slot = (W - left - right) / group.divisi.length;
  const barW = Math.min(16, (slot * 0.8) / months.length);
  const y = (v) => top + (H - top - bottom) * (1 - v / niceMax);
  const grid = [0, 1, 2, 3, 4]
    .map((f) => {
      const v = step * f;
      return `<line x1="${left}" x2="${W - right}" y1="${y(v)}" y2="${y(v)}" stroke="#e3e3e3"/><text x="${left - 4}" y="${y(v) + 3}" font-size="9" text-anchor="end" fill="#666">${v}</text>`;
    })
    .join("");
  const bars = group.divisi
    .map((d, i) => {
      const x0 = left + slot * i + (slot - barW * months.length) / 2;
      const b = months
        .map((m, j) => {
          const v = val(m, d.kode, group.warna.kolom);
          if (!v) return "";
          const x = x0 + j * barW;
          return `<rect x="${x + 0.5}" y="${y(v)}" width="${barW - 1}" height="${y(0) - y(v)}" fill="${PALETTE[(m - 1) % PALETTE.length]}"/><text x="${x + barW / 2}" y="${y(v) - 3}" font-size="8" text-anchor="middle">${v}</text>`;
        })
        .join("");
      return `${b}<text x="${left + slot * i + slot / 2}" y="${H - bottom + 14}" font-size="9" text-anchor="middle">${esc(d.singkat)}</text>`;
    })
    .join("");
  const legend = months
    .map((m, j) => `<rect x="${left + j * 90}" y="${H - 16}" width="9" height="9" fill="${PALETTE[(m - 1) % PALETTE.length]}"/><text x="${left + j * 90 + 13}" y="${H - 8}" font-size="9">${BULAN[m - 1]}</text>`)
    .join("");
  return `<svg viewBox="0 0 ${W} ${H}" width="100%" xmlns="http://www.w3.org/2000/svg">${grid}<line x1="${left}" x2="${W - right}" y1="${y(0)}" y2="${y(0)}" stroke="#999"/>${bars}${legend}</svg>`;
}

function rangkumanHtml(tahun, rows) {
  const { groups, val } = buildGroups(rows);
  const head1 = groups
    .map((g) => {
      const c = WARNA_HEAD[g.warna.kode] || { bg: "#ddd", fg: "#000" };
      return `<th colspan="${g.divisi.length}" style="background:${c.bg};color:${c.fg}">${esc(g.warna.nama.toUpperCase())}</th>`;
    })
    .join("");
  const head2 = groups.flatMap((g) => g.divisi.map((d) => `<th>${esc(d.singkat)}</th>`)).join("");
  const cell = (v) => `<td class="c${v ? " b" : ""}">${v ? num(v) : ""}</td>`;
  const body = BULAN.map(
    (b, i) => `<tr><td>${b}</td>${groups.flatMap((g) => g.divisi.map((d) => cell(val(i + 1, d.kode, g.warna.kolom)))).join("")}</tr>`,
  ).join("");
  const total = groups
    .flatMap((g) => g.divisi.map((d) => BULAN.reduce((s, _, i) => s + val(i + 1, d.kode, g.warna.kolom), 0)))
    .map((v) => `<td class="c">${num(v)}</td>`)
    .join("");
  const charts = groups
    .map((g) => `<div class="chart"><div class="ct">Stick ${esc(g.warna.nama)}</div>${chartSvg(g, val)}</div>`)
    .join("");

  return `<!doctype html><html><head><meta charset="utf-8"/><style>
    ${BASE_CSS}
    body { font-size: 8pt; }
    th, td { padding: 3px 3px; }
    th { font-size: 7.5pt; }
    h2 { font-size: 10pt; margin: 7mm 0 2mm; }
    .chart { page-break-inside: avoid; margin: 0 0 5mm; }
    .ct { font-weight: 700; margin: 0 0 1mm; }
  </style></head><body>
    <h1>Rangkuman Stick Patah Berdasarkan Periode Bulan</h1>
    <p class="sub">Tahun ${esc(tahun)}</p>
    ${
      groups.length
        ? `<table>
      <thead><tr><th rowspan="2" style="width:22mm">Bulan</th>${head1}</tr><tr>${head2}</tr></thead>
      <tbody>${body}<tr class="tot"><td>TOTAL</td>${total}</tr></tbody>
    </table>
    <h2>Grafik</h2>
    ${charts}`
        : `<p>Belum ada data SO Stick Patah tahun ${esc(tahun)}.</p>`
    }
  </body></html>`;
}

/** @returns {Promise<Buffer>} PDF rangkuman per bulan untuk satu tahun. */
async function generateRangkuman({ year, tahun } = {}, printedBy) {
  const y = year ?? tahun;
  const rows = await svc.rangkuman(y);
  return generateReportPdf(rangkumanHtml(Number(y), rows), {
    format: "A4",
    orientation: "landscape",
    title: `Rangkuman Stick Patah ${y}`,
    margin: { top: "10mm", right: "8mm", bottom: "12mm", left: "8mm" },
    footerTemplate: footer(printedBy, `Rangkuman Stick Patah ${y}`),
  });
}

module.exports = { generateSo, generateRangkuman, _test: { soHtml, rangkumanHtml, buildGroups } };

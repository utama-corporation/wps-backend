const { generateReportPdf } = require("../../core/utils/pdf/report-generator");

const esc = (v) =>
  String(v ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

const angka = (v) => Number(v) || 0;
const desimal = (v) => String(angka(v)).replace(".", ",");
const tanggal = (v) => {
  const [y, m, d] = String(v || "").slice(0, 10).split("-");
  return y && m && d ? `${d}-${m}-${y}` : esc(v);
};

function rupiah(v) {
  const [whole, cents] = angka(v).toFixed(2).split(".");
  return `Rp ${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ".")},${cents}`;
}

function catatan(r) {
  return r.keterangan
    ? `<tr class="catatan"><td colspan="8">${esc(r.keterangan)}</td></tr>`
    : "";
}

function barisKolom(r, no = r.no) {
  return `
      <tr>
        <td class="c">${no}</td>
        <td>${tanggal(r.tanggal)}</td>
        <td class="c">${desimal(r.tebal)}</td>
        <td class="r">${r.tingkatPendek || "-"}</td>
        <td class="r">${r.upahPendek ? rupiah(r.upahPendek) : "-"}</td>
        <td class="r">${r.tingkatPanjang || "-"}</td>
        <td class="r">${r.upahPanjang ? rupiah(r.upahPanjang) : "-"}</td>
        <td class="r bold">${rupiah(r.totalUpah)}</td>
      </tr>`;
}

const tabelHeader = `
    <thead><tr>
      <th style="width:5%">No</th>
      <th style="width:9%">Tgl</th>
      <th style="width:7%">Tebal</th>
      <th style="width:15%">Total Tingkat Feet<br>(1, 2, 2.5, 3, 3.5, 4)</th>
      <th style="width:15%">Upah Tingkat Feet<br>(1,2, 2.5, 3, 3.5, 4)</th>
      <th style="width:14%">Total Tingkat Feet<br>(3, 3.5, 4, 4.5)</th>
      <th style="width:16%">Upah Tingkat Feet<br>(3, 3.5, 4, 4.5)</th>
      <th style="width:19%">Total Upah</th>
    </tr></thead>`;

/** Satu grup Stick By: nama kru di atas, lalu tabel baris tanggal + tebal dan subtotal. */
function blokGroup(g) {
  const tampil = new Set();
  return `
    <div class="group">${esc(g.nama)}</div>
    <table>${tabelHeader}<tbody>
      ${g.rows
        .map((r) => {
          const no = tampil.has(r.tanggal) ? "" : r.no;
          tampil.add(r.tanggal);
          return barisKolom(r, no) + catatan(r);
        })
        .join("")}
      <tr class="subtotal">
        <td colspan="3">Subtotal ${esc(g.nama)}</td>
        <td class="r">${g.total.tingkatPendek}</td>
        <td class="r">${rupiah(g.total.upahPendek)}</td>
        <td class="r">${g.total.tingkatPanjang}</td>
        <td class="r">${rupiah(g.total.upahPanjang)}</td>
        <td class="r">${rupiah(g.total.totalUpah)}</td>
      </tr>
    </tbody></table>`;
}

function buildHtml({ awal, akhir, groups = [] }) {
  return `<!doctype html>
<html><head><meta charset="utf-8"><style>
  @page { size: A4 portrait; }
  body { font-family: Arial, sans-serif; font-size: 7pt; color: #283c33; margin: 0; }
  h1 { font-size: 13pt; color: #17382f; margin: 0 0 2mm; text-align: center; }
  .periode { font-size: 8pt; color: #555; margin-bottom: 3mm; text-align: center; }
  table { width: 100%; border-collapse: collapse; }
  thead { display: table-header-group; }
  tr { page-break-inside: avoid; }
  th { background: #17382f; color: #fff; font-size: 6.5pt; padding: 1.8mm 1mm; text-align: center; border-left: 1px solid #cfd8d2; }
  th:first-child, td:first-child { border-left: 0; }
  td { border-bottom: 1px solid #e3dfd6; border-left: 1px solid #e3dfd6; padding: 1.2mm 1mm; }
  .c { text-align: center; } .r { text-align: right; } .bold { font-weight: bold; }
  .group { background: #e7efe9; color: #17382f; font-weight: bold; padding: 2mm 1.5mm; margin-top: 2mm; text-align: center; }
  .subtotal td { background: #f5efe7; font-weight: bold; }
  .catatan td { color: #b45309; background: #fffbeb; font-size: 6.5pt; padding: 0.6mm 1mm; }
  .kosong { text-align: center; color: #6c746b; padding: 8mm; }
</style></head><body>
  <h1>Rangkuman Upah Kru Stick</h1>
  <div class="periode">Periode: ${tanggal(awal)} s/d ${tanggal(akhir)}</div>
  ${groups.length ? groups.map(blokGroup).join("") : '<div class="kosong">Tidak ada label dengan upah pada periode ini.</div>'}
</body></html>`;
}

async function generate({ awal, akhir, groups, printedBy }) {
  const html = buildHtml({ awal, akhir, groups });
  const footerTemplate = `
    <div style="width:100%;font-size:7pt;font-family:Arial,sans-serif;color:#555;
                padding:0 8mm;display:flex;justify-content:space-between;align-items:center;">
      <span>Print by ${esc(printedBy || "-")}</span>
      <span>WPS - Rangkuman Upah Kru Stick</span>
      <span>Halaman <span class="pageNumber"></span> dari <span class="totalPages"></span></span>
    </div>`;
  return generateReportPdf(html, {
    format: "A4",
    orientation: "portrait",
    title: "WPS - Rangkuman Upah Kru Stick",
    margin: { top: "10mm", right: "6mm", bottom: "12mm", left: "6mm" },
    footerTemplate,
    printedBy,
  });
}

module.exports = { esc, rupiah, buildHtml, generate };

/**
 * Laporan Outstanding PO Sawn Timber (PDF) per tanggal.
 * Data dari SP dbo.SP_LapOutstandingPOSawnTimber; tampilan mengikuti laporan Sawn Timber
 * di report service (judul tengah, subjudul tanggal, tabel bergaris selang-seling, footer halaman).
 */
const moment = require("moment");
const { sql, poolPromise } = require("../../core/config/db");
const { generateReportPdf } = require("../../core/utils/pdf/report-generator");

const httpError = (statusCode, message) => Object.assign(new Error(message), { statusCode });

const esc = (v) =>
  String(v ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

const BULAN = ["Januari", "Februari", "Maret", "April", "Mei", "Juni", "Juli", "Agustus", "September", "Oktober", "November", "Desember"];
const tglPanjang = (ymd) => {
  const [y, m, d] = ymd.split("-").map(Number);
  return `${String(d).padStart(2, "0")} ${BULAN[m - 1]} ${y}`;
};
// Tanpa nol di belakang koma: 100.0000 -> "100", 29.4364 tetap "29.4364", 83.50 -> "83.5".
const angka = (n, maxDesimal) => String(Number(Number(n || 0).toFixed(maxDesimal)));
const ton = (n) => angka(n, 4);
const persen = (kirim, target) => (target > 0 ? `${angka((kirim / target) * 100, 1)}%` : "-");

/** Gabungkan baris SP (per PO + jenis) menjadi satu baris per Supplier + Jenis Kayu. */
function gabungPerSupplierJenis(rows) {
  const map = new Map();
  for (const r of rows) {
    const key = `${r.Supplier ?? ""}|${r.JenisKayu ?? ""}`;
    const cur = map.get(key) || { Supplier: r.Supplier ?? "-", JenisKayu: r.JenisKayu ?? "-", target: 0, kirim: 0, sisa: 0 };
    cur.target += Number(r.TargetTon) || 0;
    cur.kirim += Number(r.TotalTerkirim) || 0;
    cur.sisa += Number(r.OutstandingTon) || 0;
    map.set(key, cur);
  }
  return [...map.values()].sort(
    (a, b) => a.Supplier.localeCompare(b.Supplier) || a.JenisKayu.localeCompare(b.JenisKayu),
  );
}

const CSS = `
  * { box-sizing: border-box; }
  body { margin: 0; font-family: "Noto Serif", serif; font-size: 10px; line-height: 1.2; color: #000; }
  .report-title { text-align: center; margin: 0; font-size: 14px; font-weight: bold; }
  .report-subtitle { text-align: center; margin: 2px 0 8px 0; font-size: 10px; color: #555; }
  table { width: 100%; border-collapse: collapse; margin-bottom: 6px; }
  thead { display: table-header-group; }
  tr { page-break-inside: avoid; }
  th, td { border: 1px solid #666; padding: 3px 4px; vertical-align: middle; }
  th { text-align: center; font-weight: 700; background: #fff; }
  td.center { text-align: center; }
  td.number { text-align: right; font-family: "Calibri", "DejaVu Sans", sans-serif; }
  .row-odd td { background: #c9d1df; }
  .row-even td { background: #eef2f8; }
  .subtotal-row td { font-weight: 700; background: #f6f7fb; }
`;

function buildHtml(tanggal, rows) {
  const total = rows.reduce(
    (t, r) => ({ target: t.target + r.target, kirim: t.kirim + r.kirim, sisa: t.sisa + r.sisa }),
    { target: 0, kirim: 0, sisa: 0 },
  );
  const body = rows
    .map(
      (r, i) => `<tr class="${i % 2 === 0 ? "row-odd" : "row-even"}">
        <td class="center">${i + 1}</td>
        <td>${esc(r.Supplier)}</td>
        <td>${esc(r.JenisKayu)}</td>
        <td class="number">${ton(r.target)}</td>
        <td class="number">${ton(r.kirim)}</td>
        <td class="number">${ton(r.sisa)}</td>
        <td class="number">${persen(r.kirim, r.target)}</td>
      </tr>`,
    )
    .join("");
  const footerRow = rows.length
    ? `<tr class="subtotal-row">
        <td class="number" colspan="3">Total :</td>
        <td class="number">${ton(total.target)}</td>
        <td class="number">${ton(total.kirim)}</td>
        <td class="number">${ton(total.sisa)}</td>
        <td class="number">${persen(total.kirim, total.target)}</td>
      </tr>`
    : `<tr><td class="center" colspan="7">Tidak ada data.</td></tr>`;

  return `<!doctype html><html lang="id"><head><meta charset="utf-8"/><style>${CSS}</style></head><body>
    <h1 class="report-title">Laporan Outstanding PO Sawn Timber</h1>
    <p class="report-subtitle">Per Tanggal ${tglPanjang(tanggal)}</p>
    <table>
      <thead><tr>
        <th style="width:34px">No</th><th>Supplier</th><th>Jenis Kayu</th>
        <th>Target PO (Ton)</th><th>Total Kirim (Ton)</th><th>Outstanding (Ton)</th><th style="width:60px">Persen</th>
      </tr></thead>
      <tbody>${body}${footerRow}</tbody>
    </table>
  </body></html>`;
}

/** @returns {Promise<Buffer>} */
async function generate(query, printedBy) {
  const tanggal = String(query.tanggal || "").trim() || moment().format("YYYY-MM-DD");
  if (!moment(tanggal, "YYYY-MM-DD", true).isValid()) {
    throw httpError(422, "Parameter tanggal harus berformat YYYY-MM-DD");
  }
  const pool = await poolPromise;
  const result = await pool
    .request()
    .input("Tanggal", sql.Date, tanggal)
    .execute("dbo.SP_LapOutstandingPOSawnTimber");

  const html = buildHtml(tanggal, gabungPerSupplierJenis(result.recordset || []));
  const dicetak = `Dicetak oleh: ${esc(printedBy || "sistem")} pada ${moment().format("DD-MM-YYYY HH:mm")}`;
  return generateReportPdf(html, {
    margin: { top: "18mm", right: "10mm", bottom: "18mm", left: "10mm" },
    footerTemplate: `
      <div style="width:100%;font-size:8px;font-family:'Noto Serif',serif;font-style:italic;
                  padding:0 10mm;display:flex;justify-content:space-between;">
        <span>${dicetak}</span>
        <span>Halaman <span class="pageNumber"></span> dari <span class="totalPages"></span></span>
      </div>`,
  });
}

module.exports = { generate, buildHtml, gabungPerSupplierJenis };

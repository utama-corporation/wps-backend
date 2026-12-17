/**
 * Laporan Reproses dan Repair (PDF) per periode dan proses produksi.
 *
 * Output tiap produksi dibagi empat kelompok: Bagus, Afkir, Repair, Reproses.
 * Persentase = kubik kelompok / kubik seluruh output produksi itu, jadi untuk
 * satu nomor produksi keempat kelompok berjumlah 100%.
 *
 * Pengelompokan (urutan pemeriksaan):
 *  - Afkir    : tabel <Proses>Produksi_Reject atau label IsReject.
 *  - Repair   : label IsRepair.
 *  - Reproses : label IsReproses atau label Reproses lama
 *               (<Proses>ProduksiOutputReproses).
 *  - Bagus    : sisanya, termasuk label "hasil dari reproses".
 * Patokannya hanya checklist di label. Grade tidak ikut menentukan: MISS TEBAL
 * atau BELAH tanpa checklist tetap Bagus.
 *
 * Kubik mengikuti SPWps_LapProduksi* (dipotong 4 desimal per baris detail).
 * Tabel reject tidak menyimpan nomor label dan SPK (tampil "-") serta jenis kayu; jenisnya diambil dari label
 * output produksi yang sama.
 */
const moment = require("moment");
const { sql, poolPromise } = require("../../core/config/db");
const { generateReportPdf } = require("../../core/utils/pdf/report-generator");

const httpError = (statusCode, message) => Object.assign(new Error(message), { statusCode });

const PROSES = {
  s4s: { nama: "S4S", prefix: "S4SProduksi", outputs: [["S4SProduksiOutput", "S4S", "NoS4S"]] },
  fj: { nama: "Finger Joint", prefix: "FJProduksi", outputs: [["FJProduksiOutput", "FJ", "NoFJ"]] },
  moulding: {
    nama: "Moulding",
    prefix: "MouldingProduksi",
    outputs: [["MouldingProduksiOutput", "Moulding", "NoMoulding"], ["MouldingProduksiOutputReproses", "Reproses", "NoReproses"]],
  },
  laminating: { nama: "Laminating", prefix: "LaminatingProduksi", outputs: [["LaminatingProduksiOutput", "Laminating", "NoLaminating"]] },
  ccakhir: {
    nama: "Cross Cut Akhir",
    prefix: "CCAkhirProduksi",
    outputs: [["CCAkhirProduksiOutput", "CCAkhir", "NoCCAkhir"], ["CCAkhirProduksiOutputS4S", "S4S", "NoS4S"]],
  },
  sanding: { nama: "Sanding", prefix: "SandingProduksi", outputs: [["SandingProduksiOutput", "Sanding", "NoSanding"]] },
  packing: {
    nama: "Packing",
    prefix: "PackingProduksi",
    outputs: [["PackingProduksiOutput", "BarangJadi", "NoBJ"], ["PackingProduksiOutputReproses", "Reproses", "NoReproses"]],
  },
};
const KELOMPOK = ["Bagus", "Afkir", "Repair", "Reproses"];
const MAKS_HARI = 366;

const faktor = (a) =>
  `CASE WHEN ${a}.IdUOMTblLebar = 3 THEN 645.16 ELSE 1 END * CASE WHEN ${a}.IdUOMPanjang = 4 THEN 304.8 ELSE 1 END`;

/** Satu cabang UNION untuk tabel output berlabel. */
function outputSql(prefix, [junction, label, no]) {
  const bj = label === "BarangJadi"; // tanpa kolom UOM
  const lama = label === "Reproses"; // label Reproses lama: selalu reproses
  const kelompok = lama
    ? "'Reproses'"
    : `CASE WHEN H.IsReject = 1 THEN 'Afkir'
            WHEN H.IsRepair = 1 THEN 'Repair'
            WHEN H.IsReproses = 1 THEN 'Reproses'
            ELSE 'Bagus' END`;
  return `
    SELECT P.NoProduksi, P.Tanggal, ${kelompok} AS Kelompok, H.${no} AS NoLabel, H.NoSPK, J.Jenis, D.Tebal, D.Lebar, D.Panjang, D.JmlhBatang,
           ROUND(D.Tebal*D.Lebar*D.Panjang*D.JmlhBatang/1000000000${bj ? "" : ` * ${faktor("H")}`}, 4, 1) AS Kubik
    FROM dbo.${prefix}_h P
    INNER JOIN dbo.${junction} O ON O.NoProduksi = P.NoProduksi
    INNER JOIN dbo.${label}_h H ON H.${no} = O.${no}
    INNER JOIN dbo.${label}_d D ON D.${no} = H.${no}
    LEFT JOIN dbo.MstJenisKayu J ON J.IdJenisKayu = H.IdJenisKayu
    WHERE P.Tanggal BETWEEN @awal AND @akhir`;
}

function prosesSql(p) {
  return `
  WITH X AS (
    ${p.outputs.map((o) => outputSql(p.prefix, o)).join("\n    UNION ALL\n")}
    UNION ALL
    SELECT P.NoProduksi, P.Tanggal, 'Afkir', NULL, NULL, NULL, R.Tebal, R.Lebar, R.Panjang, R.JmlhBatang,
           ISNULL(R.M3, ROUND(R.Tebal*R.Lebar*R.Panjang*R.JmlhBatang/1000000000 * ${faktor("R")}, 4, 1))
    FROM dbo.${p.prefix}_h P
    INNER JOIN dbo.${p.prefix}_Reject R ON R.NoProduksi = P.NoProduksi
    WHERE P.Tanggal BETWEEN @awal AND @akhir
  )
  SELECT NoProduksi, CONVERT(varchar(10), Tanggal, 23) AS Tanggal, Kelompok, NoLabel, RTRIM(NoSPK) AS NoSPK, RTRIM(Jenis) AS Jenis,
         CAST(Tebal AS float) AS Tebal, CAST(Lebar AS float) AS Lebar, CAST(Panjang AS float) AS Panjang,
         SUM(JmlhBatang) AS Pcs, CAST(SUM(Kubik) AS float) AS Kubik
  FROM X
  GROUP BY NoProduksi, Tanggal, Kelompok, NoLabel, RTRIM(NoSPK), RTRIM(Jenis), Tebal, Lebar, Panjang
  ORDER BY Tanggal, NoProduksi, NoLabel, Jenis, Tebal, Lebar, Panjang;`;
}

/**
 * Susun baris SQL satu proses menjadi empat tabel.
 * Tiap produksi: baris per label + total; persen terhadap seluruh output produksi.
 */
function susun(rows) {
  const jenis = new Map();
  const totalProduksi = new Map();
  let total = 0;
  for (const r of rows) {
    const kubik = Number(r.Kubik) || 0;
    total += kubik;
    totalProduksi.set(r.NoProduksi, (totalProduksi.get(r.NoProduksi) || 0) + kubik);
    if (r.Jenis) jenis.set(r.NoProduksi, (jenis.get(r.NoProduksi) || new Set()).add(r.Jenis));
  }
  const persen = (v, t) => (t > 0 ? (v / t) * 100 : null);
  const tabel = KELOMPOK.map((nama) => {
    const grup = new Map();
    for (const r of rows.filter((x) => x.Kelompok === nama)) {
      const g = grup.get(r.NoProduksi) || { noProduksi: r.NoProduksi, tanggal: r.Tanggal, baris: [], pcs: 0, kubik: 0 };
      const pcs = Number(r.Pcs) || 0;
      const kubik = Number(r.Kubik) || 0;
      g.baris.push({
        noLabel: r.NoLabel || "-",
        noSpk: r.NoSPK || "-",
        jenis: r.Jenis || [...(jenis.get(r.NoProduksi) || [])].join(", ") || "-",
        tebal: r.Tebal, lebar: r.Lebar, panjang: r.Panjang, pcs, kubik,
      });
      g.pcs += pcs;
      g.kubik += kubik;
      g.persen = persen(g.kubik, totalProduksi.get(r.NoProduksi));
      grup.set(r.NoProduksi, g);
    }
    const produksi = [...grup.values()];
    const pcs = produksi.reduce((s, g) => s + g.pcs, 0);
    const kubik = produksi.reduce((s, g) => s + g.kubik, 0);
    return { nama, produksi, pcs, kubik, persen: persen(kubik, total) };
  });
  return { tabel, pcs: tabel.reduce((s, t) => s + t.pcs, 0), kubik: total, jumlahProduksi: totalProduksi.size };
}

const esc = (v) =>
  String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const angka = (v, min, max = min) =>
  (Number(v) || 0).toLocaleString("id-ID", { minimumFractionDigits: min, maximumFractionDigits: max });
const teksPersen = (v) => (v === null || v === undefined ? "-" : `${angka(v, 2)}%`);
const BULAN = ["Januari", "Februari", "Maret", "April", "Mei", "Juni", "Juli", "Agustus", "September", "Oktober", "November", "Desember"];
const tgl = (ymd) => {
  const [y, m, d] = ymd.split("-").map(Number);
  return `${String(d).padStart(2, "0")} ${BULAN[m - 1]} ${y}`;
};

const CSS = `
  * { box-sizing: border-box; }
  body { margin: 0; font-family: "Noto Serif", serif; font-size: 10px; line-height: 1.25; color: #000; }
  .report-title { text-align: center; margin: 0; font-size: 14px; }
  .report-subtitle { text-align: center; margin: 2px 0 10px; color: #555; }
  .proses + .proses { page-break-before: always; }
  h2 { font-size: 12px; margin: 0 0 6px; }
  h3 { font-size: 11px; margin: 12px 0 4px; page-break-after: avoid; }
  table { width: 100%; border-collapse: collapse; table-layout: fixed; }
  thead { display: table-header-group; }
  tr { page-break-inside: avoid; }
  .grup { page-break-inside: avoid; }
  th, td { border: 1px solid #666; padding: 3px 5px; vertical-align: top; overflow-wrap: anywhere; }
  th { font-weight: 700; text-align: center; background: #fff; vertical-align: middle; }
  .n { text-align: right; font-family: "Calibri", "DejaVu Sans", sans-serif; }
  .kepala td { font-weight: 700; background: #eef2f8; }
  .kepala span { font-weight: 400; margin-left: 8px; }
  .kepala { page-break-after: avoid; }
  .sub td { font-weight: 700; }
  .total td { font-weight: 700; background: #c9d1df; }
  .rekap { width: 60%; }
  .kosong { text-align: center; color: #555; }
  .tanpa-data { border: 1px solid #666; padding: 3px 5px; color: #555; }
`;
const KOLOM = `<colgroup><col style="width:12%"/><col style="width:17%"/><col style="width:7%"/><col style="width:7%"/><col style="width:9%"/><col style="width:9%"/><col style="width:12%"/><col style="width:15%"/><col style="width:12%"/></colgroup>
  <thead><tr><th>No. Label</th><th>Jenis Kayu</th><th>Tebal</th><th>Lebar</th><th>Panjang</th><th>Pcs</th><th>Kubik (m³)</th><th>No. SPK</th><th>Persentase</th></tr></thead>`;

function grupHtml(g, barisTotal) {
  const kepala = `<tr class="kepala"><td colspan="9">${esc(g.noProduksi)} <span>${g.tanggal.split("-").reverse().join("-")}</span></td></tr>`;
  const baris = g.baris.map(
    (b) => `<tr><td>${esc(b.noLabel)}</td><td>${esc(b.jenis)}</td><td class="n">${angka(b.tebal, 0, 2)}</td><td class="n">${angka(b.lebar, 0, 2)}</td>
      <td class="n">${angka(b.panjang, 0, 2)}</td><td class="n">${angka(b.pcs, 0)}</td><td class="n">${angka(b.kubik, 4)}</td><td>${esc(b.noSpk)}</td><td></td></tr>`,
  );
  // Persentase hanya per nomor produksi: kubik kelompok ini / seluruh output produksi.
  baris.push(`<tr class="sub"><td colspan="5">Total ${esc(g.noProduksi)}</td><td class="n">${angka(g.pcs, 0)}</td>
      <td class="n">${angka(g.kubik, 4)}</td><td></td><td class="n">${teksPersen(g.persen)}</td></tr>`);
  // Total tabel ikut produksi terakhir supaya tidak sendirian di halaman baru.
  if (barisTotal) baris.push(barisTotal);
  // Grup panjang boleh terpotong halaman supaya tidak menyisakan halaman kosong.
  return `<tbody class="${g.baris.length <= 25 ? "grup" : ""}">${kepala}${baris.join("")}</tbody>`;
}

function prosesHtml({ nama, data }) {
  const rekap = data.tabel
    .map((t) => `<tr><td>${t.nama}</td><td class="n">${angka(t.pcs, 0)}</td><td class="n">${angka(t.kubik, 4)}</td><td class="n">${teksPersen(t.persen)}</td></tr>`)
    .join("");
  const tabel = data.tabel
    .map((t) => {
      if (!t.produksi.length) return `<h3>${t.nama}</h3><div class="tanpa-data">Tidak ada data.</div>`;
      const total = `<tr class="total"><td colspan="5">Total ${t.nama}</td><td class="n">${angka(t.pcs, 0)}</td>
        <td class="n">${angka(t.kubik, 4)}</td><td></td><td class="n">${teksPersen(t.persen)}</td></tr>`;
      const akhir = t.produksi.length - 1;
      return `<h3>${t.nama}</h3><table>${KOLOM}${t.produksi.map((g, i) => grupHtml(g, i === akhir ? total : "")).join("")}</table>`;
    })
    .join("");
  return `<section class="proses"><h2>Proses ${esc(nama)}: ${angka(data.jumlahProduksi, 0)} nomor produksi</h2>
    <table class="rekap"><thead><tr><th>Output</th><th>Pcs</th><th>Kubik (m³)</th><th>Persentase</th></tr></thead>
    <tbody>${rekap}<tr class="total"><td>Total output</td><td class="n">${angka(data.pcs, 0)}</td><td class="n">${angka(data.kubik, 4)}</td><td class="n">${data.kubik > 0 ? "100,00%" : "-"}</td></tr></tbody></table>
    ${tabel}</section>`;
}

function buildHtml({ awal, akhir, proses }) {
  const isi = proses.length
    ? proses.map(prosesHtml).join("")
    : '<p class="kosong">Tidak ada produksi pada periode dan proses yang dipilih.</p>';
  return `<!doctype html><html lang="id"><head><meta charset="utf-8"/><style>${CSS}</style></head><body>
    <h1 class="report-title">Laporan Reproses dan Repair</h1>
    <p class="report-subtitle">Dari ${tgl(awal)} s/d ${tgl(akhir)}</p>${isi}</body></html>`;
}

/** Validasi filter; `proses` kosong atau "semua" = semua proses. */
function bacaFilter(query) {
  const awal = String(query.start_date || "").trim();
  const akhir = String(query.end_date || "").trim();
  for (const [nama, v] of [["start_date", awal], ["end_date", akhir]]) {
    if (!moment(v, "YYYY-MM-DD", true).isValid()) throw httpError(422, `Parameter ${nama} harus berformat YYYY-MM-DD`);
  }
  if (awal > akhir) throw httpError(422, "Dari Tanggal tidak boleh setelah Sampai Tanggal");
  if (moment(akhir).diff(moment(awal), "days") >= MAKS_HARI) throw httpError(422, "Rentang tanggal paling lama 1 tahun");
  const proses = String(query.proses || "semua").trim().toLowerCase();
  if (proses !== "semua" && !Object.hasOwn(PROSES, proses)) throw httpError(422, "Proses produksi tidak dikenal");
  return { awal, akhir, kunci: proses === "semua" ? Object.keys(PROSES) : [proses] };
}

async function ambil({ awal, akhir, kunci }) {
  const pool = await poolPromise;
  const hasil = await Promise.all(
    kunci.map(async (k) => {
      const res = await pool.request().input("awal", sql.Date, awal).input("akhir", sql.Date, akhir).query(prosesSql(PROSES[k]));
      return { nama: PROSES[k].nama, data: susun(res.recordset || []) };
    }),
  );
  return hasil.filter((p) => p.data.jumlahProduksi > 0);
}

/** @returns {Promise<Buffer>} */
async function generate(query, printedBy) {
  const filter = bacaFilter(query);
  const html = buildHtml({ ...filter, proses: await ambil(filter) });
  return generateReportPdf(html, {
    margin: { top: "14mm", right: "10mm", bottom: "16mm", left: "10mm" },
    footerTemplate: `
      <div style="width:100%;font-size:8px;font-family:'Noto Serif',serif;font-style:italic;
                  padding:0 10mm;display:flex;justify-content:space-between;">
        <span>Dicetak oleh: ${esc(printedBy || "sistem")} pada ${moment().format("DD-MM-YYYY HH:mm")}</span>
        <span>Halaman <span class="pageNumber"></span> dari <span class="totalPages"></span></span>
      </div>`,
  });
}

module.exports = { generate, buildHtml, susun, bacaFilter, prosesSql, ambil, PROSES };

/**
 * Laporan Reproses dan Repair (PDF) per periode dan proses produksi.
 *
 * Output dibagi empat box: Bagus, Reproses, Repair, Afkir. Di dalam tiap box ada
 * satu tabel per SPK, berisi label yang dikelompokkan per nomor produksi.
 * Persentase dihitung di dalam SPK-nya: kubik kelompok / seluruh output SPK itu
 * (baris total SPK) atau / output SPK itu di produksi tersebut (baris total
 * produksi). Satu produksi bisa berisi beberapa SPK.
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
 * Tabel reject tidak menyimpan nomor label dan SPK. Jenis kayu dan grade dari reject
 * itu sendiri (dialog Reject); reject lama tanpa jenis memakai jenis label output
 * produksi yang sama; SPK-nya ikut produksi bila hanya satu SPK,
 * selain itu masuk "Tanpa SPK" (tidak diberi persentase).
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
const KELOMPOK = ["Bagus", "Reproses", "Repair", "Afkir"]; // urutan tampil
const TANPA_SPK = "Tanpa SPK";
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
    SELECT P.NoProduksi, P.Tanggal, ${kelompok} AS Kelompok, H.${no} AS NoLabel, H.NoSPK, J.Jenis, ${bj ? "NULL" : "G.NamaGrade"} AS Grade, D.Tebal, D.Lebar, D.Panjang, D.JmlhBatang,
           ROUND(D.Tebal*D.Lebar*D.Panjang*D.JmlhBatang/1000000000${bj ? "" : ` * ${faktor("H")}`}, 4, 1) AS Kubik
    FROM dbo.${prefix}_h P
    INNER JOIN dbo.${junction} O ON O.NoProduksi = P.NoProduksi
    INNER JOIN dbo.${label}_h H ON H.${no} = O.${no}
    INNER JOIN dbo.${label}_d D ON D.${no} = H.${no}
    LEFT JOIN dbo.MstJenisKayu J ON J.IdJenisKayu = H.IdJenisKayu
    ${bj ? "" : "LEFT JOIN dbo.MstGrade G ON G.IdGrade = H.IdGrade"}
    WHERE P.Tanggal BETWEEN @awal AND @akhir`;
}

function prosesSql(p) {
  return `
  WITH X AS (
    ${p.outputs.map((o) => outputSql(p.prefix, o)).join("\n    UNION ALL\n")}
    UNION ALL
    SELECT P.NoProduksi, P.Tanggal, 'Afkir', NULL, R.NoSPK, RJ.Jenis, RG.NamaGrade, R.Tebal, R.Lebar, R.Panjang, R.JmlhBatang,
           ISNULL(R.M3, ROUND(R.Tebal*R.Lebar*R.Panjang*R.JmlhBatang/1000000000 * ${faktor("R")}, 4, 1))
    FROM dbo.${p.prefix}_h P
    INNER JOIN dbo.${p.prefix}_Reject R ON R.NoProduksi = P.NoProduksi
    LEFT JOIN dbo.MstJenisKayu RJ ON RJ.IdJenisKayu = R.IdJenisKayu
    LEFT JOIN dbo.MstGrade RG ON RG.IdGrade = R.IdGrade
    WHERE P.Tanggal BETWEEN @awal AND @akhir
  )
  SELECT NoProduksi, CONVERT(varchar(10), Tanggal, 23) AS Tanggal, Kelompok, NoLabel, RTRIM(NoSPK) AS NoSPK, RTRIM(Jenis) AS Jenis, RTRIM(Grade) AS Grade,
         CAST(Tebal AS float) AS Tebal, CAST(Lebar AS float) AS Lebar, CAST(Panjang AS float) AS Panjang,
         SUM(JmlhBatang) AS Pcs, CAST(SUM(Kubik) AS float) AS Kubik
  FROM X
  GROUP BY NoProduksi, Tanggal, Kelompok, NoLabel, RTRIM(NoSPK), RTRIM(Jenis), RTRIM(Grade), Tebal, Lebar, Panjang
  ORDER BY Tanggal, NoProduksi, NoLabel, Jenis, Grade, Tebal, Lebar, Panjang;`;
}

const jumlah = (rows, k) => rows.reduce((s, r) => s + (Number(r[k]) || 0), 0);
const persen = (v, t) => (t > 0 ? (v / t) * 100 : null);
const kelompokkan = (rows, kunci) => {
  const m = new Map();
  for (const r of rows) {
    const k = kunci(r);
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(r);
  }
  return m;
};

/** SPK terbaru dulu, lalu yang bukan nomor (mis. LOKAL), "Tanpa SPK" terakhir. */
function urutSpk(a, b) {
  const nilai = (s) => (s === TANPA_SPK ? 2 : /^\d/.test(s) ? 0 : 1);
  return nilai(a) - nilai(b) || b.localeCompare(a);
}

/** Lengkapi baris reject dengan jenis dan SPK dari label produksi yang sama. */
function lengkapi(rows) {
  const hasil = [];
  for (const isi of kelompokkan(rows, (r) => r.NoProduksi).values()) {
    const spk = [...new Set(isi.map((r) => r.NoSPK).filter(Boolean))];
    const jenis = [...new Set(isi.map((r) => r.Jenis).filter(Boolean))].join(", ") || "-";
    for (const r of isi) {
      hasil.push({ ...r, Jenis: r.Jenis || jenis, NoSPK: r.NoSPK || (r.NoLabel || spk.length !== 1 ? TANPA_SPK : spk[0]) });
    }
  }
  return hasil;
}

/** Susun baris SQL satu proses: ringkasan per SPK, lalu empat box berisi tabel per SPK. */
function susun(mentah) {
  const rows = lengkapi(mentah);
  const total = jumlah(rows, "Kubik");
  const perSpk = kelompokkan(rows, (r) => r.NoSPK);
  const daftarSpk = [...perSpk.keys()].sort(urutSpk);

  const spk = daftarSpk.map((no) => {
    const isi = perSpk.get(no);
    const kubik = jumlah(isi, "Kubik");
    return {
      no, kubik,
      kelompok: KELOMPOK.map((nama) => {
        const v = jumlah(isi.filter((r) => r.Kelompok === nama), "Kubik");
        return { nama, kubik: v, persen: no === TANPA_SPK ? null : persen(v, kubik) };
      }),
    };
  });

  const tabel = KELOMPOK.map((nama) => {
    const isiBox = rows.filter((r) => r.Kelompok === nama);
    const kubikBox = jumlah(isiBox, "Kubik");
    return {
      nama, pcs: jumlah(isiBox, "Pcs"), kubik: kubikBox, persen: persen(kubikBox, total),
      spk: [...kelompokkan(isiBox, (r) => r.NoSPK)]
        .sort(([a], [b]) => urutSpk(a, b))
        .map(([no, isi]) => {
          const seluruh = perSpk.get(no);
          const bagi = (v, t) => (no === TANPA_SPK ? null : persen(v, t));
          const kubik = jumlah(isi, "Kubik");
          return {
            no, pcs: jumlah(isi, "Pcs"), kubik, persen: bagi(kubik, jumlah(seluruh, "Kubik")),
            produksi: [...kelompokkan(isi, (r) => r.NoProduksi)].map(([noProduksi, baris]) => ({
              noProduksi,
              tanggal: baris[0].Tanggal,
              pcs: jumlah(baris, "Pcs"),
              kubik: jumlah(baris, "Kubik"),
              persen: bagi(jumlah(baris, "Kubik"), jumlah(seluruh.filter((r) => r.NoProduksi === noProduksi), "Kubik")),
              baris: baris.map((r) => ({
                noLabel: r.NoLabel || "-", jenis: r.Jenis, grade: r.Grade || "-", tebal: r.Tebal, lebar: r.Lebar, panjang: r.Panjang,
                pcs: Number(r.Pcs) || 0, kubik: Number(r.Kubik) || 0,
              })),
            })),
          };
        }),
    };
  });
  return { spk, tabel, pcs: jumlah(rows, "Pcs"), kubik: total, jumlahProduksi: new Set(rows.map((r) => r.NoProduksi)).size };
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
  table { width: 100%; border-collapse: collapse; table-layout: fixed; }
  thead { display: table-header-group; }
  tr, .grup { page-break-inside: avoid; }
  th, td { border: 1px solid #777; padding: 3px 5px; vertical-align: middle; overflow-wrap: anywhere; }
  th { font-weight: 700; text-align: center; background: #fff; }
  .n { text-align: right; font-family: "Calibri", "DejaVu Sans", sans-serif; }
  .kepala td { font-weight: 700; background: #f3f5f9; }
  .kepala span { font-weight: 400; margin-left: 8px; }
  .kepala { page-break-after: avoid; }
  .sub td { font-weight: 700; }
  .total td { font-weight: 700; background: #c9d1df; }
  .kotak { border: 2px solid #333; margin-top: 14px; padding: 0 8px 8px; -webkit-box-decoration-break: clone; box-decoration-break: clone; }
  .judul { margin: 0 -8px; padding: 5px 8px; background: #333; color: #fff; display: flex; justify-content: space-between; font-size: 11px; page-break-after: avoid; }
  h4 { font-size: 13px; font-weight: 800; margin: 11px 0 4px; padding: 2px 0 2px 6px; border-left: 4px solid #333; page-break-after: avoid; }
  h4 span { font-size: 11px; font-weight: 400; margin-left: 6px; color: #444; }
  .kosong { text-align: center; color: #555; }
  .kotak .kosong { text-align: left; margin: 8px 0 0; }
`;
const KOLOM = `<colgroup><col style="width:12%"/><col style="width:15%"/><col style="width:14%"/><col style="width:8%"/><col style="width:8%"/><col style="width:9%"/><col style="width:9%"/><col style="width:13%"/><col style="width:12%"/></colgroup>
  <thead><tr><th>No. Label</th><th>Jenis Kayu</th><th>Grade</th><th>Tebal</th><th>Lebar</th><th>Panjang</th><th>Pcs</th><th>Kubik (m³)</th><th>Persentase</th></tr></thead>`;
const judulSpk = (no) => (no === TANPA_SPK ? no : `SPK ${no}`);

function grupHtml(g, barisTotal) {
  const kepala = `<tr class="kepala"><td colspan="9">${esc(g.noProduksi)} <span>${g.tanggal.split("-").reverse().join("-")}</span></td></tr>`;
  const baris = g.baris.map(
    (b) => `<tr><td>${esc(b.noLabel)}</td><td>${esc(b.jenis)}</td><td>${esc(b.grade)}</td><td class="n">${angka(b.tebal, 0, 2)}</td><td class="n">${angka(b.lebar, 0, 2)}</td>
      <td class="n">${angka(b.panjang, 0, 2)}</td><td class="n">${angka(b.pcs, 0)}</td><td class="n">${angka(b.kubik, 4)}</td><td></td></tr>`,
  );
  baris.push(`<tr class="sub"><td colspan="6">Total ${esc(g.noProduksi)}</td><td class="n">${angka(g.pcs, 0)}</td>
      <td class="n">${angka(g.kubik, 4)}</td><td class="n">${teksPersen(g.persen)}</td></tr>`);
  // Total SPK ikut produksi terakhir supaya tidak sendirian di halaman baru.
  if (barisTotal) baris.push(barisTotal);
  // Grup panjang boleh terpotong halaman supaya tidak menyisakan halaman kosong.
  return `<tbody class="${g.baris.length <= 25 ? "grup" : ""}">${kepala}${baris.join("")}</tbody>`;
}

function spkHtml(s, buyer) {
  const total = `<tr class="total"><td colspan="6">Total ${esc(judulSpk(s.no))}</td><td class="n">${angka(s.pcs, 0)}</td>
    <td class="n">${angka(s.kubik, 4)}</td><td class="n">${teksPersen(s.persen)}</td></tr>`;
  const akhir = s.produksi.length - 1;
  const nama = buyer.get(s.no);
  return `<h4>${esc(judulSpk(s.no))}${nama ? ` <span>${esc(nama)}</span>` : ""}</h4>
    <table>${KOLOM}${s.produksi.map((g, i) => grupHtml(g, i === akhir ? total : "")).join("")}</table>`;
}

/** Ringkasan satu baris per SPK: kubik dan persen tiap kelompok. */
function ringkasanHtml(data, buyer) {
  const sel = (k) => `<td class="n">${k.kubik ? angka(k.kubik, 4) : "-"}</td><td class="n">${k.kubik ? teksPersen(k.persen) : "-"}</td>`;
  return `<table><thead><tr><th rowspan="2" style="width:13%">No. SPK</th><th rowspan="2" style="width:19%">Buyer</th>
      ${KELOMPOK.map((k) => `<th colspan="2">${k}</th>`).join("")}<th rowspan="2" style="width:10%">Total (m³)</th></tr>
      <tr>${KELOMPOK.map(() => "<th>m³</th><th>%</th>").join("")}</tr></thead>
    <tbody>${data.spk.map((s) => `<tr><td>${esc(s.no)}</td><td>${esc(buyer.get(s.no) || "-")}</td>${s.kelompok.map(sel).join("")}<td class="n">${angka(s.kubik, 4)}</td></tr>`).join("")}
      <tr class="total"><td colspan="2">Semua SPK</td>${data.tabel.map(sel).join("")}<td class="n">${angka(data.kubik, 4)}</td></tr></tbody></table>`;
}

function prosesHtml({ nama, data, buyer = new Map() }) {
  const kotak = data.tabel
    .map((t) => {
      const ket = t.spk.length ? `${angka(t.pcs, 0)} pcs &nbsp;·&nbsp; ${angka(t.kubik, 4)} m³ &nbsp;·&nbsp; ${teksPersen(t.persen)} dari seluruh output` : "";
      return `<section class="kotak"><div class="judul"><b>${t.nama.toUpperCase()}</b><span>${ket}</span></div>
        ${t.spk.length ? t.spk.map((s) => spkHtml(s, buyer)).join("") : '<p class="kosong">Tidak ada data.</p>'}</section>`;
    })
    .join("");
  return `<section class="proses"><h2>Proses ${esc(nama)}: ${angka(data.jumlahProduksi, 0)} nomor produksi</h2>
    ${ringkasanHtml(data, buyer)}${kotak}</section>`;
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

/** Buyer dan tujuan per nomor SPK. */
async function ambilBuyer(pool) {
  const res = await pool.request().query(`
    SELECT RTRIM(S.NoSPK) AS no, RTRIM(B.Buyer) AS buyer, RTRIM(S.Tujuan) AS tujuan
    FROM dbo.MstSPK_h S LEFT JOIN dbo.MstBuyer B ON B.IdBuyer = S.IdBuyer`);
  return new Map(res.recordset.map((r) => [r.no, [r.buyer, r.tujuan].filter(Boolean).join(", ")]));
}

async function ambil({ awal, akhir, kunci }) {
  const pool = await poolPromise;
  const [buyer, ...hasil] = await Promise.all([
    ambilBuyer(pool),
    ...kunci.map(async (k) => {
      const res = await pool.request().input("awal", sql.Date, awal).input("akhir", sql.Date, akhir).query(prosesSql(PROSES[k]));
      return { nama: PROSES[k].nama, data: susun(res.recordset || []) };
    }),
  ]);
  return hasil.filter((p) => p.data.jumlahProduksi > 0).map((p) => ({ ...p, buyer }));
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

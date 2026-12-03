// Regresi simpan Label ST: "pool is not defined" di assertMaxTingkat dan
// alias "T.MaxTingkat" tanpa alias tabel di cariTarif (SQL Server menolak).
const fs = require("fs");
const vm = require("vm");
const path = require("path");
const assert = require("node:assert/strict");

const root = path.resolve(__dirname, "..");
const file = path.join(root, "src/modules/label/st/upah-stick.js");

/** Muat upah-stick.js dengan DB tiruan; tarif berlaku punya MaxTingkat `max`. */
function load({ max = 10, header = null, detail = [] } = {}) {
  const queries = [];
  const inputs = [];
  class Request {
    input(name, _type, value) {
      inputs.push([name, value]);
      return this;
    }
    async query(q) {
      queries.push(q);
      if (q.includes("OBJECT_ID(N'dbo.MstTarifUpahStick'")) return { recordset: [{ ok: 1 }] };
      if (q.includes("FROM dbo.MstTarifUpahStick")) {
        // Tiru SQL Server: kolom berawalan alias yang tidak dideklarasikan ditolak.
        const alias = /FROM dbo\.MstTarifUpahStick\s+(?:AS\s+)?(\w+)/i.exec(q);
        const dipakai = [...q.matchAll(/\b(\w+)\.MaxTingkat\b/g)].map((m) => m[1]);
        for (const a of dipakai) {
          if (!alias || alias[1] === "WHERE" || alias[1] !== a) {
            throw new Error(`The multi-part identifier "${a}.MaxTingkat" could not be bound.`);
          }
        }
        return { recordset: [{ TarifBundlePendek: 819, TarifBundlePanjang: 910, MaxTingkat: max }] };
      }
      if (q.includes("FROM ST_h WHERE NoST")) return { recordset: header ? [header] : [] };
      if (q.includes("FROM ST_d WHERE NoST")) return { recordset: detail };
      return { recordset: [] };
    }
  }
  const type = () => "t";
  const sql = { Request, Transaction: class {}, VarChar: type, Int: "Int", Date: "Date", Decimal: type };
  const db = { sql, poolPromise: Promise.resolve({ request: () => new Request() }) };
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(file, "utf8"), {
    module,
    exports: module.exports,
    console,
    Date,
    Math,
    Number,
    String,
    Object,
    Set,
    Promise,
    require: (n) =>
      n.includes("/db")
        ? db
        : n.includes("http-error")
          ? { badReq: (m) => Object.assign(new Error(m), { statusCode: 400 }) }
          : require(n),
  });
  return { up: module.exports, queries, inputs };
}

const detail = [
  { Tebal: 44, Panjang: 4, JmlhBatang: 66 },
  { Tebal: 44, Panjang: 2, JmlhBatang: 52 },
];
const body = (extra = {}) => ({
  idJenisKayu: 5,
  dateCreate: "2026-12-01",
  idUOMTebal: 1,
  idUOMPanjang: 4,
  details: detail.map((d) => ({ tebal: d.Tebal, panjang: d.Panjang, jmlhBatang: d.JmlhBatang })),
  ...extra,
});

(async () => {
  // Ubah label dengan body lengkap: tidak boleh ReferenceError, tarif dicari.
  {
    const { up, queries } = load({ max: 12 });
    await up.assertMaxTingkat(body({ noST: "E.1" }), 11);
    assert.ok(queries.some((q) => q.includes("FROM dbo.MstTarifUpahStick")), "tarif dicari");
    await assert.rejects(() => up.assertMaxTingkat(body({ noST: "E.1" }), 13), (e) => e.statusCode === 400 && /tidak boleh melebihi 12/.test(e.message));
    console.log("PASS assertMaxTingkat: body form, tanpa ReferenceError, batas MaxTingkat");
  }

  // Body tanpa detail/tanggal: header & detail diambil dari DB lewat pool.
  {
    const { up, queries } = load({
      max: 5,
      header: { DateCreate: "2026-12-01", IdJenisKayu: 5, IdUOMTblLebar: 1, IdUOMPanjang: 4 },
      detail,
    });
    await assert.rejects(() => up.assertMaxTingkat({ noST: "E.518700" }, 11), /tidak boleh melebihi 5/);
    assert.ok(queries.some((q) => q.includes("FROM ST_h WHERE NoST")), "header dibaca dari DB");
    console.log("PASS assertMaxTingkat: fallback baca label dari DB");
  }

  // Satuan inch dari form simpan (idUOMTebal = 3): tebal 2 inch -> 50,8 mm.
  {
    const { up, inputs } = load({ max: 99 });
    await up.assertMaxTingkat(
      body({ idUOMTebal: 3, details: [{ tebal: 2, panjang: 4, jmlhBatang: 10 }] }),
      3,
    );
    const tebal = inputs.filter(([n]) => n === "tebal").map(([, v]) => v);
    assert.deepEqual(tebal, [50.8], "inch dikonversi ke mm");
    console.log("PASS assertMaxTingkat: idUOMTebal inch dikonversi ke mm");
  }

  // Tanpa tingkat: tidak menyentuh DB.
  {
    const { up, queries } = load();
    await up.assertMaxTingkat(body(), null);
    assert.equal(queries.length, 0);
    console.log("PASS assertMaxTingkat: tanpa tingkat dilewati");
  }

  // Preview memakai query tarif yang sama: harus lolos SQL.
  {
    const { up } = load({ max: 20 });
    const p = await up.previewUpah({
      idJenisKayu: 5,
      dateCreate: "2026-12-01",
      idUOMTblLebar: 1,
      idUOMPanjang: 4,
      jumlahTingkat: 11,
      details: body().details,
    });
    assert.equal(p.tarif, 910);
    assert.equal(p.upah, 10010);
    console.log("PASS previewUpah: query tarif valid (tanpa alias T yang tidak dideklarasikan)");
  }

  // Sumber: tidak ada pool.request() di fungsi tanpa deklarasi pool.
  {
    const s = fs.readFileSync(file, "utf8");
    const re = /^(async )?function (\w+)\s*\(/gm;
    let m;
    const idx = [];
    while ((m = re.exec(s))) idx.push([m.index, m[2]]);
    idx.forEach(([i, n], k) => {
      const b = s.slice(i, k + 1 < idx.length ? idx[k + 1][0] : s.length);
      if (/\bpool\.request\(/.test(b)) assert.ok(/(const|let)\s+pool\b/.test(b), `${n} memakai pool tanpa deklarasi`);
    });
    console.log("PASS sumber: setiap fungsi yang memakai pool mendeklarasikannya");
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});

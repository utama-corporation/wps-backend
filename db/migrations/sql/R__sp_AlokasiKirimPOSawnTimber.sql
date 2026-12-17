/* Alokasi kiriman (Ton) ST Pembelian ke PO Sawn Timber. SATU SUMBER KEBENARAN untuk halaman PO,
 * ringkasan di form label, dan laporan Outstanding.
 *
 * Aturan:
 *  1. Kiriman = Ton label ST per penerimaan per jenis kayu (rumus tablet, dibulatkan turun 4 desimal
 *     per baris ST_d), hanya label ber-DateCreate <= @Tanggal (NULL = semua), hanya penerimaan yang
 *     memilih PO.
 *  2. Penerimaan diproses berurutan TglMasuk, NoPenerimaanST.
 *  3. Tiap (penerimaan, jenis kayu) mengisi PO pilihan penerimaan itu yang memuat jenis tersebut,
 *     urut TglPO lalu NoPO, masing-masing sampai targetnya penuh; sisanya ke PO berikutnya.
 *  4. Kelebihan (semua PO penuh) dicatat di PO TERBARU milik penerimaan itu.
 *     Jenis kayu yang tidak ada di PO mana pun milik penerimaan -> NoPO = NULL ("di luar PO").
 *
 * Hasil: NoPenerimaanST, NoPO (NULL = di luar PO), IdJenisKayu, TonKirim.
 * Pemakaian: EXEC dbo.SP_AlokasiKirimPOSawnTimber @Tanggal = '2026-11-30'; */
CREATE OR ALTER PROCEDURE dbo.SP_AlokasiKirimPOSawnTimber
  @Tanggal date = NULL
AS
BEGIN
  SET NOCOUNT ON;

  DECLARE @Kirim TABLE (
    Seq int IDENTITY(1,1) PRIMARY KEY,
    NoPenerimaanST varchar(13) NOT NULL,
    IdJenisKayu int NOT NULL,
    Ton decimal(18,4) NOT NULL
  );
  DECLARE @Kap TABLE (
    NoPO varchar(13) NOT NULL,
    IdJenisKayu int NOT NULL,
    Sisa decimal(18,4) NOT NULL,
    PRIMARY KEY (NoPO, IdJenisKayu)
  );
  DECLARE @Hasil TABLE (
    NoPenerimaanST varchar(13) NOT NULL,
    NoPO varchar(13) NULL,
    IdJenisKayu int NOT NULL,
    Ton decimal(18,4) NOT NULL
  );

  -- 0) Label milik penerimaan yang memilih PO. Dikumpulkan dulu (ratusan baris) supaya ST_h/ST_d
  --    dicari lewat primary key; tanpa ini seluruh ST_d ikut dibaca (belasan detik).
  CREATE TABLE #Label (
    NoST varchar(13) NOT NULL PRIMARY KEY,
    NoPenerimaanST varchar(13) NOT NULL,
    TglMasuk date NULL
  );
  INSERT #Label (NoST, NoPenerimaanST, TglMasuk)
  SELECT A.NoST, p.NoPenerimaanST, p.TglMasuk
  FROM dbo.PenerimaanSTPembelian_h p
  INNER JOIN dbo.PenerimaanSTPembelian_d A ON A.NoPenerimaanST = p.NoPenerimaanST
  WHERE EXISTS (SELECT 1 FROM dbo.PenerimaanSTPembelian_PO j WHERE j.NoPenerimaanST = p.NoPenerimaanST);

  -- 1) Kiriman per penerimaan + jenis kayu (urut kronologis)
  INSERT @Kirim (NoPenerimaanST, IdJenisKayu, Ton)
  SELECT p.NoPenerimaanST, B.IdJenisKayu, SUM(x.STTon)
  FROM #Label p
  INNER JOIN dbo.ST_h B ON B.NoST = p.NoST
  INNER JOIN dbo.ST_d C ON C.NoST = p.NoST
  CROSS APPLY (SELECT CASE
        WHEN B.IdUOMTblLebar = 1 AND B.IdUOMPanjang = 4 THEN
          ROUND((C.Tebal * C.Lebar * C.Panjang * C.JmlhBatang * 215.2542 / 100000) / 10000, 4, 1)
        WHEN B.IdUOMTblLebar = 3 AND B.IdUOMPanjang = 4 THEN
          ROUND((C.Tebal * C.Lebar * C.Panjang * C.JmlhBatang / 7200.8 * 10000) / 10000, 4, 1)
      END AS STTon) x
  WHERE (@Tanggal IS NULL OR B.DateCreate <= @Tanggal)
    AND x.STTon > 0
  GROUP BY p.NoPenerimaanST, p.TglMasuk, B.IdJenisKayu
  ORDER BY p.TglMasuk, p.NoPenerimaanST, B.IdJenisKayu;

  -- 2) Kapasitas PO (target per jenis kayu) untuk PO yang dipakai penerimaan mana pun
  INSERT @Kap (NoPO, IdJenisKayu, Sisa)
  SELECT d.NoPO, d.IdJenisKayu, d.Ton
  FROM dbo.POSupplierST_d d
  WHERE EXISTS (SELECT 1 FROM dbo.PenerimaanSTPembelian_PO j WHERE j.NoPO = d.NoPO);

  -- 3) Bagikan secara berurutan
  DECLARE @Rec varchar(13), @Jenis int, @Rem decimal(18,4), @Po varchar(13), @Cap decimal(18,4), @Take decimal(18,4);

  DECLARE cur CURSOR LOCAL FAST_FORWARD FOR
    SELECT NoPenerimaanST, IdJenisKayu, Ton FROM @Kirim ORDER BY Seq;
  OPEN cur;
  FETCH NEXT FROM cur INTO @Rec, @Jenis, @Rem;
  WHILE @@FETCH_STATUS = 0
  BEGIN
    WHILE @Rem > 0
    BEGIN
      SET @Po = NULL;
      SELECT TOP 1 @Po = k.NoPO, @Cap = k.Sisa
      FROM dbo.PenerimaanSTPembelian_PO j
      INNER JOIN dbo.POSupplierST_h h ON h.NoPO = j.NoPO
      INNER JOIN @Kap k ON k.NoPO = j.NoPO AND k.IdJenisKayu = @Jenis
      WHERE j.NoPenerimaanST = @Rec AND k.Sisa > 0
      ORDER BY h.TglPO, h.NoPO;

      IF @Po IS NULL BREAK;                       -- tidak ada PO dengan kapasitas tersisa

      SET @Take = CASE WHEN @Rem < @Cap THEN @Rem ELSE @Cap END;
      INSERT @Hasil VALUES (@Rec, @Po, @Jenis, @Take);
      UPDATE @Kap SET Sisa = Sisa - @Take WHERE NoPO = @Po AND IdJenisKayu = @Jenis;
      SET @Rem = @Rem - @Take;
    END

    IF @Rem > 0
    BEGIN
      -- Kelebihan: PO terbaru milik penerimaan yang memuat jenis ini; bila tidak ada -> di luar PO
      SET @Po = NULL;
      SELECT TOP 1 @Po = k.NoPO
      FROM dbo.PenerimaanSTPembelian_PO j
      INNER JOIN dbo.POSupplierST_h h ON h.NoPO = j.NoPO
      INNER JOIN @Kap k ON k.NoPO = j.NoPO AND k.IdJenisKayu = @Jenis
      WHERE j.NoPenerimaanST = @Rec
      ORDER BY h.TglPO DESC, h.NoPO DESC;

      INSERT @Hasil VALUES (@Rec, @Po, @Jenis, @Rem);   -- @Po NULL = di luar PO
    END

    FETCH NEXT FROM cur INTO @Rec, @Jenis, @Rem;
  END
  CLOSE cur;
  DEALLOCATE cur;

  SELECT NoPenerimaanST, NoPO, IdJenisKayu, CAST(SUM(Ton) AS decimal(18,4)) AS TonKirim
  FROM @Hasil
  GROUP BY NoPenerimaanST, NoPO, IdJenisKayu
  ORDER BY NoPenerimaanST, NoPO, IdJenisKayu;
END

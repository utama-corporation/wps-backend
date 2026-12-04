/* PO Supplier ST disederhanakan: tiap baris = Jenis Kayu + target Ton.
 * Data lama (ukuran + pcs) dikonversi ke Ton dengan rumus hitungTon (sama dengan backend/tablet):
 *   mm   : T * L * P * Pcs * 304.8 / 1e9 / 1.416
 *   inch : T * L * P * Pcs / 7200.8
 * dibulatkan turun 4 desimal per baris, lalu baris sejenis (per PO + jenis kayu) digabung.
 * Kolom ukuran dihapus (informasi ukuran PO lama hilang).
 * Aman dijalankan ulang. Setelah ini WAJIB jalankan ulang R__tr_Audit_POSupplierST_d. */

/* Prasyarat: V3-V5 harus sudah jalan (tabel PO + kolom jenis kayu per baris). */
IF OBJECT_ID(N'dbo.POSupplierST_d', N'U') IS NULL
BEGIN
  RAISERROR(N'V10 dilewati: tabel POSupplierST_d belum ada. Jalankan V3-V5 dulu.', 16, 1);
  SET NOEXEC ON;
END
ELSE IF COL_LENGTH(N'dbo.POSupplierST_d', N'Tebal') IS NOT NULL AND COL_LENGTH(N'dbo.POSupplierST_d', N'IdJenisKayu') IS NULL
BEGIN
  RAISERROR(N'V10 dilewati: V5 (jenis kayu per baris) belum dijalankan. Jalankan V5 dulu.', 16, 1);
  SET NOEXEC ON;
END
GO

/* Trigger lama membaca kolom yang akan dihapus: lepas dulu, dibuat lagi oleh R__. */
IF OBJECT_ID(N'dbo.tr_Audit_POSupplierST_d', N'TR') IS NOT NULL
  DROP TRIGGER dbo.tr_Audit_POSupplierST_d;
GO

IF COL_LENGTH(N'dbo.POSupplierST_d', N'Ton') IS NULL
  ALTER TABLE dbo.POSupplierST_d ADD Ton decimal(18,4) NOT NULL CONSTRAINT DF_POSupplierST_d_Ton DEFAULT (0);
GO

/* Konversi + penggabungan baris sejenis (hanya bila kolom ukuran masih ada). */
IF COL_LENGTH(N'dbo.POSupplierST_d', N'Tebal') IS NOT NULL
BEGIN
  EXEC(N'
    BEGIN TRY
      BEGIN TRAN;

      SELECT NoPO, IdJenisKayu, MIN(NoUrut) AS FirstUrut,
             SUM(CAST(FLOOR((
               CASE WHEN IdUOMTblLebar = 1
                    THEN CAST(Tebal AS float) * CAST(Lebar AS float) * CAST(Panjang AS float) * CAST(JmlhBatang AS float) * 304.8 / 1000000000.0 / 1.416
                    ELSE CAST(Tebal AS float) * CAST(Lebar AS float) * CAST(Panjang AS float) * CAST(JmlhBatang AS float) / 7200.8
               END) * 10000) / 10000.0 AS decimal(18,4))) AS Ton
      INTO #agg
      FROM dbo.POSupplierST_d
      GROUP BY NoPO, IdJenisKayu;

      DELETE FROM dbo.POSupplierST_d;

      INSERT INTO dbo.POSupplierST_d (NoPO, NoUrut, IdJenisKayu, Ton, Tebal, Lebar, Panjang, JmlhBatang, IdUOMTblLebar)
      SELECT NoPO,
             ROW_NUMBER() OVER (PARTITION BY NoPO ORDER BY FirstUrut),
             IdJenisKayu, Ton, 0, 0, 0, 0, 1
      FROM #agg;

      COMMIT;
    END TRY
    BEGIN CATCH
      IF @@TRANCOUNT > 0 ROLLBACK;
      THROW;
    END CATCH
  ');
END
GO

IF EXISTS (
  SELECT 1 FROM sys.default_constraints
  WHERE name = N'DF_POSupplierST_d_Jmlh' AND parent_object_id = OBJECT_ID(N'dbo.POSupplierST_d')
)
  ALTER TABLE dbo.POSupplierST_d DROP CONSTRAINT DF_POSupplierST_d_Jmlh;
GO

IF COL_LENGTH(N'dbo.POSupplierST_d', N'Tebal') IS NOT NULL ALTER TABLE dbo.POSupplierST_d DROP COLUMN Tebal;
IF COL_LENGTH(N'dbo.POSupplierST_d', N'Lebar') IS NOT NULL ALTER TABLE dbo.POSupplierST_d DROP COLUMN Lebar;
IF COL_LENGTH(N'dbo.POSupplierST_d', N'Panjang') IS NOT NULL ALTER TABLE dbo.POSupplierST_d DROP COLUMN Panjang;
IF COL_LENGTH(N'dbo.POSupplierST_d', N'JmlhBatang') IS NOT NULL ALTER TABLE dbo.POSupplierST_d DROP COLUMN JmlhBatang;
IF COL_LENGTH(N'dbo.POSupplierST_d', N'IdUOMTblLebar') IS NOT NULL ALTER TABLE dbo.POSupplierST_d DROP COLUMN IdUOMTblLebar;
GO

/* Satu jenis kayu hanya satu baris per PO. */
IF NOT EXISTS (
  SELECT 1 FROM sys.indexes
  WHERE name = N'UX_POSupplierST_d_Jenis' AND object_id = OBJECT_ID(N'dbo.POSupplierST_d')
)
  CREATE UNIQUE INDEX UX_POSupplierST_d_Jenis ON dbo.POSupplierST_d (NoPO, IdJenisKayu);
GO

SET NOEXEC OFF;
GO

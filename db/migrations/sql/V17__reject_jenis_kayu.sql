/* Reject produksi: tambah pilihan jenis kayu di 7 tabel <Proses>Produksi_Reject.
 * NULL = tanpa jenis (data lama). Kunci baris kini termasuk IdJenisKayu, sehingga ukuran yang
 * sama dengan jenis berbeda tidak digabung. PK diganti UNIQUE CLUSTERED karena PK tidak boleh
 * memuat kolom NULL. Aman dijalankan berulang.
 */
SET XACT_ABORT ON;
BEGIN TRANSACTION;

DECLARE @t sysname, @sql nvarchar(max);
DECLARE c CURSOR LOCAL FAST_FORWARD FOR
  SELECT t FROM (VALUES (N'S4SProduksi_Reject'), (N'FJProduksi_Reject'), (N'MouldingProduksi_Reject'), (N'LaminatingProduksi_Reject'), (N'CCAkhirProduksi_Reject'), (N'SandingProduksi_Reject'), (N'PackingProduksi_Reject')) AS v(t);
OPEN c;
FETCH NEXT FROM c INTO @t;
WHILE @@FETCH_STATUS = 0
BEGIN
  IF COL_LENGTH(N'dbo.' + @t, 'IdJenisKayu') IS NULL
  BEGIN
    SET @sql = N'ALTER TABLE dbo.' + QUOTENAME(@t) + N' ADD IdJenisKayu int NULL;';
    EXEC (@sql);
  END;

  IF EXISTS (SELECT 1 FROM sys.key_constraints WHERE parent_object_id = OBJECT_ID(N'dbo.' + @t) AND name = N'PK_' + @t)
  BEGIN
    SET @sql = N'ALTER TABLE dbo.' + QUOTENAME(@t) + N' DROP CONSTRAINT ' + QUOTENAME(N'PK_' + @t) + N';';
    EXEC (@sql);
  END;

  IF NOT EXISTS (SELECT 1 FROM sys.key_constraints WHERE parent_object_id = OBJECT_ID(N'dbo.' + @t) AND name = N'UQ_' + @t)
  BEGIN
    SET @sql = N'ALTER TABLE dbo.' + QUOTENAME(@t) + N' ADD CONSTRAINT ' + QUOTENAME(N'UQ_' + @t)
      + N' UNIQUE CLUSTERED (NoProduksi, Tebal, Lebar, Panjang, IdUOMTblLebar, IdUOMPanjang, IdJenisKayu);';
    EXEC (@sql);
  END;

  IF OBJECT_ID(N'dbo.FK_' + @t + N'_JenisKayu', 'F') IS NULL
  BEGIN
    SET @sql = N'ALTER TABLE dbo.' + QUOTENAME(@t) + N' ADD CONSTRAINT ' + QUOTENAME(N'FK_' + @t + N'_JenisKayu')
      + N' FOREIGN KEY (IdJenisKayu) REFERENCES dbo.MstJenisKayu (IdJenisKayu);';
    EXEC (@sql);
  END;

  FETCH NEXT FROM c INTO @t;
END;
CLOSE c;
DEALLOCATE c;

COMMIT TRANSACTION;
GO

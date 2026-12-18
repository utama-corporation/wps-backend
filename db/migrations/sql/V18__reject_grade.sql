/* Reject produksi: tambah pilihan grade di 7 tabel <Proses>Produksi_Reject (lanjutan V17).
 * NULL = tanpa grade (data lama, atau Barang Jadi yang memang tidak bergrade). Kunci unik ikut
 * IdGrade, sehingga ukuran dan jenis yang sama dengan grade berbeda tidak digabung.
 * Kolom IdGrade versi uji (NOT NULL DEFAULT 0, sempat ada di WPS_TEST3) disamakan menjadi NULL.
 * Aman dijalankan berulang.
 */
SET XACT_ABORT ON;
BEGIN TRANSACTION;

DECLARE @t sysname, @df sysname, @sql nvarchar(max);
DECLARE c CURSOR LOCAL FAST_FORWARD FOR
  SELECT t FROM (VALUES (N'S4SProduksi_Reject'), (N'FJProduksi_Reject'), (N'MouldingProduksi_Reject'), (N'LaminatingProduksi_Reject'), (N'CCAkhirProduksi_Reject'), (N'SandingProduksi_Reject'), (N'PackingProduksi_Reject')) AS v(t);
OPEN c;
FETCH NEXT FROM c INTO @t;
WHILE @@FETCH_STATUS = 0
BEGIN
  IF COL_LENGTH(N'dbo.' + @t, 'IdGrade') IS NULL
  BEGIN
    SET @sql = N'ALTER TABLE dbo.' + QUOTENAME(@t) + N' ADD IdGrade int NULL;';
    EXEC (@sql);
  END
  ELSE
  BEGIN
    -- Versi uji: buang default 0, izinkan NULL, dan 0 berarti tanpa grade.
    SELECT @df = dc.name
    FROM sys.default_constraints dc
    JOIN sys.columns col ON col.object_id = dc.parent_object_id AND col.column_id = dc.parent_column_id
    WHERE dc.parent_object_id = OBJECT_ID(N'dbo.' + @t) AND col.name = N'IdGrade';
    IF @df IS NOT NULL
    BEGIN
      SET @sql = N'ALTER TABLE dbo.' + QUOTENAME(@t) + N' DROP CONSTRAINT ' + QUOTENAME(@df) + N';';
      EXEC (@sql);
      SET @df = NULL;
    END;
    IF EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.' + @t) AND name = N'IdGrade' AND is_nullable = 0)
    BEGIN
      IF EXISTS (SELECT 1 FROM sys.key_constraints WHERE parent_object_id = OBJECT_ID(N'dbo.' + @t) AND name = N'UQ_' + @t)
      BEGIN
        SET @sql = N'ALTER TABLE dbo.' + QUOTENAME(@t) + N' DROP CONSTRAINT ' + QUOTENAME(N'UQ_' + @t) + N';';
        EXEC (@sql);
      END;
      SET @sql = N'ALTER TABLE dbo.' + QUOTENAME(@t) + N' ALTER COLUMN IdGrade int NULL;';
      EXEC (@sql);
    END;
    SET @sql = N'UPDATE dbo.' + QUOTENAME(@t) + N' SET IdGrade = NULL WHERE IdGrade = 0;';
    EXEC (@sql);
  END;

  -- Kunci unik V17 (tanpa IdGrade) diganti kunci dengan IdGrade.
  IF EXISTS (SELECT 1 FROM sys.key_constraints WHERE parent_object_id = OBJECT_ID(N'dbo.' + @t) AND name = N'UQ_' + @t)
     AND NOT EXISTS (
       SELECT 1
       FROM sys.key_constraints kc
       JOIN sys.index_columns ic ON ic.object_id = kc.parent_object_id AND ic.index_id = kc.unique_index_id
       JOIN sys.columns col ON col.object_id = ic.object_id AND col.column_id = ic.column_id
       WHERE kc.parent_object_id = OBJECT_ID(N'dbo.' + @t) AND kc.name = N'UQ_' + @t AND col.name = N'IdGrade')
  BEGIN
    SET @sql = N'ALTER TABLE dbo.' + QUOTENAME(@t) + N' DROP CONSTRAINT ' + QUOTENAME(N'UQ_' + @t) + N';';
    EXEC (@sql);
  END;

  IF NOT EXISTS (SELECT 1 FROM sys.key_constraints WHERE parent_object_id = OBJECT_ID(N'dbo.' + @t) AND name = N'UQ_' + @t)
  BEGIN
    SET @sql = N'ALTER TABLE dbo.' + QUOTENAME(@t) + N' ADD CONSTRAINT ' + QUOTENAME(N'UQ_' + @t)
      + N' UNIQUE CLUSTERED (NoProduksi, Tebal, Lebar, Panjang, IdUOMTblLebar, IdUOMPanjang, IdJenisKayu, IdGrade);';
    EXEC (@sql);
  END;

  IF OBJECT_ID(N'dbo.FK_' + @t + N'_Grade', 'F') IS NULL
  BEGIN
    SET @sql = N'ALTER TABLE dbo.' + QUOTENAME(@t) + N' ADD CONSTRAINT ' + QUOTENAME(N'FK_' + @t + N'_Grade')
      + N' FOREIGN KEY (IdGrade) REFERENCES dbo.MstGrade (IdGrade);';
    EXEC (@sql);
  END;

  FETCH NEXT FROM c INTO @t;
END;
CLOSE c;
DEALLOCATE c;

COMMIT TRANSACTION;
GO

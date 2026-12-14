/* SO Stick Patah: hitung fisik stick patah/pendek per divisi x warna stick,
 * dengan foto dokumentasi per divisi (MinIO).
 *
 * Daftar divisi dan warna di-hardcode di backend
 * (src/modules/stick-patah/stick-patah-config.js). Database hanya menyimpan
 * KODE divisi yang tetap (mis. FJ2, ROTARI1), jadi nama tampilan boleh
 * berubah tanpa memutus data lama. Warna disimpan sebagai kolom karena hanya
 * 5 warna fisik yang tidak berubah.
 *
 * StickPatah_h     : satu SO per tanggal.
 * StickPatah_d     : satu baris per divisi (jumlah per warna + keterangan).
 * StickPatah_Foto  : foto per divisi (object key MinIO).
 *
 * Aman dijalankan ulang. */

IF OBJECT_ID(N'dbo.StickPatah_h', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.StickPatah_h (
    NoStickPatah VARCHAR(15)  NOT NULL CONSTRAINT PK_StickPatah_h PRIMARY KEY,
    Tanggal      DATE         NOT NULL,
    Catatan      VARCHAR(255) NULL,
    CreatedBy    VARCHAR(50)  NULL,
    CreatedAt    DATETIME2(0) NOT NULL CONSTRAINT DF_StickPatah_h_CreatedAt DEFAULT (SYSDATETIME()),
    UpdatedBy    VARCHAR(50)  NULL,
    UpdatedAt    DATETIME2(0) NULL
  );
  CREATE UNIQUE INDEX UX_StickPatah_h_Tanggal ON dbo.StickPatah_h (Tanggal);
END;

IF OBJECT_ID(N'dbo.StickPatah_d', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.StickPatah_d (
    NoStickPatah VARCHAR(15)  NOT NULL,
    KodeDivisi   VARCHAR(20)  NOT NULL,
    Hijau        INT          NOT NULL CONSTRAINT DF_StickPatah_d_Hijau  DEFAULT (0),
    Biru         INT          NOT NULL CONSTRAINT DF_StickPatah_d_Biru   DEFAULT (0),
    Hitam        INT          NOT NULL CONSTRAINT DF_StickPatah_d_Hitam  DEFAULT (0),
    Merah        INT          NOT NULL CONSTRAINT DF_StickPatah_d_Merah  DEFAULT (0),
    Kuning       INT          NOT NULL CONSTRAINT DF_StickPatah_d_Kuning DEFAULT (0),
    Keterangan   VARCHAR(100) NULL,
    CONSTRAINT PK_StickPatah_d PRIMARY KEY (NoStickPatah, KodeDivisi),
    CONSTRAINT FK_StickPatah_d_h FOREIGN KEY (NoStickPatah) REFERENCES dbo.StickPatah_h (NoStickPatah),
    CONSTRAINT CK_StickPatah_d_Jumlah CHECK (Hijau >= 0 AND Biru >= 0 AND Hitam >= 0 AND Merah >= 0 AND Kuning >= 0)
  );
END;

IF OBJECT_ID(N'dbo.StickPatah_Foto', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.StickPatah_Foto (
    IdFoto       INT IDENTITY(1, 1) NOT NULL CONSTRAINT PK_StickPatah_Foto PRIMARY KEY,
    NoStickPatah VARCHAR(15)  NOT NULL,
    KodeDivisi   VARCHAR(20)  NOT NULL,
    ObjectKey    VARCHAR(300) NOT NULL,
    CreatedBy    VARCHAR(50)  NULL,
    CreatedAt    DATETIME2(0) NOT NULL CONSTRAINT DF_StickPatah_Foto_CreatedAt DEFAULT (SYSDATETIME()),
    CONSTRAINT FK_StickPatah_Foto_h FOREIGN KEY (NoStickPatah) REFERENCES dbo.StickPatah_h (NoStickPatah)
  );
  CREATE INDEX IX_StickPatah_Foto_No ON dbo.StickPatah_Foto (NoStickPatah, KodeDivisi);
END;

/* Izin menu SO Stick Patah; diberikan ke grup Admin (lainnya lewat UI Role). */
DECLARE @Perm TABLE (NoPermission VARCHAR(100), Permission VARCHAR(50));
INSERT INTO @Perm VALUES
  ('stick_patah:create', 'Create SO Stick Patah'),
  ('stick_patah:read',   'Read SO Stick Patah'),
  ('stick_patah:update', 'Update SO Stick Patah'),
  ('stick_patah:delete', 'Delete SO Stick Patah');

INSERT INTO dbo.MstPermissionList (NoPermission, Permission)
SELECT p.NoPermission, p.Permission FROM @Perm p
WHERE NOT EXISTS (SELECT 1 FROM dbo.MstPermissionList x WHERE x.NoPermission = p.NoPermission);

DECLARE @IdUGroup INT = (SELECT TOP 1 IdUGroup FROM dbo.MstUserGroup WHERE UGroupName = N'Admin');
IF @IdUGroup IS NOT NULL
  INSERT INTO dbo.MstUserGroupPermission (IdUGroup, NoPermission, Allow)
  SELECT @IdUGroup, p.NoPermission, 1 FROM @Perm p
  WHERE NOT EXISTS (
    SELECT 1 FROM dbo.MstUserGroupPermission x
    WHERE x.IdUGroup = @IdUGroup AND x.NoPermission = p.NoPermission
  );

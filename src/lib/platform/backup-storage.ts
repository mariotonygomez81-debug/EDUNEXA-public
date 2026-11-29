/**
 * EDUNEXA backup storage boundary.
 *
 * No provider is selected or configured in this repository. Do not add a cloud
 * SDK or assume Supabase/Render storage is suitable for database backups.
 * A concrete adapter must implement private encrypted storage, object versioning,
 * checksum verification and isolated restore before this capability is enabled.
 */
export type BackupArtifactDescriptor = {
  provider: string;
  namespace: string;
  objectKey: string;
  objectVersion: string | null;
  checksumSha256: string;
  sizeBytes: number;
  format: string;
  schemaVersion: string;
  retentionUntil: string | null;
  encryptionKeyReference: string | null;
};

export type BackupStorageAdapter = {
  readonly provider: string;
  createPlatformBackup(input: { jobId: string }): Promise<BackupArtifactDescriptor>;
  verifyArtifact(input: { artifactId: string }): Promise<{ verified: boolean; checksumSha256: string }>;
  restoreToIsolatedTarget(input: {
    artifactId: string;
    restoreJobId: string;
  }): Promise<{ targetReference: string; verified: boolean }>;
};

export type BackupStorageAvailability =
  | { configured: true; provider: string; adapter: BackupStorageAdapter }
  | { configured: false; provider: null; reason: string };

export function getBackupStorageAvailability(): BackupStorageAvailability {
  return {
    configured: false,
    provider: null,
    reason: "No hay proveedor ni adaptador de almacenamiento privado aprobado y configurado.",
  };
}

/**
 * Provider adapters must be registered explicitly after the operational decision
 * on storage, encryption, retention, cost and credentials. Never infer availability
 * from database hosting or deployment-provider backups.
 */
export function getBackupStorageAdapter(): BackupStorageAdapter | null {
  return null;
}

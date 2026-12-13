export const MAX_VAULT_UPLOAD_BYTES = 25 * 1024 * 1024; // 25 MB

export interface SignedUrlTokenPayload {
  action: "upload" | "download";
  storageKey: string;
  accountId: string;
  documentId?: string;
  consentCheckpointId?: string;
  maxBytes?: number;
  mimeType?: string;
  expiresAt: number; // unix ms
}

export interface SignedTransferUrl {
  url: string;
  token: string;
  expiresAt: string;
  storageKey: string;
}

export interface VaultStorageAdapter {
  readonly kind: "local_fs" | "memory" | "s3";
  healthCheck(): Promise<{ ok: boolean; detail: string }>;
  createSignedUploadUrl(input: {
    storageKey: string;
    accountId: string;
    documentId?: string;
    consentCheckpointId?: string;
    mimeType: string;
    maxBytes?: number;
    ttlSeconds?: number;
  }): Promise<SignedTransferUrl>;
  createSignedDownloadUrl(input: {
    storageKey: string;
    accountId: string;
    documentId?: string;
    consentCheckpointId?: string;
    ttlSeconds?: number;
  }): Promise<SignedTransferUrl>;
  verifySignedToken(
    token: string,
    expectedAction: "upload" | "download",
  ): SignedUrlTokenPayload | null;
  putObject(storageKey: string, data: Uint8Array): Promise<{ sha256: string; sizeBytes: number }>;
  getObject(storageKey: string): Promise<Uint8Array | null>;
  objectExists(storageKey: string): Promise<boolean>;
  deleteObject(storageKey: string): Promise<boolean>;
  deletePrefix(prefix: string): Promise<{ deletedCount: number; remainingCount: number }>;
  countPrefix(prefix: string): Promise<number>;
}

import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import {
  MAX_VAULT_UPLOAD_BYTES,
  type SignedTransferUrl,
  type SignedUrlTokenPayload,
  type VaultStorageAdapter,
} from "./adapter";

function base64UrlEncode(input: string): string {
  return Buffer.from(input, "utf8").toString("base64url");
}

function base64UrlDecode(input: string): string {
  return Buffer.from(input, "base64url").toString("utf8");
}

export class LocalFsStorageAdapter implements VaultStorageAdapter {
  readonly kind = "local_fs" as const;
  private readonly rootDir: string;
  private readonly hmacSecret: string;
  private readonly baseUrl: string;

  constructor(options: {
    rootDir: string;
    hmacSecret: string;
    baseUrl?: string;
  }) {
    if (!options.hmacSecret || !options.hmacSecret.trim()) {
      throw new Error("LocalFsStorageAdapter requires a non-empty signing key");
    }
    this.rootDir = path.resolve(options.rootDir);
    this.hmacSecret = options.hmacSecret;
    this.baseUrl = options.baseUrl ?? "";
  }

  private resolveSafePath(storageKey: string): string {
    const cleaned = storageKey.replace(/^\/+/, "");
    if (!cleaned || cleaned.includes("..") || cleaned.includes("\0")) {
      throw new Error("Invalid storage key");
    }
    const resolved = path.resolve(this.rootDir, cleaned);
    if (!resolved.startsWith(this.rootDir + path.sep) && resolved !== this.rootDir) {
      throw new Error("Storage key escapes vault root");
    }
    return resolved;
  }

  private signPayload(payload: SignedUrlTokenPayload): string {
    const encoded = base64UrlEncode(JSON.stringify(payload));
    const sig = createHmac("sha256", this.hmacSecret)
      .update(encoded)
      .digest("base64url");
    return `${encoded}.${sig}`;
  }

  verifySignedToken(
    token: string,
    expectedAction: "upload" | "download",
  ): SignedUrlTokenPayload | null {
    const parts = token.split(".");
    if (parts.length !== 2) return null;
    const [encoded, sig] = parts;
    const expectedSig = createHmac("sha256", this.hmacSecret)
      .update(encoded)
      .digest("base64url");
    const sigBuf = Buffer.from(sig);
    const expBuf = Buffer.from(expectedSig);
    if (sigBuf.length !== expBuf.length || !timingSafeEqual(sigBuf, expBuf)) {
      return null;
    }
    try {
      const parsed = JSON.parse(base64UrlDecode(encoded)) as SignedUrlTokenPayload;
      if (parsed.action !== expectedAction) return null;
      if (typeof parsed.expiresAt !== "number" || Date.now() > parsed.expiresAt) {
        return null;
      }
      if (!parsed.storageKey || !parsed.accountId) return null;
      return parsed;
    } catch {
      return null;
    }
  }

  async healthCheck(): Promise<{ ok: boolean; detail: string }> {
    try {
      await fs.mkdir(this.rootDir, { recursive: true });
      await fs.access(this.rootDir);
      return { ok: true, detail: `local_fs:${this.rootDir}` };
    } catch (error) {
      return {
        ok: false,
        detail: error instanceof Error ? error.message : "storage_unavailable",
      };
    }
  }

  async createSignedUploadUrl(input: {
    storageKey: string;
    accountId: string;
    documentId?: string;
    consentCheckpointId?: string;
    mimeType: string;
    maxBytes?: number;
    ttlSeconds?: number;
  }): Promise<SignedTransferUrl> {
    this.resolveSafePath(input.storageKey);
    const ttlMs = (input.ttlSeconds ?? 900) * 1000;
    const expiresAt = Date.now() + ttlMs;
    const token = this.signPayload({
      action: "upload",
      storageKey: input.storageKey,
      accountId: input.accountId,
      ...(input.documentId ? { documentId: input.documentId } : {}),
      ...(input.consentCheckpointId
        ? { consentCheckpointId: input.consentCheckpointId }
        : {}),
      mimeType: input.mimeType,
      maxBytes: Math.min(
        input.maxBytes ?? MAX_VAULT_UPLOAD_BYTES,
        MAX_VAULT_UPLOAD_BYTES,
      ),
      expiresAt,
    });
    return {
      url: `${this.baseUrl}/api/vault/uploads/direct?token=${encodeURIComponent(token)}`,
      token,
      expiresAt: new Date(expiresAt).toISOString(),
      storageKey: input.storageKey,
    };
  }

  async createSignedDownloadUrl(input: {
    storageKey: string;
    accountId: string;
    documentId?: string;
    consentCheckpointId?: string;
    ttlSeconds?: number;
  }): Promise<SignedTransferUrl> {
    this.resolveSafePath(input.storageKey);
    const ttlMs = (input.ttlSeconds ?? 300) * 1000;
    const expiresAt = Date.now() + ttlMs;
    const token = this.signPayload({
      action: "download",
      storageKey: input.storageKey,
      accountId: input.accountId,
      ...(input.documentId ? { documentId: input.documentId } : {}),
      ...(input.consentCheckpointId
        ? { consentCheckpointId: input.consentCheckpointId }
        : {}),
      expiresAt,
    });
    return {
      url: `${this.baseUrl}/api/vault/uploads/direct?token=${encodeURIComponent(token)}`,
      token,
      expiresAt: new Date(expiresAt).toISOString(),
      storageKey: input.storageKey,
    };
  }

  async putObject(
    storageKey: string,
    data: Uint8Array,
  ): Promise<{ sha256: string; sizeBytes: number }> {
    if (data.byteLength > MAX_VAULT_UPLOAD_BYTES) {
      throw new Error("Payload exceeds 25 MB vault limit");
    }
    const target = this.resolveSafePath(storageKey);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, data);
    const sha256 = createHash("sha256").update(data).digest("hex");
    return { sha256, sizeBytes: data.byteLength };
  }

  async getObject(storageKey: string): Promise<Uint8Array | null> {
    const target = this.resolveSafePath(storageKey);
    try {
      const buf = await fs.readFile(target);
      return new Uint8Array(buf);
    } catch {
      return null;
    }
  }

  async objectExists(storageKey: string): Promise<boolean> {
    const target = this.resolveSafePath(storageKey);
    try {
      await fs.access(target);
      return true;
    } catch {
      return false;
    }
  }

  async deleteObject(storageKey: string): Promise<boolean> {
    const target = this.resolveSafePath(storageKey);
    try {
      await fs.unlink(target);
      return true;
    } catch {
      return false;
    }
  }

  async deletePrefix(
    prefix: string,
  ): Promise<{ deletedCount: number; remainingCount: number }> {
    const dir = this.resolveSafePath(prefix);
    let deletedCount = 0;

    async function walkAndDelete(current: string): Promise<void> {
      let entries;
      try {
        entries = await fs.readdir(current, { withFileTypes: true });
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
          return;
        }
        throw err;
      }
      for (const entry of entries) {
        const full = path.join(current, entry.name);
        if (entry.isDirectory()) {
          await walkAndDelete(full);
          try {
            await fs.rmdir(full);
          } catch (err) {
            if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") {
              throw err;
            }
          }
        } else {
          try {
            await fs.unlink(full);
            deletedCount += 1;
          } catch (err) {
            if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") {
              throw err;
            }
          }
        }
      }
    }

    await walkAndDelete(dir);
    try {
      await fs.rmdir(dir);
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") {
        throw err;
      }
    }
    const remainingCount = await this.countPrefix(prefix);
    return { deletedCount, remainingCount };
  }

  async countPrefix(prefix: string): Promise<number> {
    const dir = this.resolveSafePath(prefix);
    let count = 0;

    async function walk(current: string): Promise<void> {
      let entries;
      try {
        entries = await fs.readdir(current, { withFileTypes: true });
      } catch (err) {
        // P1.7: ONLY ENOENT on a non-existent prefix is empty; any other error (EACCES, EPERM, EIO, etc.) MUST throw!
        if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
          return;
        }
        throw err;
      }
      for (const entry of entries) {
        const full = path.join(current, entry.name);
        if (entry.isDirectory()) {
          await walk(full);
        } else {
          count += 1;
        }
      }
    }

    await walk(dir);
    return count;
  }
}

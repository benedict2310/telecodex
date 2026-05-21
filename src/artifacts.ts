import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, realpath, stat, lstat, writeFile } from "node:fs/promises";
import path from "node:path";

export interface Artifact {
  name: string;
  localPath: string;
  sizeBytes: number;
}

export interface ArtifactReport {
  artifacts: Artifact[];
  skippedCount: number;
  truncated: boolean;
}

export interface ArtifactCollectionOptions {
  maxFileSize?: number;
  maxArtifactCount?: number;
  maxTotalBytes?: number;
}

export interface ArtifactSummaryOptions {
  archived?: boolean;
}

const MAX_TELEGRAM_FILE_SIZE = 50 * 1024 * 1024;
const IGNORED_PATTERNS = [/^\./, /^__pycache__$/, /\.tmp$/i, /~$/];

export async function ensureOutDir(outDir: string): Promise<void> {
  await mkdir(outDir, { recursive: true });
}

export async function collectArtifacts(
  outDir: string,
  options?: number | ArtifactCollectionOptions,
): Promise<Artifact[]> {
  return (await collectArtifactReport(outDir, options)).artifacts;
}

export async function collectArtifactReport(
  outDir: string,
  options?: number | ArtifactCollectionOptions,
): Promise<ArtifactReport> {
  if (!existsSync(outDir)) {
    return { artifacts: [], skippedCount: 0, truncated: false };
  }

  const normalized = normalizeOptions(options);
  const rootPath = await realpath(outDir).catch(() => null);
  if (!rootPath) {
    return { artifacts: [], skippedCount: 0, truncated: false };
  }

  const entries = (await readdir(outDir)).sort((left, right) => left.localeCompare(right));
  const artifacts: Artifact[] = [];
  let skippedCount = 0;
  let totalBytes = 0;
  let truncated = false;

  for (const entry of entries) {
    if (IGNORED_PATTERNS.some((pattern) => pattern.test(entry))) {
      continue;
    }

    const fullPath = path.join(outDir, entry);
    const linkStat = await lstat(fullPath).catch(() => null);
    if (!linkStat || linkStat.isSymbolicLink()) {
      skippedCount += 1;
      continue;
    }

    const resolvedPath = await realpath(fullPath).catch(() => null);
    if (!resolvedPath || !isPathInside(rootPath, resolvedPath)) {
      skippedCount += 1;
      continue;
    }

    const fileStat = await stat(resolvedPath).catch(() => null);
    if (!fileStat || !fileStat.isFile()) {
      continue;
    }

    if (fileStat.size > normalized.maxFileSize) {
      skippedCount += 1;
      continue;
    }

    if (artifacts.length >= normalized.maxArtifactCount) {
      skippedCount += 1;
      truncated = true;
      continue;
    }

    if (totalBytes + fileStat.size > normalized.maxTotalBytes) {
      skippedCount += 1;
      truncated = true;
      continue;
    }

    totalBytes += fileStat.size;
    artifacts.push({
      name: entry,
      localPath: resolvedPath,
      sizeBytes: fileStat.size,
    });
  }

  return { artifacts, skippedCount, truncated };
}

export async function createArtifactArchive(
  outDir: string,
  artifacts: Artifact[],
  archiveName = "telecodex-artifacts.zip",
): Promise<Artifact> {
  const safeArchiveName = path.basename(archiveName) || "telecodex-artifacts.zip";
  const archivePath = path.join(outDir, safeArchiveName);
  const zip = await buildZip(artifacts);
  await writeFile(archivePath, zip, { flag: "wx" });
  const fileStat = await stat(archivePath);
  return {
    name: safeArchiveName,
    localPath: archivePath,
    sizeBytes: fileStat.size,
  };
}

export function formatArtifactSummary(
  artifacts: Artifact[],
  skippedCount: number,
  options: ArtifactSummaryOptions = {},
): string {
  if (artifacts.length === 0 && skippedCount === 0) {
    return "";
  }

  const lines: string[] = [];
  if (artifacts.length > 0) {
    if (options.archived) {
      lines.push("📦 Artifacts packaged into 1 ZIP");
    } else {
      lines.push(`📎 ${artifacts.length} artifact${artifacts.length === 1 ? "" : "s"} generated`);
    }
  }
  if (skippedCount > 0) {
    lines.push(`⚠️ ${skippedCount} file${skippedCount === 1 ? "" : "s"} not sent`);
  }

  return lines.join("\n");
}

function normalizeOptions(options: number | ArtifactCollectionOptions | undefined): Required<ArtifactCollectionOptions> {
  if (typeof options === "number") {
    return {
      maxFileSize: options,
      maxArtifactCount: Number.POSITIVE_INFINITY,
      maxTotalBytes: Number.POSITIVE_INFINITY,
    };
  }

  return {
    maxFileSize: options?.maxFileSize ?? MAX_TELEGRAM_FILE_SIZE,
    maxArtifactCount: options?.maxArtifactCount ?? Number.POSITIVE_INFINITY,
    maxTotalBytes: options?.maxTotalBytes ?? Number.POSITIVE_INFINITY,
  };
}

function isPathInside(rootPath: string, targetPath: string): boolean {
  const relative = path.relative(rootPath, targetPath);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

async function buildZip(artifacts: Artifact[]): Promise<Buffer> {
  const chunks: Buffer[] = [];
  const centralDirectory: Buffer[] = [];
  let offset = 0;

  for (const artifact of artifacts) {
    const data = await readFile(artifact.localPath);
    const name = Buffer.from(artifact.name, "utf8");
    const crc = crc32(data);
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6);
    localHeader.writeUInt16LE(0, 8);
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(data.byteLength, 18);
    localHeader.writeUInt32LE(data.byteLength, 22);
    localHeader.writeUInt16LE(name.byteLength, 26);
    localHeader.writeUInt16LE(0, 28);
    chunks.push(localHeader, name, data);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(0, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(data.byteLength, 20);
    centralHeader.writeUInt32LE(data.byteLength, 24);
    centralHeader.writeUInt16LE(name.byteLength, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);
    centralDirectory.push(centralHeader, name);

    offset += localHeader.byteLength + name.byteLength + data.byteLength;
  }

  const centralDirectoryOffset = offset;
  const centralDirectorySize = centralDirectory.reduce((sum, chunk) => sum + chunk.byteLength, 0);
  const footer = Buffer.alloc(22);
  footer.writeUInt32LE(0x06054b50, 0);
  footer.writeUInt16LE(0, 4);
  footer.writeUInt16LE(0, 6);
  footer.writeUInt16LE(artifacts.length, 8);
  footer.writeUInt16LE(artifacts.length, 10);
  footer.writeUInt32LE(centralDirectorySize, 12);
  footer.writeUInt32LE(centralDirectoryOffset, 16);
  footer.writeUInt16LE(0, 20);

  return Buffer.concat([...chunks, ...centralDirectory, footer]);
}

function crc32(data: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ byte) & 0xff]!;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

const CRC_TABLE = Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit += 1) {
    value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  }
  return value >>> 0;
});

import { mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import path from "node:path";

export type GateRequestStatus = "pending" | "approved" | "denied" | "executed" | "failed";

export interface GateRequest {
  id: string;
  createdAt: string;
  updatedAt: string;
  status: GateRequestStatus;
  title: string;
  command: string;
  cwd?: string;
  reason?: string;
  risk: string;
  requestedBy?: string;
  approvedBy?: string;
  approvedAt?: string;
  deniedBy?: string;
  deniedAt?: string;
  executedAt?: string;
  exitCode?: number;
}

export interface GateStatus {
  dir: string;
  total: number;
  pending: GateRequest[];
  recent: GateRequest[];
}

export class ApprovalGate {
  readonly gateDir: string;
  readonly requestsDir: string;

  constructor(stateDir: string) {
    this.gateDir = path.join(stateDir, "gate");
    this.requestsDir = path.join(this.gateDir, "requests");
  }

  async list(): Promise<GateRequest[]> {
    await this.ensureDirs();
    const files = await readdir(this.requestsDir).catch(() => [] as string[]);
    const records: GateRequest[] = [];
    for (const file of files) {
      if (!file.endsWith(".json")) continue;
      try {
        records.push(JSON.parse(await readFile(path.join(this.requestsDir, file), "utf8")) as GateRequest);
      } catch {
        // Ignore malformed files; status command must stay available.
      }
    }
    return records.sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  }

  async status(): Promise<GateStatus> {
    const records = await this.list();
    return {
      dir: this.gateDir,
      total: records.length,
      pending: records.filter((record) => record.status === "pending"),
      recent: records.slice(0, 8),
    };
  }

  async approve(id: string, approver: string): Promise<GateRequest> {
    const record = await this.readRequired(id);
    if (record.status !== "pending") {
      throw new Error(`Gate request ${id} is ${record.status}, not pending`);
    }
    const now = nowIso();
    record.status = "approved";
    record.updatedAt = now;
    record.approvedAt = now;
    record.approvedBy = approver;
    await this.write(record);
    return record;
  }

  async deny(id: string, denier: string): Promise<GateRequest> {
    const record = await this.readRequired(id);
    if (record.status !== "pending") {
      throw new Error(`Gate request ${id} is ${record.status}, not pending`);
    }
    const now = nowIso();
    record.status = "denied";
    record.updatedAt = now;
    record.deniedAt = now;
    record.deniedBy = denier;
    await this.write(record);
    return record;
  }

  private async readRequired(id: string): Promise<GateRequest> {
    if (!isSafeGateId(id)) {
      throw new Error("Invalid gate request id");
    }
    await this.ensureDirs();
    try {
      return JSON.parse(await readFile(path.join(this.requestsDir, `${id}.json`), "utf8")) as GateRequest;
    } catch {
      throw new Error(`Gate request not found: ${id}`);
    }
  }

  private async write(record: GateRequest): Promise<void> {
    await this.ensureDirs();
    const file = path.join(this.requestsDir, `${record.id}.json`);
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    await writeFile(tmp, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
    await rename(tmp, file);
  }

  private async ensureDirs(): Promise<void> {
    await mkdir(this.requestsDir, { recursive: true, mode: 0o700 });
  }
}

export function classifyGateRisk(command: string): string {
  const value = command.trim();
  const lower = value.toLowerCase();
  if (!value) return "empty-command";
  if (/\brm\s+(-[^\s]*r[^\s]*|--recursive)\b/.test(lower)) return "recursive-delete";
  if (/\b(systemctl|service)\b/.test(lower)) return "service-control";
  if (/\b(sudo|su)\b/.test(lower)) return "privilege-escalation";
  if (/\b(apt|apt-get|dpkg|snap|npm\s+install\s+-g)\b/.test(lower)) return "package-or-system-install";
  if (/\b(ufw|iptables|nft|firewall-cmd|ip\s+route|route)\b/.test(lower)) return "network-firewall";
  if (/\b(chmod|chown|setfacl)\b/.test(lower)) return "permission-change";
  if (/\bgit\s+(reset|rebase|push\b.*--force|push\b.*-f)\b/.test(lower)) return "git-history-or-force-push";
  if (/\b(secret|token|password|private[_-]?key|\.env)\b/.test(lower)) return "secret-sensitive";
  if (/(^|\s)(\/etc|\/opt|\/usr|\/boot|\/root|\/var\/lib\/telecodex|\/var\/lib\/systemd)\b/.test(lower)) {
    return "protected-path";
  }
  return "operator-review";
}

export function formatGateStatusPlain(status: GateStatus): string {
  const lines = [
    "TeleCodex gate status:",
    `dir: ${status.dir}`,
    `requests: ${status.total}`,
    `pending: ${status.pending.length}`,
  ];

  if (status.pending.length > 0) {
    lines.push("", "Pending:");
    for (const record of status.pending.slice(0, 10)) {
      lines.push(`- ${record.id} [${record.risk}] ${record.title}`);
      lines.push(`  command: ${truncate(record.command, 140)}`);
    }
  } else {
    lines.push("", "Pending: none");
  }

  if (status.recent.length > 0) {
    lines.push("", "Recent:");
    for (const record of status.recent.slice(0, 5)) {
      lines.push(`- ${record.id}: ${record.status} [${record.risk}] ${record.title}`);
    }
  }

  return lines.join("\n");
}

function isSafeGateId(id: string): boolean {
  return /^gate_[a-zA-Z0-9_.-]+$/.test(id);
}

function nowIso(): string {
  return new Date().toISOString();
}

function truncate(value: string, limit: number): string {
  return value.length <= limit ? value : `${value.slice(0, limit - 1)}…`;
}

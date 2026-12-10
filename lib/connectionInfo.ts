export interface ClusterNode {
    host: string;
    port: number;
    role: "master" | "slave";
    slots?: string;
}

export function parseInfoField(info: string, field: string): string | undefined {
    const escaped = field.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return info.match(new RegExp(`^${escaped}:(.*?)\\r?$`, "m"))?.[1].trim();
}

// Redis (FalkorDB 4.x) reports `redis_mode`; Valkey (FalkorDB 6.x) reports `server_mode`.
export function parseServerMode(info: string): string {
    return parseInfoField(info, "redis_mode") ?? parseInfoField(info, "server_mode") ?? "standalone";
}

function parseClusterNode(line: string): ClusterNode | null {
    const parts = line.split(" ");
    const [addrWithPort, hostname] = (parts[1] ?? "").split(",");
    const address = addrWithPort.split("@")[0];
    // Split on the LAST colon: an IPv6 address carries colons of its own.
    const sep = address.lastIndexOf(":");
    if (sep === -1) return null;
    const ip = address.slice(0, sep).replace(/^\[(.*)\]$/, "$1");
    const port = Number(address.slice(sep + 1));
    if (!Number.isInteger(port) || port <= 0) return null;
    // Skip nodes with non-standard flags (e.g. handshake).
    const flags = (parts[2] ?? "").split(",");
    const role = flags.includes("master") ? "master" : flags.includes("slave") ? "slave" : null;
    if (!role) return null;
    // Bracket IPv6 so the UI's `host:port` stays unambiguous.
    const host = hostname || (ip.includes(":") ? `[${ip}]` : ip);
    return { host, port, role, slots: role === "master" ? parts.slice(8).join(" ") : undefined };
}

export function parseClusterNodes(raw: string): ClusterNode[] {
    return raw.split("\n")
        .filter((line) => line.trim().length > 0)
        .map(parseClusterNode)
        .filter((node): node is ClusterNode => node !== null);
}

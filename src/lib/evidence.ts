import { EvidenceEntry, EvidenceSource } from "./types";

/**
 * Zero-hallucination Evidence Provenance Ledger.
 * Every numeric metric displayed in UI, API responses, or MCP tool output
 * must be registered here with its exact upstream endpoint, timestamp, and raw value.
 */
export class EvidenceLedger {
  private entries: EvidenceEntry[] = [];
  private counter = 0;

  record(params: {
    source: EvidenceSource;
    endpoint: string;
    label: string;
    value: string | number | boolean | Record<string, unknown>;
    fetchedAt?: string;
    notes?: string;
  }): string {
    this.counter += 1;
    const id = `E${this.counter}`;
    this.entries.push({
      id,
      source: params.source,
      endpoint: params.endpoint,
      label: params.label,
      value: params.value,
      fetchedAt: params.fetchedAt ?? new Date().toISOString(),
      notes: params.notes,
    });
    return id;
  }

  getAll(): EvidenceEntry[] {
    return [...this.entries];
  }

  getById(id: string): EvidenceEntry | undefined {
    return this.entries.find((e) => e.id === id);
  }

  size(): number {
    return this.entries.length;
  }

  toCitationsSummary(): string {
    return this.entries
      .map(
        (e) =>
          `[${e.id}] ${e.source} | ${e.label}: ${
            typeof e.value === "object" ? JSON.stringify(e.value) : String(e.value)
          } (${e.endpoint} @ ${e.fetchedAt})`
      )
      .join("\n");
  }
}

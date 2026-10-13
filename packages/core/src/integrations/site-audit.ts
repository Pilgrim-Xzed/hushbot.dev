export interface AuditIssue {
  id: string;
  title: string;
  /** 0..1 as the audit scored it; null when it only informs. */
  score: number | null;
  displayValue?: string;
}

export interface AuditResult {
  lcpMs?: number;
  cls?: number;
  inp?: number;
  /** Category scores 0..100. */
  scores: Record<string, number>;
  issues: AuditIssue[];
  at: Date;
}

/** A page-speed audit of one public URL of the owner's site; needs no connection. */
export interface SiteAudit {
  audit(input: { url: string; strategy: "mobile" | "desktop" }): Promise<AuditResult>;
}

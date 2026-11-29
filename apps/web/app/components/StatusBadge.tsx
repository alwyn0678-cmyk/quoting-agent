const LABELS: Record<string, { cls: string; text: string; long?: string }> = {
  received: { cls: "recv", text: "Received" },
  processing: { cls: "proc", text: "Processing" },
  awaiting_review: { cls: "await", text: "Awaiting", long: "Awaiting review" },
  sending: { cls: "send", text: "Sending" },
  escalated: { cls: "esc", text: "Escalated" },
  sent: { cls: "sent", text: "Sent" },
  error: { cls: "err", text: "Error" },
};

/** `long`: the detail view's fuller wording ("Awaiting review"); lists keep the short one. */
export function StatusBadge({ status, long = false }: { status: string; long?: boolean }) {
  const m = LABELS[status] ?? { cls: "recv", text: status.replace(/_/g, " ") };
  return <span className={`chip ${m.cls}`}>{long ? (m.long ?? m.text) : m.text}</span>;
}

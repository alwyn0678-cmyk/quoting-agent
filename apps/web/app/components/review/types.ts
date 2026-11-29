/** Serializable view models the server hands the review screen's client components. */

export interface RowView {
  id: string;
  href: string;
  status: string;
  flag: boolean;
  archived: boolean;
  sender: string;
  subject: string;
  /** The first (lowest) option's display total; null when there is no quote. */
  amount: string | null;
  /** The lane as codes when the route names them ("CNSHA → NLRTM"), else the route; "" without a quote. */
  lane: string;
  /** The lane is two location codes (set in the mono face). */
  laneCoded: boolean;
  /** "FCL · 3 options" */
  meta: string;
  /** The escalation reason's label, for escalated rows. */
  reason: string | null;
  /** What the search box matches: sender, address, subject, route. */
  search: string;
}

export interface FilterLink {
  key: string;
  label: string;
  count: number;
  href: string;
  on: boolean;
}

export interface OptionView {
  option_id: string;
  n: number;
  carrier: string;
  transit: string;
  validUntil: string;
  total: string;
  currency: string;
  amount: string;
  tags: string[];
  /** The charges the customer email names for this option. */
  included: string[];
  /** The email's own lines under this option (e.g. a forward rate's "Rates apply to cargo ready from …"). */
  notes: string[];
  /** The tariff snapshot this option was priced from — only when the options do not share one. */
  snapshot: string | null;
}

export interface ReceiptLineView {
  code: string;
  description: string;
}

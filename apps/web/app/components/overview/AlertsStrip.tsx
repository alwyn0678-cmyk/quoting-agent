import Link from "next/link";
import { alertItems, alertTotal, type Alerts } from "../../../src/lib/alerts";
import { Icon } from "../Icon";

/**
 * The Overview's alerts (dashboard Stage 5, dashboard_alerts 0045): rate snapshots whose last valid day is near (the owner's
 * window, in the company's days) and escalations waiting past the owner's threshold — the same list as the bell. With none,
 * one quiet line says what is watched; unreadable, it says so (never "all clear").
 */
export function AlertsStrip({ alerts, owner }: { alerts: Alerts | null; owner: boolean }) {
  if (!alerts) {
    return (
      <p className="al-quiet" role="status">
        <Icon name="alert" size={14} />
        The alerts could not be read just now.
      </p>
    );
  }
  const items = alertItems(alerts);
  const watch = `rates ending within ${alerts.settings.snapshot_days} days · escalations waiting ${alerts.settings.escalation_hours} h or more`;
  if (items.length === 0) {
    return (
      <p className="al-quiet">
        <Icon name="check" size={14} />
        <span>
          No alerts. Watching {watch}
          {owner ? (
            <>
              {" "}— <Link href="/settings#alerts">change</Link>
            </>
          ) : null}
          .
        </span>
      </p>
    );
  }
  const total = alertTotal(alerts);
  return (
    <section className="ovc al" aria-labelledby="ov-al">
      <div className="ovc-h">
        <div>
          <h2 id="ov-al">Needs attention</h2>
          <p className="ovc-s">
            <b>{total}</b> {total === 1 ? "alert" : "alerts"} · {watch}
          </p>
        </div>
        {owner ? (
          <Link className="ovc-a" href="/settings#alerts">
            Alert settings
            <Icon name="right" size={13} />
          </Link>
        ) : null}
      </div>
      <ul className="al-list">
        {items.map((a) => (
          <li key={a.key}>
            <Link href={a.href} className={`al-item ${a.tone}`}>
              <Icon name={a.key.startsWith("snapshot") ? "grid" : "alert"} size={15} />
              <span className="al-tx">
                <b>{a.title}</b>
                <small>{a.detail}</small>
              </span>
              <Icon name="right" size={14} className="chev" />
            </Link>
          </li>
        ))}
      </ul>
      {total > items.length ? <p className="aw-more">and {total - items.length} more</p> : null}
    </section>
  );
}

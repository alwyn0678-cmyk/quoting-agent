import { useState } from "react";
import type { DemoIndex, DemoIndexEntry } from "./data/types";
import { money } from "./format";
import { Icon } from "./icons";
import { HERO_EXAMPLE } from "./site";
import { PAGES } from "./Shell";
import { LANES, LENS, MAP_SIZE, PLACES, graticule, laneLook, laneOfRun, lanePaths, placeOf, type MapLane } from "./lanes";

/**
 * Lanes in the recorded runs: every run on a stylised map (lanes.ts, held to the traces by a test). Picking a
 * lane (hover, focus or tap) lights it and shows how that run ended on the shipping tag: its total, or why it
 * stopped, read from the index. The map is a picture; the list beside it is the same set as links, so
 * keyboard and screen-reader users pick a run there (focus lights its lane) and open it on the runs page.
 */
export function LaneMap({ index }: { index: DemoIndex }) {
  const entries = new Map(index.groups.flatMap((g) => g.examples.map((e) => [e.id, e] as const)));
  const runs = LANES.flatMap((l) => l.runs).filter((id) => entries.has(id));
  const [active, setActive] = useState<string>(entries.has(HERO_EXAMPLE) ? HERO_EXAMPLE : runs[0]!);
  const lane = laneOfRun(active);
  const e = entries.get(active)!;
  const g = graticule();
  const decision = (id: string) => entries.get(id)?.outcome.decision ?? "quote";
  const lit = new Set(lane ? [lane.from, ...(lane.to ? [lane.to] : [])] : []);
  const pick = (l: MapLane) => () => setActive(l.runs[0]!);
  const drawn = LANES.map((l) => ({ l, d: lanePaths(l), ...laneLook(l, active, decision) }));
  const cls = (x: (typeof drawn)[number]) => `mlane lane-${x.l.mode}${x.stop ? " lane-stop" : ""}${x.on ? " is-on" : ""}`;
  return (
    <section className="section lanes-section" aria-labelledby="lanes-title">
      <div className="wrap">
        <div className="section-head" data-reveal>
          <p className="kicker">Lanes in the recorded runs</p>
          <h2 id="lanes-title">
            Every lane here is a recorded run. <span className="dim">Pick one to see how it ended.</span>
          </h2>
        </div>
        <div className="lanes-grid" data-reveal>
          <div className="map-wrap">
            <div className="map-k">
              <span className="map-legend" aria-hidden="true">
                <span className="lg lg-sea">sea</span>
                <span className="lg lg-air">air</span>
                <span className="lg lg-road">road</span>
                <span className="lg lg-stop">stopped for a person</span>
              </span>
              <p className="map-note">Positions are schematic, not to scale.</p>
            </div>
            <svg className="map" viewBox={`0 0 ${MAP_SIZE.width} ${MAP_SIZE.height}`} aria-hidden="true" focusable="false">
              <g className="grat">
                {g.x.map((x) => (
                  <line key={`x${x}`} x1={x} y1={0} x2={x} y2={MAP_SIZE.height} />
                ))}
                {g.y.map((y) => (
                  <line key={`y${y}`} x1={0} y1={y} x2={MAP_SIZE.width} y2={y} className={Math.abs(y - g.equator) < 0.5 ? "eq" : undefined} />
                ))}
              </g>
              {/* The world part of each lane, the active one last so it draws on top. */}
              {[...drawn.filter((x) => !x.on), ...drawn.filter((x) => x.on)].map((x) =>
                x.d.world ? (
                  <g key={`w${x.l.from}${x.l.to}`} className={cls(x)} onMouseEnter={pick(x.l)} onClick={pick(x.l)}>
                    <path className="lane-hit" d={x.d.world} />
                    {x.on ? <path className="lane-glow" d={x.d.world} /> : null}
                    <path className="lane-line" d={x.d.world} />
                  </g>
                ) : null,
              )}
              <g className="lens">
                <circle className="lens-bg" cx={LENS.cx} cy={LENS.cy} r={LENS.r} />
                <circle className="lens-grid" cx={LENS.cx} cy={LENS.cy} r={LENS.r * 0.62} />
                {[...drawn.filter((x) => !x.on), ...drawn.filter((x) => x.on)].map((x) =>
                  x.d.lens ? (
                    <g key={`l${x.l.from}${x.l.to}`} className={cls(x)} onMouseEnter={pick(x.l)} onClick={pick(x.l)}>
                      <path className="lane-hit" d={x.d.lens} />
                      {x.on ? <path className="lane-glow" d={x.d.lens} /> : null}
                      <path className="lane-line" d={x.d.lens} />
                    </g>
                  ) : null,
                )}
                <circle className="lens-ring" cx={LENS.cx} cy={LENS.cy} r={LENS.r} />
                <text className="lbl tiny" x={LENS.cx} y={LENS.cy - LENS.r - 8} textAnchor="middle">
                  NW EUROPE
                </text>
              </g>
              {PLACES.map((p) => (
                <g key={p.key} className={`port${lit.has(p.key) ? " is-on" : ""}${p.lens ? " port-lens" : ""}`}>
                  {lit.has(p.key) ? <circle className="halo" cx={p.x} cy={p.y} r={p.lens ? 8 : 10} /> : null}
                  <circle className="pt" cx={p.x} cy={p.y} r={p.lens ? 3 : 3.6} />
                  <text className={`lbl${p.lens ? " sm" : ""}`} x={p.x + p.label.dx} y={p.y + p.label.dy} textAnchor={p.label.anchor}>
                    {p.name.toUpperCase()}
                  </text>
                </g>
              ))}
            </svg>
            <Tag e={e} lane={lane ?? null} />
          </div>
          <div className="lanes-side">
            <ul className="lane-list" aria-label="The recorded runs by lane">
              {runs.map((id) => {
                const r = entries.get(id)!;
                const l = laneOfRun(id)!;
                return (
                  <li key={id}>
                    <a
                      className={`lane-item lane-item-${l.mode}${r.outcome.decision === "escalate" ? " is-stop" : ""}`}
                      href={PAGES.run(id)}
                      data-active={id === active ? "true" : "false"}
                      onMouseEnter={() => setActive(id)}
                      onFocus={() => setActive(id)}
                    >
                      <span className="lane-dot" aria-hidden="true" />
                      <span className="lane-route">{route(l)}</span>
                      <span className="lane-out">{r.outcome.decision === "quote" && r.outcome.total ? money(r.outcome.total) : r.outcome.label}</span>
                      <span className="lane-meta mono">
                        {short(id)} · {r.mode} · {r.language.toUpperCase()}
                      </span>
                    </a>
                  </li>
                );
              })}
            </ul>
          </div>
        </div>
      </div>
    </section>
  );
}

const short = (id: string) => id.split("-")[0]!;
const route = (l: MapLane) => `${placeOf(l.from).name} → ${l.to ? placeOf(l.to).name : "?"}`;

/** The shipping tag: the picked run's outcome, as the index records it. */
function Tag({ e, lane }: { e: DemoIndexEntry; lane: MapLane | null }) {
  const quoted = e.outcome.decision === "quote" && e.outcome.total;
  return (
    <div className="tag-wrap">
      <div className={`shiptag${quoted ? "" : " tag-stop"}`}>
        <div className="tag-in">
          <p className="tag-k">
            Run {short(e.id)} · {quoted ? `option 1 of ${e.outcome.options}` : "stopped"}
          </p>
          {quoted ? (
            <p className="tag-v">
              <small>{e.outcome.total!.currency}</small>
              {money(e.outcome.total!).slice(e.outcome.total!.currency.length + 1)}
            </p>
          ) : (
            <p className="tag-v tag-v-text">{e.outcome.label}</p>
          )}
          <p className="tag-s">
            {lane ? route(lane) : e.title} · {e.mode}
          </p>
        </div>
        <div className="tag-ribs" aria-hidden="true" />
      </div>
      <a className="tag-open" href={PAGES.run(e.id)}>
        Open run {short(e.id)}
        <Icon name="arrow" size={15} />
      </a>
    </div>
  );
}

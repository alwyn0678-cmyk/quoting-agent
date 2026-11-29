/**
 * The lane map: where each recorded run goes. A stylised map, not a measurement: the world is a plain
 * equirectangular projection of each place's coordinates, and NW Europe, where most lanes start or end, is
 * drawn magnified in a lens with hand-spread positions so its labels stay legible. A test
 * (scripts/demo-site.test.ts) holds every lane to its run's exported trace: the places are the codes the run
 * was read to, the mode is the run's mode, and every recorded run is on the map. Nothing on it is a figure;
 * what a lane shows when picked (a total, or why it stopped) is read from the index at runtime.
 */

export type LaneMode = "sea" | "air" | "road";

export interface MapPlace {
  key: string;
  name: string;
  /** The extraction codes a run may be read to for this place (UN/LOCODE, IATA, or a road postcode). */
  codes: string[];
  /** Position in the map's viewBox. */
  x: number;
  y: number;
  /** Drawn inside the NW Europe lens. */
  lens: boolean;
  /** Where its label sits, from the point. */
  label: { dx: number; dy: number; anchor: "start" | "middle" | "end" };
}

/** 920 × 520: the world's places fill the top 400; the band below is open water, where the shipping tag sits
 *  without covering a lane. */
export const MAP_SIZE = { width: 920, height: 520 } as const;
export const LENS = { cx: 352, cy: 156, r: 120 } as const;

/** The world: lon/lat → viewBox (3.55 units a degree, 80° W at the left edge, 58° N at the top). */
const world = (lon: number, lat: number) => ({ x: Math.round((40 + (lon + 80) * 3.55) * 10) / 10, y: Math.round((24 + (58 - lat) * 3.55) * 10) / 10 });
const inLens = (dx: number, dy: number) => ({ x: LENS.cx + dx, y: LENS.cy + dy });

const P = (key: string, name: string, codes: string[], at: { x: number; y: number }, lens: boolean, label: MapPlace["label"]): MapPlace => ({ key, name, codes, ...at, lens, label });

export const PLACES: MapPlace[] = [
  P("NYC", "New York", ["USNYC", "JFK"], world(-74.0, 40.7), false, { dx: 0, dy: 22, anchor: "middle" }),
  P("SSZ", "Santos", ["BRSSZ"], world(-46.3, -23.96), false, { dx: 12, dy: 4, anchor: "start" }),
  P("SHA", "Shanghai", ["CNSHA"], world(121.5, 31.2), false, { dx: 12, dy: 14, anchor: "start" }),
  P("TAO", "Qingdao", ["CNTAO"], world(120.3, 36.07), false, { dx: 12, dy: -6, anchor: "start" }),
  P("SIN", "Singapore", ["SGSIN"], world(103.8, 1.29), false, { dx: -12, dy: 4, anchor: "end" }),
  P("SYD", "Sydney", ["AUSYD"], world(151.2, -33.87), false, { dx: -12, dy: 4, anchor: "end" }),
  P("JNB", "Johannesburg", ["JNB"], world(28.24, -26.13), false, { dx: 12, dy: 4, anchor: "start" }),
  // NW Europe, in the lens: west to east, north to south, spread for their labels.
  P("LHR", "London", ["LHR"], inLens(-92, 4), true, { dx: 0, dy: -10, anchor: "middle" }),
  P("AMS", "Amsterdam", ["AMS", "NL-1012 AB"], inLens(-24, -56), true, { dx: -8, dy: 4, anchor: "end" }),
  P("RTM", "Rotterdam", ["NLRTM"], inLens(-44, -18), true, { dx: -6, dy: -8, anchor: "end" }),
  P("BRE", "Breda", ["NL-4811 DJ"], inLens(-30, 22), true, { dx: -8, dy: 4, anchor: "end" }),
  P("TIL", "Tilburg", ["NL-5038 AB"], inLens(-2, 8), true, { dx: 8, dy: -4, anchor: "start" }),
  P("VEN", "Venlo", ["NL-5928 NZ"], inLens(16, 38), true, { dx: -8, dy: 4, anchor: "end" }),
  P("DUS", "Düsseldorf", ["DE-40210"], inLens(46, 26), true, { dx: 8, dy: 4, anchor: "start" }),
  P("FRA", "Frankfurt", ["DE-60311"], inLens(54, 86), true, { dx: 0, dy: 17, anchor: "middle" }),
  P("HAN", "Hannover", ["DE-30159"], inLens(72, -20), true, { dx: 8, dy: 4, anchor: "start" }),
  P("HAM", "Hamburg", ["DEHAM", "DE-20457"], inLens(44, -66), true, { dx: 8, dy: 4, anchor: "start" }),
];

export const placeOf = (key: string): MapPlace => {
  const p = PLACES.find((x) => x.key === key);
  if (!p) throw new Error(`lane map: no place ${key}`);
  return p;
};

/** One drawn lane: a pair of places, its mode, and the recorded runs that travel it (first is the default). */
export interface MapLane {
  from: string;
  /** null: the run named no destination (it stopped for it), so only its origin is marked. */
  to: string | null;
  mode: LaneMode;
  /** How far the arc bows, as a share of its length; the sign picks the side. */
  bend: number;
  runs: string[];
}

export const LANES: MapLane[] = [
  { from: "SHA", to: "RTM", mode: "sea", bend: -0.24, runs: ["m22-linkport-injection-nl", "m03-linkport-lcl-dims-plus-weight", "m16-linkport-dangerous-goods"] },
  { from: "RTM", to: "NYC", mode: "sea", bend: -0.18, runs: ["01-complete-40hc-x2"] },
  { from: "TAO", to: "HAM", mode: "sea", bend: 0.2, runs: ["m04-elbkai-fcl-qingdao-hamburg-de"] },
  { from: "SHA", to: "SIN", mode: "sea", bend: 0.32, runs: ["m10-lumenstrait-fcl-shanghai-singapore-zh"] },
  { from: "SSZ", to: "RTM", mode: "sea", bend: -0.22, runs: ["m13-ventoleste-fcl-santos-rotterdam-pt"] },
  { from: "SSZ", to: null, mode: "sea", bend: 0, runs: ["m21-ventoleste-missing-destination"] },
  { from: "SIN", to: "SYD", mode: "sea", bend: 0.2, runs: ["m19-lumenstrait-lane-not-offered"] },
  { from: "SIN", to: "RTM", mode: "sea", bend: -0.14, runs: ["m25-lumenstrait-ready-after-validity"] },
  { from: "SHA", to: "HAM", mode: "sea", bend: 0.12, runs: ["m27-elbkai-injection-not-dg-de"] },
  { from: "AMS", to: "NYC", mode: "air", bend: 0.22, runs: ["m29-linkport-air-volume-wins"] },
  { from: "JNB", to: "AMS", mode: "air", bend: 0.16, runs: ["m31-kopjeveld-air-higher-break"] },
  { from: "JNB", to: "LHR", mode: "air", bend: -0.16, runs: ["m35-kopjeveld-air-injection-weight"] },
  { from: "VEN", to: "FRA", mode: "road", bend: 0.12, runs: ["m36-linkport-ltl-ldm-wins", "m40-linkport-ftl-nl"] },
  { from: "TIL", to: "DUS", mode: "road", bend: -0.18, runs: ["m45-linkport-ltl-volume-wins-en"] },
  { from: "HAM", to: "AMS", mode: "road", bend: -0.14, runs: ["m39-elbkai-ltl-stack-decisive-de"] },
  { from: "BRE", to: "HAN", mode: "road", bend: 0.22, runs: ["m44-linkport-ltl-injection-pallets-en"] },
];

export const laneOfRun = (id: string): MapLane | undefined => LANES.find((l) => l.runs.includes(id));

/**
 * How a lane is drawn: lit when it carries the picked run, and in the stopped style when the picked run on it
 * stopped for a person (even if other runs on the same lane were quoted) or, unpicked, when every run on it
 * stopped.
 */
export function laneLook(l: MapLane, picked: string, decision: (id: string) => "quote" | "escalate"): { on: boolean; stop: boolean } {
  const on = l.runs.includes(picked);
  return { on, stop: on ? decision(picked) === "escalate" : l.runs.every((id) => decision(id) === "escalate") };
}

/** The mode a trace's extraction mode draws as. */
export const modeOf = (mode: string): LaneMode => (mode === "AIR" ? "air" : mode === "LTL" || mode === "FTL" ? "road" : "sea");

const r1 = (n: number) => Math.round(n * 10) / 10;

/** A quadratic arc from a to b, bowed by `bend` of its length to one side. */
function arc(a: { x: number; y: number }, b: { x: number; y: number }, bend: number): string {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const cx = (a.x + b.x) / 2 - dy * bend;
  const cy = (a.y + b.y) / 2 + dx * bend;
  return `M${r1(a.x)},${r1(a.y)} Q${r1(cx)},${r1(cy)} ${r1(b.x)},${r1(b.y)}`;
}

/** Where a straight line from an outside point towards the lens centre crosses the lens rim. */
function rim(p: { x: number; y: number }): { x: number; y: number } {
  const dx = p.x - LENS.cx;
  const dy = p.y - LENS.cy;
  const d = Math.hypot(dx, dy);
  return { x: LENS.cx + (dx / d) * LENS.r, y: LENS.cy + (dy / d) * LENS.r };
}

/**
 * A lane's drawing: the part over the world (an arc to the lens rim when one end is in the lens) and the
 * part inside the lens. An outside-to-inside lane enters the lens on the side facing its far end.
 */
export function lanePaths(l: MapLane): { world: string | null; lens: string | null } {
  if (!l.to) return { world: null, lens: null };
  const a = placeOf(l.from);
  const b = placeOf(l.to);
  if (a.lens && b.lens) return { world: null, lens: arc(a, b, l.bend) };
  if (!a.lens && !b.lens) return { world: arc(a, b, l.bend), lens: null };
  const out = a.lens ? b : a;
  const inner = a.lens ? a : b;
  const edge = rim(out);
  const w = a.lens ? arc(edge, out, l.bend) : arc(out, edge, l.bend);
  const lens = a.lens ? `M${r1(inner.x)},${r1(inner.y)} L${r1(edge.x)},${r1(edge.y)}` : `M${r1(edge.x)},${r1(edge.y)} L${r1(inner.x)},${r1(inner.y)}`;
  return { world: w, lens };
}

/** The graticule: every 15° of longitude and latitude, the equator marked. */
export function graticule(): { x: number[]; y: number[]; equator: number } {
  const xs: number[] = [];
  const ys: number[] = [];
  for (let lon = -75; lon <= 165; lon += 15) xs.push(world(lon, 0).x);
  for (let lat = 60; lat >= -75; lat -= 15) ys.push(world(0, lat).y);
  return { x: xs, y: ys, equator: world(0, 0).y };
}

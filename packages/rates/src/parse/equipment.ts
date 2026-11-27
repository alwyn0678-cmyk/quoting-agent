import { normalizeEquipment, type IsoType } from "../../../core/src/places/equipment.js";
import { ok, unparseable, type Parsed } from "./result.js";

/**
 * Equipment text → ISO 6346 (research M16): the core table's colloquial names first, then the carrier
 * spellings rate sheets use that customers rarely write ("20DRY", "40HDRY" in a Maersk-style sheet).
 * Text that names no specific type is unparseable, never a default container.
 */

const CARRIER_SPELLINGS: Readonly<Record<string, IsoType>> = {
  "20DRY": "22G1", "20DRYSTD": "22G1", "40DRY": "42G1", "40DRYSTD": "42G1",
  "40HDRY": "45G1", "40HCDRY": "45G1", "40HIGHCUBEDRY": "45G1", "40HQDRY": "45G1",
  "40HCREEFER": "45R1", "40HCRF": "45R1", "40HREEFER": "45R1", "40REEFERHC": "45R1", "40RFHC": "45R1",
};

export function parseEquipment(text: string): Parsed<IsoType> {
  const core = normalizeEquipment(text);
  if (core) return ok(core);
  // The core table's own compaction: case, spaces, quotes and separators do not matter.
  const compact = text.toUpperCase().replace(/[\s'"’`\-_./]/g, "").replace(/FEET|FOOT/g, "FT");
  const iso = CARRIER_SPELLINGS[compact];
  return iso ? ok(iso) : unparseable(`'${text.trim()}' names no ISO 6346 equipment type`);
}

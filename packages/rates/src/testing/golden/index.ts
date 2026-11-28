import { G01 } from "./g01.js";
import { G02 } from "./g02.js";
import { G03 } from "./g03-golden.js";
import { G04 } from "./g04.js";
import { G05 } from "./g05.js";
import { G06 } from "./g06.js";
import { G07 } from "./g07-golden.js";
import { G08 } from "./g08.js";
import { G09 } from "./g09.js";
import { G10 } from "./g10.js";
import { G11 } from "./g11.js";
import { G12 } from "./g12.js";
import type { GoldenSheet } from "./kit.js";

/** The golden set G01–G12 (research "Synthetic messy-sheet golden set"), in order. */
export const GOLDEN: readonly GoldenSheet[] = [G01, G02, G03, G04, G05, G06, G07, G08, G09, G10, G11, G12];

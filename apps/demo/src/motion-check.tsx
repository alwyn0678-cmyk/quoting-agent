/**
 * Motion check (part of `npm run smoke`): the hooks that start motion, run in a DOM (happy-dom) with a stubbed
 * matchMedia and IntersectionObserver. Under prefers-reduced-motion nothing autoplays (the hero card, the
 * pipeline, the terminal), every reveal is shown at once, and the cursor glow never lights; with motion allowed
 * the same components do start, so the reduced cases are not passing by accident. A thrown error fails the run.
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register({ url: "http://localhost/quoting-agent/" });
const { runMotionChecks } = await import("./motion-run");
await runMotionChecks();

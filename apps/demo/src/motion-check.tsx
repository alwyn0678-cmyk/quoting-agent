/**
 * Motion check (part of `npm run smoke`): the home page in a DOM (happy-dom) with a stubbed matchMedia and
 * IntersectionObserver (motion-run.tsx). Its one motion, a reveal, shows everything at once under
 * prefers-reduced-motion and waits for the viewport otherwise; nothing plays, types or counts; the copy button
 * copies exactly the commands. A thrown error fails the run.
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register({ url: "http://localhost/quoting-agent/" });
const { runMotionChecks } = await import("./motion-run");
await runMotionChecks();

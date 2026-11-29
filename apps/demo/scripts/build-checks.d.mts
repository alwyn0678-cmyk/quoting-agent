/** XML namespace names: identifiers that look like URLs, never fetched. */
export declare const NAMESPACES: ReadonlySet<string>;

/** Every place a built file would load something from another origin; one line per remote load. */
export declare function remoteLoads(name: string, text: string): string[];

/** Email domains allowed beyond `.example` and `.local`. */
export declare const FICTIONAL_DOMAINS: ReadonlySet<string>;
/** Strings that must never ship. */
export declare const FORBIDDEN: readonly string[];

/** The privacy scan: email addresses on real domains and forbidden strings; one line per leak. */
export declare function privacyLeaks(name: string, text: string): string[];

/** Absolute-path references that are not under the site's base; one line per reference. */
export declare function offBaseRefs(name: string, text: string, base: string): string[];

/** github.com mentions (checked while the repository is private); one line per mention. */
export declare function repoMentions(name: string, text: string): string[];

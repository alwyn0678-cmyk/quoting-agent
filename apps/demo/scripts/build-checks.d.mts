/** XML namespace names: identifiers that look like URLs, never fetched. */
export declare const NAMESPACES: ReadonlySet<string>;

/** Every place a built file would load something from another origin; one line per remote load. */
export declare function remoteLoads(name: string, text: string): string[];

/**
 * Whether a query has the `LOAD CSV` keywords, for refusing them to read-only sessions:
 * FalkorDB runs LOAD CSV inside GRAPH.RO_QUERY, where it can read files in the
 * database's import folder or fetch URLs.
 *
 * Fails closed: it reads the raw text and does not try to skip strings or comments,
 * since any difference from a server's lexer would let the clause through (a `\r` in a
 * `//` comment ends it for a naive scanner, but not for FalkorDB). So a query that only
 * mentions "LOAD CSV" in a string or comment counts too. Between the two words it
 * accepts any run of non-word characters and comments, as the servers do; `LOAD` and
 * `CSV` must each stand alone, so `n.loadCsv` or `uploadCsv` do not count.
 *
 * A linear scan, not a regular expression: a pattern in which a comment can also be
 * read as single `/` characters backtracks exponentially on crafted input.
 *
 * Framework-free so `node --test` can import it.
 */

const isWordChar = (c: string | undefined) => c !== undefined && /[A-Za-z0-9_]/.test(c);

/** The index just past the separator (non-word characters and comments) at `from`. */
function skipSeparator(query: string, from: number): number {
    let i = from;
    while (i < query.length) {
        if (query.startsWith("/*", i)) {
            const end = query.indexOf("*/", i + 2);
            i = end < 0 ? query.length : end + 2;
        } else if (query.startsWith("//", i)) {
            const end = query.indexOf("\n", i + 2);
            i = end < 0 ? query.length : end + 1;
        } else if (!isWordChar(query[i])) {
            i += 1;
        } else {
            break;
        }
    }
    return i;
}

export function hasLoadCsvKeywords(query: string): boolean {
    const upper = query.toUpperCase();
    for (let at = upper.indexOf("LOAD"); at >= 0; at = upper.indexOf("LOAD", at + 1)) {
        const end = at + 4;
        if (isWordChar(query[at - 1]) || isWordChar(query[end])) continue;
        const csv = skipSeparator(query, end);
        if (csv > end && upper.startsWith("CSV", csv) && !isWordChar(query[csv + 3])) return true;
    }
    return false;
}

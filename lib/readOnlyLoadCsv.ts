/**
 * Whether a query has the `LOAD CSV` keywords, for refusing them to read-only sessions:
 * FalkorDB runs LOAD CSV inside GRAPH.RO_QUERY, where it can read files in the
 * database's import folder or fetch URLs.
 *
 * Fails closed: it reads the raw text and does not try to skip strings or comments,
 * since any difference from a server's lexer would let the clause through (a `\r` in a
 * `//` comment ends it for a naive scanner, but not for FalkorDB). So a query that only
 * mentions "LOAD CSV" in a string or comment counts too. Between the two words it
 * accepts any run of non-word characters and comments, as the servers do, and something
 * must separate them, so `n.loadCsv` or `uploadCsv` do not count. Nothing is required
 * before `LOAD`: FalkorDB 4.x reads `CYPHER p=1LOAD CSV …` as the parameter `p=1`
 * followed by `LOAD CSV`.
 *
 * Only ASCII letters are case-folded: the servers match keywords in ASCII only, and a
 * full `toUpperCase()` turns `ß` into `SS`, shifting every later index off the query.
 *
 * Linear in the query length, whatever its content: a single backward pass records where
 * the separator starting at each position ends, so no comment is searched more than once.
 * It keeps one 4-byte slot per character.
 *
 * Framework-free so `node --test` can import it.
 */

function isWordCode(code: number): boolean {
    return (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95;
}

const SLASH = 47;
const STAR = 42;
const NEWLINE = 10;

/** For each position, the index just past the separator (non-word characters and comments) starting there. */
function separatorEnds(query: string): (index: number) => number {
    const n = query.length;
    const end = new Int32Array(n);
    // The query's end, past the last position, is a separator end of its own.
    const endAt = (index: number) => (index < n ? end[index] : n);
    // The first `*/` and the first newline at or after i + 2 (where a comment opened at i
    // can end); -1 when none. Walking backwards, each only ever moves to i + 2.
    let close = -1;
    let newline = -1;
    for (let i = n - 1; i >= 0; i -= 1) {
        const ahead = i + 2;
        if (query.charCodeAt(ahead) === STAR && query.charCodeAt(ahead + 1) === SLASH) close = ahead;
        if (query.charCodeAt(ahead) === NEWLINE) newline = ahead;
        const code = query.charCodeAt(i);
        const next = query.charCodeAt(i + 1);
        if (code === SLASH && next === STAR) {
            end[i] = close < 0 ? n : endAt(close + 2);
        } else if (code === SLASH && next === SLASH) {
            end[i] = newline < 0 ? n : endAt(newline + 1);
        } else {
            end[i] = isWordCode(code) ? i : endAt(i + 1);
        }
    }
    return endAt;
}

export function hasLoadCsvKeywords(query: string): boolean {
    // ASCII-only folding keeps every index pointing at the same character of `query`.
    const upper = query.replace(/[a-z]+/g, (letters) => letters.toUpperCase());
    let separatorEnd: ((index: number) => number) | undefined;
    for (let at = upper.indexOf("LOAD"); at >= 0; at = upper.indexOf("LOAD", at + 1)) {
        const after = at + 4;
        if (isWordCode(upper.charCodeAt(after))) continue;
        separatorEnd ??= separatorEnds(query);
        const csv = separatorEnd(after);
        if (csv > after && upper.startsWith("CSV", csv) && !isWordCode(upper.charCodeAt(csv + 3))) return true;
    }
    return false;
}

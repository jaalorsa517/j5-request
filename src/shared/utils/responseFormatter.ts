export type ResponseFormatMode = 'pretty' | 'raw';

export type ResponseLanguage = 'json' | 'xml' | 'plaintext';

export type FormatResponseRequest = {
    id: number;
    body: string;
    mode: ResponseFormatMode;
};

export type FormatResponseResult = {
    id: number;
    formatted: string;
    language: ResponseLanguage;
};

/**
 * Payloads at or above this byte size are formatted off-main-thread via Web Worker (RNF-03).
 * Payloads below this threshold format in <0.2ms synchronously without worker round-trip flash.
 */
export const ASYNC_FORMAT_THRESHOLD_BYTES = 32 * 1024;

/**
 * Documents at or above this size disable heavy Monaco features (folding, bracket matching,
 * link detection, occurrences highlight) to prevent main-thread stalls on >10MB responses.
 */
export const LARGE_MONACO_DOCUMENT_BYTES = 1024 * 1024;

/**
 * Finds the first non-whitespace character in O(1) memory without allocating `.trim()` copies
 * on multi-megabyte strings.
 */
export function findFirstNonWhitespaceChar(text: string): string {
    const len = text.length;
    for (let i = 0; i < len; i++) {
        const code = text.charCodeAt(i);
        // Fast check for ASCII whitespace (space, tab, LF, CR, VT, FF) and BOM/NBSP
        if (code > 32 && code !== 160 && code !== 0xfeff) {
            return text[i];
        }
    }
    return '';
}

/**
 * Detects response language without allocating trimmed copies of large payloads.
 */
export function detectResponseLanguage(body: string): ResponseLanguage {
    if (!body) {
        return 'plaintext';
    }
    const firstChar = findFirstNonWhitespaceChar(body);
    if (firstChar === '{' || firstChar === '[') {
        return 'json';
    }
    if (firstChar === '<') {
        return 'xml';
    }
    return 'plaintext';
}

/**
 * Pure response formatter usable in both Web Workers, Node Worker Threads, and fast-path fallback.
 */
export function formatResponseBody(
    body: string,
    mode: ResponseFormatMode
): { formatted: string; language: ResponseLanguage } {
    const language = detectResponseLanguage(body);

    if (!body || mode === 'raw' || language !== 'json') {
        return { formatted: body, language };
    }

    try {
        const parsed = JSON.parse(body);
        return {
            formatted: JSON.stringify(parsed, null, 2),
            language,
        };
    } catch {
        return { formatted: body, language };
    }
}

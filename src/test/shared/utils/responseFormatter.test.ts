import { describe, it, expect } from 'vitest';
import {
    detectResponseLanguage,
    findFirstNonWhitespaceChar,
    formatResponseBody,
} from '@/shared/utils/responseFormatter';

describe('responseFormatter utility', () => {
    it('scans first non-whitespace character without allocating trimmed copies', () => {
        expect(findFirstNonWhitespaceChar('   \n\t\r  {"ok":1}')).toBe('{');
        expect(findFirstNonWhitespaceChar('\uFEFF  [1,2,3]')).toBe('[');
        expect(findFirstNonWhitespaceChar('   \n\t   ')).toBe('');
    });

    it('detects json, xml and plaintext accurately', () => {
        expect(detectResponseLanguage('  {"a": 1}')).toBe('json');
        expect(detectResponseLanguage('\n[1, 2]')).toBe('json');
        expect(detectResponseLanguage('  <?xml version="1.0"?><root/>')).toBe('xml');
        expect(detectResponseLanguage('plain response')).toBe('plaintext');
        expect(detectResponseLanguage('')).toBe('plaintext');
    });

    it('formats valid JSON in pretty mode and preserves raw or invalid payloads', () => {
        const pretty = formatResponseBody('{"a":1,"b":[2,3]}', 'pretty');
        expect(pretty.language).toBe('json');
        expect(pretty.formatted).toBe('{\n  "a": 1,\n  "b": [\n    2,\n    3\n  ]\n}');

        const raw = formatResponseBody('{"a":1}', 'raw');
        expect(raw.formatted).toBe('{"a":1}');

        const broken = formatResponseBody('{bad json', 'pretty');
        expect(broken.language).toBe('json');
        expect(broken.formatted).toBe('{bad json');
    });
});

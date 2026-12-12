/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi } from 'vitest';
import { effectScope, nextTick, shallowRef } from 'vue';
import {
    useResponseFormatter,
    type FormatterWorkerPort,
} from '@/renderer/composables/useResponseFormatter';
import {
    formatResponseBody,
    type FormatResponseRequest,
    type ResponseFormatMode,
} from '@/shared/utils/responseFormatter';

describe('useResponseFormatter composable (RNF-03 >10MB off-thread)', () => {
    it('delegates large >10MB JSON payloads to Web Worker without blocking and cancels stale jobs', async () => {
        const postedMessages: FormatResponseRequest[] = [];
        const terminateSpy = vi.fn();

        let workerPort: FormatterWorkerPort | null = null;
        const createMockWorker = (): FormatterWorkerPort => {
            const port: FormatterWorkerPort = {
                onmessage: null,
                onerror: null,
                postMessage(msg: FormatResponseRequest) {
                    postedMessages.push(msg);
                },
                terminate: terminateSpy,
            };
            workerPort = port;
            return port;
        };

        // Construct a >10MB valid JSON payload (~10.5 MB)
        const chunk = 'x'.repeat(1024 * 512);
        const items = Array.from({ length: 21 }, (_, idx) => `"k${idx}":"${chunk}"`);
        const tenMegabyteJson = `{${items.join(',')}}`;
        expect(tenMegabyteJson.length).toBeGreaterThan(10 * 1024 * 1024);

        const body = shallowRef(tenMegabyteJson);
        const mode = shallowRef<ResponseFormatMode>('pretty');

        const scope = effectScope();
        const state = scope.run(() =>
            useResponseFormatter({
                body,
                mode,
                thresholdBytes: 1024,
                createWorker: createMockWorker,
            })
        )!;

        expect(state.isFormatting.value).toBe(true);
        expect(state.language.value).toBe('json');
        expect(postedMessages).toHaveLength(1);
        const firstJobId = postedMessages[0].id;

        // Trigger a second update before first job completes (stale job cancellation test)
        body.value = `{"fresh":true,"pad":"${'y'.repeat(2048)}"}`;
        await nextTick();
        expect(postedMessages).toHaveLength(2);
        const secondJobId = postedMessages[1].id;

        // Simulate out-of-order stale response from first job: must be ignored
        workerPort!.onmessage?.({
            data: {
                id: firstJobId,
                formatted: '{"stale": true}',
                language: 'json',
            },
        } as MessageEvent);
        expect(state.isFormatting.value).toBe(true);
        expect(state.formattedBody.value).not.toBe('{"stale": true}');

        // Simulate current job completion from worker
        const expected = formatResponseBody(body.value, 'pretty');
        workerPort!.onmessage?.({
            data: {
                id: secondJobId,
                formatted: expected.formatted,
                language: expected.language,
            },
        } as MessageEvent);

        expect(state.isFormatting.value).toBe(false);
        expect(state.formattedBody.value).toBe(expected.formatted);

        // Switching to raw mode skips worker completely
        mode.value = 'raw';
        await nextTick();
        expect(state.isFormatting.value).toBe(false);
        expect(state.formattedBody.value).toBe(body.value);
        expect(postedMessages).toHaveLength(2);

        scope.stop();
        expect(terminateSpy).toHaveBeenCalledTimes(1);
    });

    it('recovers gracefully when worker emits error or is unavailable', async () => {
        let capturedPort: FormatterWorkerPort | null = null;
        const body = shallowRef(`{"data":"${'a'.repeat(2048)}"}`);
        const mode = shallowRef<ResponseFormatMode>('pretty');

        const scope = effectScope();
        const state = scope.run(() =>
            useResponseFormatter({
                body,
                mode,
                thresholdBytes: 128,
                createWorker: () => {
                    capturedPort = {
                        onmessage: null,
                        onerror: null,
                        postMessage: vi.fn(),
                        terminate: vi.fn(),
                    };
                    return capturedPort;
                },
            })
        )!;

        expect(state.isFormatting.value).toBe(true);
        capturedPort!.onerror?.({} as ErrorEvent);
        expect(state.isFormatting.value).toBe(false);
        expect(state.formattedBody.value).toBe(body.value);
        scope.stop();

        // Fallback when createWorker returns null
        const fallbackScope = effectScope();
        const fallbackState = fallbackScope.run(() =>
            useResponseFormatter({
                body: shallowRef(`{"fallback":"${'b'.repeat(256)}"}`),
                mode: shallowRef<ResponseFormatMode>('pretty'),
                thresholdBytes: 64,
                createWorker: () => null,
            })
        )!;

        await Promise.resolve();
        expect(fallbackState.isFormatting.value).toBe(false);
        expect(fallbackState.formattedBody.value).toContain('\n  "fallback":');
        fallbackScope.stop();
    });
});

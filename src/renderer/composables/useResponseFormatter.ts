import { onScopeDispose, readonly, shallowRef, toValue, watch, type MaybeRefOrGetter } from 'vue';
import ResponseFormatterWorker from '@/renderer/workers/responseFormatter.worker?worker&inline';
import {
    ASYNC_FORMAT_THRESHOLD_BYTES,
    detectResponseLanguage,
    formatResponseBody,
    type FormatResponseRequest,
    type FormatResponseResult,
    type ResponseFormatMode,
    type ResponseLanguage,
} from '@/shared/utils/responseFormatter';

export type FormatterWorkerPort = {
    onmessage: ((event: MessageEvent<FormatResponseResult>) => void) | null;
    onerror: ((event: ErrorEvent) => void) | null;
    postMessage: (message: FormatResponseRequest) => void;
    terminate: () => void;
};

export type UseResponseFormatterOptions = {
    body: MaybeRefOrGetter<string>;
    mode: MaybeRefOrGetter<ResponseFormatMode>;
    thresholdBytes?: number;
    createWorker?: () => FormatterWorkerPort | null;
};

function defaultCreateWorker(): FormatterWorkerPort | null {
    if (typeof Worker === 'undefined') {
        return null;
    }
    try {
        return new ResponseFormatterWorker() as unknown as FormatterWorkerPort;
    } catch {
        return null;
    }
}

export function useResponseFormatter(options: UseResponseFormatterOptions) {
    const thresholdBytes = options.thresholdBytes ?? ASYNC_FORMAT_THRESHOLD_BYTES;
    const createWorkerFn = options.createWorker ?? defaultCreateWorker;

    const formattedBody = shallowRef<string>('');
    const language = shallowRef<ResponseLanguage>('plaintext');
    const isFormatting = shallowRef<boolean>(false);

    let workerInstance: FormatterWorkerPort | null = null;
    let activeJobId = 0;

    function disposeWorker() {
        if (workerInstance) {
            workerInstance.onmessage = null;
            workerInstance.onerror = null;
            workerInstance.terminate();
            workerInstance = null;
        }
    }

    function ensureWorker(): FormatterWorkerPort | null {
        if (workerInstance) {
            return workerInstance;
        }
        const created = createWorkerFn();
        if (!created) {
            return null;
        }

        created.onmessage = (event: MessageEvent<FormatResponseResult>) => {
            const payload = event.data;
            if (!payload || payload.id !== activeJobId) {
                return;
            }
            formattedBody.value = payload.formatted;
            language.value = payload.language;
            isFormatting.value = false;
        };

        created.onerror = () => {
            // Graceful fallback to raw payload if worker encounters an unexpected runtime error
            isFormatting.value = false;
            disposeWorker();
        };

        workerInstance = created;
        return workerInstance;
    }

    watch(
        [() => toValue(options.body), () => toValue(options.mode)],
        ([nextBody, nextMode]) => {
            const safeBody = typeof nextBody === 'string' ? nextBody : '';
            const safeMode: ResponseFormatMode = nextMode === 'raw' ? 'raw' : 'pretty';
            const jobId = ++activeJobId;

            const detectedLanguage = detectResponseLanguage(safeBody);
            language.value = detectedLanguage;

            // Raw mode, empty payload, or non-JSON needs zero parsing regardless of size
            if (!safeBody || safeMode === 'raw' || detectedLanguage !== 'json') {
                isFormatting.value = false;
                formattedBody.value = safeBody;
                return;
            }

            // Fast synchronous path for small payloads (< thresholdBytes)
            if (safeBody.length < thresholdBytes) {
                isFormatting.value = false;
                formattedBody.value = formatResponseBody(safeBody, safeMode).formatted;
                return;
            }

            // Large JSON payload (e.g. >10MB): offload pretty-printing to Web Worker (RNF-03)
            const worker = ensureWorker();
            if (worker) {
                isFormatting.value = true;
                // Keep raw text accessible immediately until worker finishes formatting
                formattedBody.value = safeBody;
                worker.postMessage({
                    id: jobId,
                    body: safeBody,
                    mode: safeMode,
                });
                return;
            }

            // Headless environment fallback without native Web Worker support
            isFormatting.value = true;
            Promise.resolve().then(() => {
                if (jobId !== activeJobId) {
                    return;
                }
                formattedBody.value = formatResponseBody(safeBody, safeMode).formatted;
                isFormatting.value = false;
            });
        },
        { immediate: true }
    );

    onScopeDispose(() => {
        activeJobId++;
        disposeWorker();
    });

    return {
        formattedBody: readonly(formattedBody),
        language: readonly(language),
        isFormatting: readonly(isFormatting),
    };
}

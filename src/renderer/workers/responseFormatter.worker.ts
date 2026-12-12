import {
    formatResponseBody,
    type FormatResponseRequest,
    type FormatResponseResult,
} from '@/shared/utils/responseFormatter';

const workerScope = globalThis as unknown as {
    onmessage: ((event: MessageEvent<FormatResponseRequest>) => void) | null;
    postMessage: (message: FormatResponseResult) => void;
};

workerScope.onmessage = (event: MessageEvent<FormatResponseRequest>) => {
    const { id, body, mode } = event.data;
    const { formatted, language } = formatResponseBody(body ?? '', mode ?? 'pretty');
    workerScope.postMessage({ id, formatted, language });
};

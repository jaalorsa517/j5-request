import { parentPort } from 'node:worker_threads';
import {
    formatResponseBody,
    type ResponseFormatMode,
} from '@/shared/utils/responseFormatter';

export type WorkerIncomingMessage =
    | 'ping'
    | { type: 'ping'; payload?: unknown }
    | { type: 'format-response'; id: number; body: string; mode?: ResponseFormatMode };

type UtilityParentPort = {
    on: (event: 'message', listener: (messageEvent: { data?: unknown } | unknown) => void) => void;
    postMessage: (value: unknown) => void;
};

function resolvePort(): UtilityParentPort | null {
    if (parentPort) {
        return parentPort;
    }
    const electronUtilityPort = (process as unknown as { parentPort?: UtilityParentPort }).parentPort;
    return electronUtilityPort ?? null;
}

export function handleWorkerMessage(rawMessage: unknown, reply: (response: unknown) => void): void {
    const message =
        typeof rawMessage === 'object' &&
        rawMessage !== null &&
        'data' in rawMessage &&
        !('type' in rawMessage)
            ? (rawMessage as { data: unknown }).data
            : rawMessage;

    if (
        typeof message === 'object' &&
        message !== null &&
        'type' in message &&
        (message as { type: unknown }).type === 'format-response'
    ) {
        const req = message as {
            type: 'format-response';
            id: number;
            body: string;
            mode?: ResponseFormatMode;
        };
        const { formatted, language } = formatResponseBody(req.body ?? '', req.mode ?? 'pretty');
        reply({
            type: 'format-response:result',
            id: req.id,
            formatted,
            language,
        });
        return;
    }

    reply({ type: 'pong', original: message });
}

const activePort = resolvePort();

if (activePort) {
    activePort.on('message', (incoming) => {
        handleWorkerMessage(incoming, (response) => {
            activePort.postMessage(response);
        });
    });
}

import vm from 'node:vm';
import { Worker } from 'node:worker_threads';
import type { ExecutionContext, ScriptResult } from '@/shared/types';

const DEFAULT_SCRIPT_TIMEOUT_MS = 500;

const VM_BOOTSTRAP_SOURCE = `
(function(__bridgeGet, __bridgeSetJson, __bridgeLog, __hasResponse, __responseMetaJson, __responseDataJson, __isResponseString) {
    'use strict';

    const parseSafe = (jsonText) => {
        try {
            return JSON.parse(jsonText);
        } catch {
            return null;
        }
    };

    const environmentApi = Object.freeze({
        get(key) {
            try {
                const raw = __bridgeGet(String(key));
                return raw === undefined ? undefined : parseSafe(raw);
            } catch {
                throw new Error('Failed to read environment variable');
            }
        },
        set(key, value) {
            const serialized = value === undefined ? 'null' : JSON.stringify(value);
            try {
                __bridgeSetJson(String(key), serialized ?? 'null');
            } catch {
                throw new Error('Failed to update environment variable');
            }
        }
    });

    let responseApi = undefined;
    if (__hasResponse) {
        const meta = parseSafe(__responseMetaJson) || { status: 0, statusText: '', headers: {} };
        const bodyValue = __isResponseString ? __responseDataJson : parseSafe(__responseDataJson);

        responseApi = Object.freeze({
            code: meta.status,
            status: meta.status,
            statusText: meta.statusText,
            headers: Object.freeze(meta.headers || {}),
            body: bodyValue,
            json() {
                if (typeof bodyValue === 'string') {
                    return parseSafe(bodyValue);
                }
                return bodyValue;
            },
            text() {
                if (typeof bodyValue === 'object' && bodyValue !== null) {
                    return JSON.stringify(bodyValue);
                }
                return String(bodyValue);
            }
        });
    }

    const formatLogArgs = (args) => args.map((item) => {
        if (typeof item === 'string') return item;
        try {
            return JSON.stringify(item);
        } catch {
            return String(item);
        }
    });

    globalThis.pm = Object.freeze({
        environment: environmentApi,
        response: responseApi
    });

    globalThis.console = Object.freeze({
        log(...args) {
            try { __bridgeLog('log', formatLogArgs(args)); } catch {}
        },
        warn(...args) {
            try { __bridgeLog('warn', formatLogArgs(args)); } catch {}
        },
        error(...args) {
            try { __bridgeLog('error', formatLogArgs(args)); } catch {}
        }
    });
})
`;

export type ScriptLogEntry = {
    level: 'log' | 'warn' | 'error';
    args: string[];
};

/**
 * Runs user script inside a hardened VM context with:
 * - Null-prototype global sandbox
 * - Disabled string/WASM dynamic code generation (`eval`, `new Function`, `WebAssembly`)
 * - Zero host-realm object or prototype references exposed to user code (RNF-05)
 */
export function runInHardenedVm(
    scriptCode: string,
    context: ExecutionContext,
    timeoutMs: number = DEFAULT_SCRIPT_TIMEOUT_MS,
    onLog?: (entry: ScriptLogEntry) => void
): ScriptResult {
    if (!scriptCode || !scriptCode.trim()) {
        return { success: true, environment: { ...context.environment } };
    }

    const envCopy: Record<string, any> = { ...context.environment };

    const sandbox = Object.create(null);
    const vmContext = vm.createContext(sandbox, {
        codeGeneration: {
            strings: false,
            wasm: false,
        },
    });

    const bridgeGet = (key: string): string | undefined => {
        if (!Object.prototype.hasOwnProperty.call(envCopy, key)) {
            return undefined;
        }
        return JSON.stringify(envCopy[key]);
    };

    const bridgeSetJson = (key: string, serializedValue: string): void => {
        if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
            return;
        }
        envCopy[key] = JSON.parse(serializedValue);
    };

    const bridgeLog = (level: 'log' | 'warn' | 'error', args: string[]): void => {
        if (onLog) {
            onLog({ level, args });
            return;
        }
        if (level === 'error') {
            console.error('[Script Error]', ...args);
        } else if (level === 'warn') {
            console.warn('[Script Warn]', ...args);
        } else {
            console.log('[Script Log]', ...args);
        }
    };

    const hasResponse = Boolean(context.response);
    const responseMetaJson = hasResponse
        ? JSON.stringify({
              status: context.response!.status,
              statusText: context.response!.statusText,
              headers: context.response!.headers ?? {},
          })
        : '';
    const isResponseString = hasResponse && typeof context.response!.data === 'string';
    const responseDataJson = hasResponse
        ? isResponseString
            ? (context.response!.data as string)
            : JSON.stringify(context.response!.data ?? null)
        : '';

    try {
        const bootstrapFn = vm.runInContext(VM_BOOTSTRAP_SOURCE, vmContext, {
            timeout: timeoutMs,
            displayErrors: false,
        });

        bootstrapFn(
            bridgeGet,
            bridgeSetJson,
            bridgeLog,
            hasResponse,
            responseMetaJson,
            responseDataJson,
            isResponseString
        );

        vm.runInContext(scriptCode, vmContext, {
            timeout: timeoutMs,
            displayErrors: true,
        });

        return {
            success: true,
            environment: envCopy,
        };
    } catch (error: any) {
        return {
            success: false,
            error: error?.message || String(error),
        };
    }
}

/**
 * Self-contained worker script executed in an isolated V8 Worker Thread with memory limits,
 * ensuring user scripts never block Electron's Main Process Event Loop.
 */
const ISOLATED_WORKER_ENTRY = `
const { parentPort, workerData } = require('node:worker_threads');
const vm = require('node:vm');

const bootstrapSource = ${JSON.stringify(VM_BOOTSTRAP_SOURCE)};

function executeIsolated() {
    const { scriptCode, context, timeoutMs } = workerData;
    const envCopy = Object.assign({}, (context && context.environment) || {});
    const logs = [];

    const sandbox = Object.create(null);
    const vmContext = vm.createContext(sandbox, {
        codeGeneration: { strings: false, wasm: false }
    });

    const bridgeGet = (key) => {
        if (!Object.prototype.hasOwnProperty.call(envCopy, key)) return undefined;
        return JSON.stringify(envCopy[key]);
    };

    const bridgeSetJson = (key, serializedValue) => {
        if (key === '__proto__' || key === 'constructor' || key === 'prototype') return;
        envCopy[key] = JSON.parse(serializedValue);
    };

    const bridgeLog = (level, args) => {
        logs.push({ level, args });
    };

    const hasResponse = Boolean(context && context.response);
    const responseMetaJson = hasResponse
        ? JSON.stringify({
              status: context.response.status,
              statusText: context.response.statusText,
              headers: context.response.headers || {}
          })
        : '';
    const isResponseString = hasResponse && typeof context.response.data === 'string';
    const responseDataJson = hasResponse
        ? (isResponseString ? context.response.data : JSON.stringify(context.response.data ?? null))
        : '';

    try {
        const bootstrapFn = vm.runInContext(bootstrapSource, vmContext, {
            timeout: timeoutMs,
            displayErrors: false
        });
        bootstrapFn(
            bridgeGet,
            bridgeSetJson,
            bridgeLog,
            hasResponse,
            responseMetaJson,
            responseDataJson,
            isResponseString
        );
        vm.runInContext(scriptCode, vmContext, {
            timeout: timeoutMs,
            displayErrors: true
        });
        parentPort.postMessage({ success: true, environment: envCopy, logs });
    } catch (error) {
        parentPort.postMessage({
            success: false,
            error: (error && error.message) ? error.message : String(error),
            logs
        });
    }
}

executeIsolated();
`;

export class ScriptExecuter {
    private readonly timeoutMs: number;

    constructor(timeoutMs: number = DEFAULT_SCRIPT_TIMEOUT_MS) {
        this.timeoutMs = timeoutMs;
    }

    /**
     * Synchronous hardened execution (compatible with existing sync callers/tests).
     */
    execute(scriptCode: string, context: ExecutionContext): ScriptResult {
        return runInHardenedVm(scriptCode, context, this.timeoutMs);
    }

    /**
     * Off-main-thread execution inside an isolated Worker Thread with V8 heap caps
     * and preemptive termination so slow/infinite scripts never stall Electron IPC.
     */
    async executeAsync(scriptCode: string, context: ExecutionContext): Promise<ScriptResult> {
        if (!scriptCode || !scriptCode.trim()) {
            return { success: true, environment: { ...context.environment } };
        }

        return new Promise<ScriptResult>((resolve) => {
            let settled = false;

            const worker = new Worker(ISOLATED_WORKER_ENTRY, {
                eval: true,
                workerData: {
                    scriptCode,
                    context,
                    timeoutMs: this.timeoutMs,
                },
                resourceLimits: {
                    maxOldGenerationSizeMb: 32,
                    maxYoungGenerationSizeMb: 16,
                },
            });

            const hardTimer = setTimeout(() => {
                if (settled) return;
                settled = true;
                void worker.terminate();
                resolve({
                    success: false,
                    error: `Script execution timed out after ${this.timeoutMs}ms`,
                });
            }, this.timeoutMs + 150);

            const finish = (result: ScriptResult, logs?: ScriptLogEntry[]) => {
                if (settled) return;
                settled = true;
                clearTimeout(hardTimer);

                if (Array.isArray(logs)) {
                    for (const entry of logs) {
                        if (entry.level === 'error') {
                            console.error('[Script Error]', ...entry.args);
                        } else if (entry.level === 'warn') {
                            console.warn('[Script Warn]', ...entry.args);
                        } else {
                            console.log('[Script Log]', ...entry.args);
                        }
                    }
                }

                resolve(result);
            };

            worker.once('message', (msg: ScriptResult & { logs?: ScriptLogEntry[] }) => {
                const { logs, ...result } = msg;
                finish(result, logs);
            });

            worker.once('error', (err: Error) => {
                finish({
                    success: false,
                    error: err.message || String(err),
                });
            });

            worker.once('exit', (code: number) => {
                if (!settled && code !== 0) {
                    finish({
                        success: false,
                        error: `Script worker terminated unexpectedly (exit code ${code})`,
                    });
                }
            });
        });
    }
}

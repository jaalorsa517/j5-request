import { vi, beforeEach } from 'vitest';

// Mock window.electron only if window exists (renderer tests)
if (typeof window !== 'undefined') {
    (window as any).electron = {
        ipcRenderer: {
            send: vi.fn(),
            on: vi.fn(),
            invoke: vi.fn(),
            removeListener: vi.fn(),
            off: vi.fn(),
        },
        fs: {
            readDir: vi.fn(),
            readFile: vi.fn(),
            readTextFile: vi.fn(),
            writeFile: vi.fn(),
            writeTextFile: vi.fn(),
            createDirectory: vi.fn(),
            rename: vi.fn(),
            delete: vi.fn(),
            saveRequests: vi.fn(),
            readAllRequests: vi.fn(),
            selectFolder: vi.fn(),
            selectFile: vi.fn(),
            saveFileDialog: vi.fn(),
            watch: vi.fn(),
            onChanged: vi.fn(() => () => {}),
            getUserDataPath: vi.fn(),
            getGlobalsPath: vi.fn(),
            makeRelative: vi.fn(),
        },
        app: {
            getInfo: vi.fn().mockResolvedValue({
                name: 'J5-Request',
                version: '1.0.0',
                author: 'jaalorsa',
                description: 'Mock description'
            }),
            openExternal: vi.fn().mockResolvedValue(undefined),
        },
        git: {
            getStatus: vi.fn(),
            isRepository: vi.fn(),
            initRepository: vi.fn(),
            stage: vi.fn(),
            unstage: vi.fn(),
            commit: vi.fn(),
            push: vi.fn(),
            pull: vi.fn(),
            checkout: vi.fn(),
            getBranches: vi.fn(),
            findRepos: vi.fn(),
            getFileContent: vi.fn(),
        },
        request: {
            execute: vi.fn()
        },
        import: {
            fromContent: vi.fn(),
            detectFormat: vi.fn(),
        },
        export: {
            toClipboard: vi.fn(),
            toFile: vi.fn(),
            generate: vi.fn()
        },
        ssl: {
            selectCertificateFile: vi.fn()
        },
        environment: {
            load: vi.fn(),
            save: vi.fn(),
        }
    };

    // Mock matchMedia
    Object.defineProperty(window, 'matchMedia', {
        writable: true,
        value: vi.fn().mockImplementation(query => ({
            matches: false,
            media: query,
            onchange: null,
            addListener: vi.fn(),
            removeListener: vi.fn(),
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
            dispatchEvent: vi.fn(),
        }))
    });

    // Mock alert
    (window as any).alert = vi.fn();

    // Ensure Web Storage works reliably under Node 25+/26 + jsdom
    let workingStorage: Storage | null = null;
    try {
        const descriptor = Object.getOwnPropertyDescriptor(window, 'localStorage');
        const candidate = descriptor?.value;
        if (candidate && typeof candidate.getItem === 'function' && typeof candidate.clear === 'function') {
            workingStorage = candidate;
        }
    } catch {
        workingStorage = null;
    }

    if (!workingStorage) {
        const store = new Map<string, string>();
        workingStorage = {
            get length() {
                return store.size;
            },
            clear() {
                store.clear();
            },
            getItem(key: string) {
                return store.has(key) ? store.get(key)! : null;
            },
            key(index: number) {
                return Array.from(store.keys())[index] ?? null;
            },
            removeItem(key: string) {
                store.delete(key);
            },
            setItem(key: string, value: string) {
                store.set(key, String(value));
            },
        };
    }

    Object.defineProperty(window, 'localStorage', {
        value: workingStorage,
        configurable: true,
        writable: true,
    });
    Object.defineProperty(globalThis, 'localStorage', {
        value: workingStorage,
        configurable: true,
        writable: true,
    });
}

// Reset localStorage and mocks only safely
beforeEach(() => {
    if (typeof window !== 'undefined' && typeof window.localStorage?.clear === 'function') {
        window.localStorage.clear();
    }
    vi.clearAllMocks();
});

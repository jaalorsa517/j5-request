import fs from 'fs/promises';
import path from 'path';
import chokidar from 'chokidar';
import type { J5FileEntry } from '@/shared/types';
import { parseJson, serializeJson } from '@/shared/utils/json-helpers';

const MAX_CONCURRENT_FS_OPS = 32;

/**
 * Lightweight concurrency limiter to prevent EMFILE descriptor exhaustion
 * while running parallel directory/file scans.
 */
function createConcurrencyLimiter(concurrency: number) {
    let activeCount = 0;
    const queue: Array<() => void> = [];

    const next = () => {
        activeCount--;
        const pending = queue.shift();
        if (pending) {
            pending();
        }
    };

    return async function runLimited<T>(task: () => Promise<T>): Promise<T> {
        if (activeCount >= concurrency) {
            await new Promise<void>((resolve) => {
                queue.push(resolve);
            });
        }
        activeCount++;
        try {
            return await task();
        } finally {
            next();
        }
    };
}

export function shouldIgnoreWatchedPath(rootDir: string, candidatePath: string): boolean {
    const relative = path.relative(rootDir, candidatePath);
    if (!relative || relative.startsWith('..')) {
        return false;
    }
    const segments = relative.split(/[\\/]/);
    return segments.some((segment) => segment.startsWith('.') || segment === 'node_modules');
}

export class FileSystemService {
    private watcher: ReturnType<typeof chokidar.watch> | null = null;

    async readDirRecursive(dirPath: string): Promise<J5FileEntry[]> {
        const limit = createConcurrencyLimiter(MAX_CONCURRENT_FS_OPS);
        return this.scanDirParallel(dirPath, limit);
    }

    private async scanDirParallel(
        dirPath: string,
        limit: <T>(task: () => Promise<T>) => Promise<T>
    ): Promise<J5FileEntry[]> {
        try {
            const entries = await limit(() => fs.readdir(dirPath, { withFileTypes: true }));
            const directoryTasks: Array<Promise<J5FileEntry>> = [];
            const fileEntries: J5FileEntry[] = [];

            for (const entry of entries) {
                // RF-01: Filter out hidden files and node_modules
                if (entry.name.startsWith('.') || entry.name === 'node_modules') {
                    continue;
                }

                const fullPath = path.join(dirPath, entry.name);

                if (entry.isDirectory()) {
                    directoryTasks.push(
                        this.scanDirParallel(fullPath, limit).then((children) => ({
                            name: entry.name,
                            path: fullPath,
                            type: 'directory' as const,
                            children,
                        }))
                    );
                } else if (entry.name.endsWith('.j5request')) {
                    fileEntries.push({
                        name: entry.name,
                        path: fullPath,
                        type: 'file',
                    });
                }
            }

            const directoryEntries = await Promise.all(directoryTasks);
            const results = [...directoryEntries, ...fileEntries];

            // Sort directories first, then files
            return results.sort((a, b) => {
                if (a.type === b.type) return a.name.localeCompare(b.name);
                return a.type === 'directory' ? -1 : 1;
            });
        } catch (error) {
            console.error(`Error reading directory ${dirPath}:`, error);
            return [];
        }
    }

    async readFile(filePath: string): Promise<any> {
        const content = await fs.readFile(filePath, 'utf-8');
        return parseJson<any>(content);
    }

    async readTextFile(filePath: string): Promise<string> {
        return await fs.readFile(filePath, 'utf-8');
    }

    async writeTextFile(filePath: string, content: string): Promise<void> {
        const dir = path.dirname(filePath);
        await fs.mkdir(dir, { recursive: true });
        await fs.writeFile(filePath, content, 'utf-8');
    }

    /**
     * Writes a request to disk.
     * RNF-01: Uses serializeJson for deterministic sorting.
     */
    async writeFile(filePath: string, content: any): Promise<void> {
        const stringContent = serializeJson(content);
        const dir = path.dirname(filePath);
        await fs.mkdir(dir, { recursive: true });
        await fs.writeFile(filePath, stringContent, 'utf-8');
    }

    /**
     * Saves multiple imported requests to disk.
     * Generates safe filenames based on request name/method.
     */
    async saveImportedRequests(requests: any[], targetDir: string): Promise<string[]> {
        const savedPaths: string[] = [];
        try {
            await fs.mkdir(targetDir, { recursive: true });
        } catch (error: any) {
            if (error.code !== 'EEXIST') throw error;
        }

        for (const req of requests) {
            const safeName = (req.name || 'Request')
                .replace(/[^a-z0-9]/gi, '-')
                .replace(/-+/g, '-')
                .replace(/^-|-$/g, '');

            let filename = `${req.method || 'GET'}-${safeName}.j5request`;
            let filePath = path.join(targetDir, filename);

            let counter = 1;
            while (await this.fileExists(filePath)) {
                filename = `${req.method || 'GET'}-${safeName}-${counter}.j5request`;
                filePath = path.join(targetDir, filename);
                counter++;
            }

            await this.writeFile(filePath, req);
            savedPaths.push(filePath);
        }
        return savedPaths;
    }

    private async fileExists(targetPath: string): Promise<boolean> {
        try {
            await fs.access(targetPath);
            return true;
        } catch {
            return false;
        }
    }

    async createDirectory(dirPath: string): Promise<void> {
        await fs.mkdir(dirPath, { recursive: true });
    }

    async renamePath(oldPath: string, newPath: string): Promise<void> {
        await fs.rename(oldPath, newPath);
    }

    async deletePath(pathToDelete: string): Promise<void> {
        await fs.rm(pathToDelete, { recursive: true, force: true });
    }

    async readAllRequests(dirPath: string): Promise<any[]> {
        const limit = createConcurrencyLimiter(MAX_CONCURRENT_FS_OPS);
        return this.readAllRequestsParallel(dirPath, limit);
    }

    private async readAllRequestsParallel(
        dirPath: string,
        limit: <T>(task: () => Promise<T>) => Promise<T>
    ): Promise<any[]> {
        try {
            const entries = await limit(() => fs.readdir(dirPath, { withFileTypes: true }));
            const tasks: Array<Promise<any[]>> = [];

            for (const entry of entries) {
                if (entry.name.startsWith('.') || entry.name === 'node_modules') {
                    continue;
                }

                const fullPath = path.join(dirPath, entry.name);

                if (entry.isDirectory()) {
                    tasks.push(this.readAllRequestsParallel(fullPath, limit));
                } else if (entry.name.endsWith('.j5request')) {
                    tasks.push(
                        limit(async () => {
                            try {
                                const content = await fs.readFile(fullPath, 'utf-8');
                                return [parseJson<any>(content)];
                            } catch (e) {
                                console.error(`Error reading request ${fullPath}`, e);
                                return [];
                            }
                        })
                    );
                }
            }

            const nestedResults = await Promise.all(tasks);
            return nestedResults.flat();
        } catch (e) {
            console.error(`Error reading dir ${dirPath}`, e);
            return [];
        }
    }

    watch(dirPath: string, onChange: (event: string, changedPath: string) => void) {
        this.stopWatch();

        this.watcher = chokidar.watch(dirPath, {
            ignored: (candidatePath: string) => shouldIgnoreWatchedPath(dirPath, candidatePath),
            persistent: true,
            ignoreInitial: true,
            depth: 99,
        });

        this.watcher.on('all', (event: string, changedPath: string) => {
            onChange(event, changedPath);
        });
    }

    stopWatch() {
        if (this.watcher) {
            this.watcher.close();
            this.watcher = null;
        }
    }
}

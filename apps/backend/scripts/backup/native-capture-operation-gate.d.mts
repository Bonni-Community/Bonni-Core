type Options = { environment?: NodeJS.ProcessEnv; storageRoot?: string };
export function nativeCaptureRequiresQuiescence(options?: Options): boolean;
export function assertNativeCaptureOperationSafe(operation: string, options?: Options): void;
export function recordNativeCapturePresence(options?: Options): void;

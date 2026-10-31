export const errorMessage = (error: unknown): string => error instanceof Error ? error.message : String(error);
export const errorCode = (error: unknown): unknown => typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;

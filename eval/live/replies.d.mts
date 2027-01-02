export declare const MODEL_CALL: RegExp;
export declare function forwardUrl(url: string, base: string): string;
export declare function steadied(url: string, body: Record<string, unknown>, seed: number): Record<string, unknown>;
export declare function missedModelCall(request: { method: string; url: string; body: string | null | undefined }): boolean;
export declare function pagesIn(body: string): Set<number>;
export interface Reply {
  text: string;
  thinking: string;
  tools: string[];
  usage: Record<string, unknown> | null;
  finish: string | null;
  error?: string;
}
export declare function readReply(url: string, body: string): Reply;

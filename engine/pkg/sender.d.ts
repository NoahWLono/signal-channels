/* tslint:disable */
/* eslint-disable */

export class ReadIssuer {
    free(): void;
    [Symbol.dispose](): void;
    issue(channel: Uint8Array, epoch: number, ticket: Uint8Array): Uint8Array;
    constructor(seed: Uint8Array);
    public_key(): Uint8Array;
    verify(channel: Uint8Array, epoch: number, cursor: number, proof: Uint8Array): void;
}

export class ReadPass {
    free(): void;
    [Symbol.dispose](): void;
    constructor(issuer: Uint8Array, channel: Uint8Array, epoch: number, ticket: Uint8Array, proof: Uint8Array);
    present(cursor: number): Uint8Array;
}

export function begin(): Promise<string>;

export function open_post(record: Uint8Array, id: string, index: number, cipher: Uint8Array): Promise<string>;

export function receive(distribution: Uint8Array, index: number): Promise<string>;

export function seal(record: Uint8Array, id: string, index: number, data: Uint8Array): Promise<string>;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly __wbg_readissuer_free: (a: number, b: number) => void;
    readonly __wbg_readpass_free: (a: number, b: number) => void;
    readonly begin: () => number;
    readonly open_post: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => number;
    readonly readissuer_issue: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => void;
    readonly readissuer_new: (a: number, b: number, c: number) => void;
    readonly readissuer_public_key: (a: number, b: number) => void;
    readonly readissuer_verify: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => void;
    readonly readpass_new: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number) => void;
    readonly readpass_present: (a: number, b: number, c: number) => void;
    readonly receive: (a: number, b: number, c: number) => number;
    readonly seal: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => number;
    readonly __wasm_bindgen_func_elem_251: (a: number, b: number) => void;
    readonly __wasm_bindgen_func_elem_288: (a: number, b: number, c: number, d: number) => void;
    readonly __wasm_bindgen_func_elem_290: (a: number, b: number, c: number, d: number) => void;
    readonly __wbindgen_export: (a: number) => void;
    readonly __wbindgen_export2: (a: number, b: number) => number;
    readonly __wbindgen_export3: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_add_to_stack_pointer: (a: number) => number;
    readonly __wbindgen_export4: (a: number, b: number, c: number) => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;

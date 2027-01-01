/** Freestanding Swift, compiled by scripts/build-embedded-rules.sh. No WASI or async startup. */
export function embeddedRules<T>(artifact: { wasm: string }): T {
    const bytes = Uint8Array.from(atob(artifact.wasm), c => c.charCodeAt(0));
    return new WebAssembly.Instance(new WebAssembly.Module(bytes)).exports as T;
}

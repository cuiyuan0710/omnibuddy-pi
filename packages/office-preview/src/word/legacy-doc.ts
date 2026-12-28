// Use the pinned WASM entry so the editor, import worker and font packs stay
// out of both renderer builds.
import { setWasmSource, wasmPackageToArrayBuffer, wasmParseDocx } from "@extend-ai/react-docx/internal";
import wasmUrl from "@extend-ai/react-docx/docx_wasm_bg.wasm?url";

setWasmSource(wasmUrl);

// Normalize the legacy Word container in memory so both formats use the same
// read-only surface. Never write a converted file back to the workspace.
export async function convertLegacyDoc(data: ArrayBuffer) {
  const document = await wasmParseDocx(data);
  return wasmPackageToArrayBuffer(document);
}

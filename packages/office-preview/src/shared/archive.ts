import { unzipSync } from "fflate";

// Check the declared XML and image sizes without inflating the archive.
export function checkArchive(data: ArrayBuffer) {
  let count = 0;
  let total = 0;
  unzipSync(new Uint8Array(data), {
    filter({ originalSize }) {
      total += originalSize;
      if (++count > 4000 || originalSize > 64 * 1024 * 1024 || total > 256 * 1024 * 1024) {
        throw new Error("文档解压后过大，暂不支持预览");
      }
      return false;
    },
  });
}

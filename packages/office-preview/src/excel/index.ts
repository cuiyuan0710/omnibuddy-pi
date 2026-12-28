import { createXlsxViewer, setWasmSource } from "@extend-ai/react-xlsx/vanilla";
import wasmUrl from "@extend-ai/react-xlsx/duke_sheets_wasm_bg.wasm?url";
import { checkArchive } from "../shared/archive";
import { restrictDocumentLinks } from "../shared/document-links";

setWasmSource(wasmUrl);

export interface WorkbookSheets {
  names: string[];
  active: number;
}

interface WorkbookOptions {
  initialSheet?: string;
  onSheets: (sheets: WorkbookSheets) => void;
  onError: (error: unknown) => void;
}

export function openWorkbook(file: ArrayBuffer, fileName: string) {
  if (!fileName.toLowerCase().endsWith(".xls")) checkArchive(file);

  return {
    kind: "excel" as const,
    mount(container: HTMLElement, options: WorkbookOptions) {
      const viewer = createXlsxViewer(container, {
        file,
        fileName,
        locale: "zh-CN",
        // FileExcel owns the loading indicator, including during viewer initialization.
        messages: { loadingWorkbook: "" },
        height: "100%",
        readOnly: true,
        rounded: false,
        showDefaultToolbar: false,
        enableCanvasSelectionAnimation: false,
        // Dark mode recolors the sheet and adjusts the workbook's text contrast.
        isDark: false,
        selectionColor: "#217346",
        loadingState: null,
        emptyState: null,
        errorState: null,
        fileTooLargeState: null,
      });
      restrictDocumentLinks(viewer.element);

      let names: string[] | undefined;
      let active = -1;
      viewer.subscribe(({ error, isLoading, tabs, activeTabIndex, setActiveTabIndex }) => {
        if (error) return options.onError(error);
        if (isLoading || active === activeTabIndex) return;
        if (!names) {
          names = tabs.map((tab) => tab.name);
          const saved = options.initialSheet ? names.indexOf(options.initialSheet) : -1;
          if (saved >= 0 && saved !== activeTabIndex) {
            setActiveTabIndex(saved);
            return;
          }
        }
        active = activeTabIndex;
        options.onSheets({ names, active });
      });
      return {
        selectSheet: (index: number) => viewer.getController()?.setActiveTabIndex(index),
        destroy: () => viewer.destroy(),
      };
    },
  };
}

export type Workbook = ReturnType<typeof openWorkbook>;

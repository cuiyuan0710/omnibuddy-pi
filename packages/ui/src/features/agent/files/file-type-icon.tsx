import { File } from "lucide-react";
import { memo, useContext, useState } from "react";
import { AppIcon } from "@/components/app/app-icon";
import { ResolvedThemeContext } from "@/hooks/use-theme";

declare const __MATERIAL_ICON_NAMES__: string[];
const availableIcons = new Set(__MATERIAL_ICON_NAMES__);

function iconAliases(groups: Record<string, string[]>) {
  const aliases = new Map<string, string>();
  for (const [icon, names] of Object.entries(groups)) {
    for (const name of names) aliases.set(name, icon);
  }
  return aliases;
}

const filenameIcons = iconAliases({
  babel: ["babel.config"],
  docker: ["dockerfile"],
  editorconfig: [".editorconfig"],
  eslint: ["eslint", "eslint.config", ".eslintrc"],
  gemfile: ["gemfile"],
  git: [".gitattributes", ".gitignore", ".gitmodules"],
  jest: ["jest", "jest.config"],
  lock: ["bun", "bun.lock", "cargo.lock", "package-lock", "pnpm-lock"],
  makefile: ["makefile"],
  nodejs_alt: [".nvmrc"],
  npm: [".npmrc"],
  prettier: [".prettierrc", "prettier.config"],
  readme: ["readme"],
  rust: ["cargo"],
  settings: [".env"],
  tsconfig: ["tsconfig"],
  vite: ["vite.config"],
  vitest: ["vitest", "vitest.config"],
  yarn: ["yarn", ".yarnrc"],
});

const extensionIcons = iconAliases({
  audio: ["aac", "flac", "m4a", "mp3", "oga", "ogg", "opus", "wav", "weba"],
  console: ["bash", "bat", "cmd", "sh", "zsh"],
  cpp: ["cc", "cxx"],
  csharp: ["cs"],
  database: ["db", "sql", "sqlite", "sqlite3"],
  document: ["backup", "txt"],
  html: ["htm"],
  image: ["apng", "avif", "bmp", "gif", "ico", "jpeg", "jpg", "png", "webp"],
  javaclass: ["class"],
  javascript: ["cjs", "js", "mjs"],
  json: ["jsonc", "jsonl", "responses"],
  kotlin: ["kt", "kts"],
  markdown: ["md"],
  mermaid: ["mmd"],
  powerpoint: ["ppt", "pptx"],
  powershell: ["ps1", "psm1"],
  python: ["py", "pyi", "pyw"],
  react: ["jsx"],
  react_ts: ["tsx"],
  ruby: ["rb"],
  rust: ["rs"],
  sass: ["scss"],
  settings: ["cfg", "conf", "ini"],
  snapcraft: ["snap"],
  storybook: ["sb"],
  table: ["csv", "tsv"],
  typescript: ["cts", "mts", "ts"],
  video: ["avi", "m4v", "mkv", "mov", "mp4", "ogv", "webm"],
  word: ["doc", "docx"],
  xlsx: ["xls", "xlsm", "xlsx"],
  yaml: ["yml"],
  zip: ["7z", "bz2", "gz", "rar", "tar", "tgz", "xz"],
});

function resolveIcon(name: string) {
  const filename = name.toLowerCase();
  // Prefer the longest matching name, including tsconfig.base.json and .env.local.
  let stem = filename;
  while (stem) {
    const icon = filenameIcons.get(stem);
    if (icon) return icon;
    const dot = stem.lastIndexOf(".");
    if (dot < 0) break;
    stem = stem.slice(0, dot);
  }
  const dot = filename.lastIndexOf(".");
  if (dot < 0) return "document";
  const extension = filename.slice(dot + 1);
  return extensionIcons.get(extension) ?? extension;
}

export const FileTypeIcon = memo(function FileTypeIcon({ name, size = 16 }: { name: string; size?: 14 | 16 }) {
  const theme = useContext(ResolvedThemeContext);
  const icon = resolveIcon(name);
  const variant = theme === "light" && availableIcons.has(`${icon}_light`) ? `${icon}_light` : icon;
  const selected = availableIcons.has(variant) ? variant : "document";
  return <IconImage key={selected} icon={selected} size={size} />;
});

function IconImage({ icon, size }: { icon: string; size: number }) {
  const [source, setSource] = useState<string | null>(icon);
  if (!source) return <AppIcon icon={File} className="text-muted-foreground" style={{ width: size, height: size }} aria-hidden />;
  return (
    <img
      src={`./material-icons/${source}.svg`}
      alt=""
      aria-hidden
      draggable={false}
      width={size}
      height={size}
      className="pointer-events-none shrink-0 select-none"
      onError={() => setSource(source === "document" ? null : "document")}
    />
  );
}

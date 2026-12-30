import { useContext, useEffect, useState } from "react";
import type { BundledLanguage, ThemedToken } from "shiki";
import { ResolvedThemeContext } from "@/hooks/use-theme";

const languageAliases = new Map([["svg", "xml"], ["h", "c"], ["hpp", "cpp"]]);

/** Plain text is immediately available while a small source or patch loads its grammar. */
export function useSourceTokens(name: string, lines?: string[]) {
  const theme = useContext(ResolvedThemeContext);
  const extension = name.slice(Math.max(name.lastIndexOf("/"), name.lastIndexOf(".")) + 1).toLowerCase();
  const lang = languageAliases.get(extension) ?? extension;
  const [syntax, setSyntax] = useState<{ lines: string[]; tokens: ThemedToken[][] }>();
  useEffect(() => {
    setSyntax(undefined);
    if (!lines?.length || lines.length > 2000 || lines.some((line) => line.length > 2048)
      || lines.reduce((size, line) => size + line.length + 1, 0) > 96 * 1024) return;
    let active = true;
    void import("shiki").then(async ({ bundledLanguages, codeToTokens }) => {
      if (!active || !Object.hasOwn(bundledLanguages, lang)) return;
      const result = await codeToTokens(lines.join("\n"), {
        lang: lang as BundledLanguage,
        theme: theme === "dark" ? "github-dark" : "github-light",
      });
      if (active) setSyntax({ lines, tokens: result.tokens });
    }).catch(() => { /* An unavailable grammar leaves the original text intact. */ });
    return () => { active = false; };
  }, [lang, lines, theme]);
  return syntax && syntax.lines === lines ? syntax.tokens : undefined;
}

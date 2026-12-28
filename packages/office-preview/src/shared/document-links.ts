// Keep the application window on its own origin. A document may only navigate
// to a local bookmark. PowerPoint's slide actions use onNavigate separately.
export function restrictDocumentLinks(root: HTMLElement) {
  // A slide can attach more text runs as embedded resources finish loading.
  const preventNavigation = (event: MouseEvent) => {
    if (event.target instanceof Element && event.target.closest("a")) event.preventDefault();
  };
  root.addEventListener("click", preventNavigation, true);
  root.addEventListener("auxclick", preventNavigation, true);
  stripLinkTargets(root);
}

export function stripLinkTargets(root: HTMLElement) {
  for (const link of root.querySelectorAll("a")) {
    const href = link.getAttribute("href") ?? link.getAttribute("xlink:href");
    link.removeAttribute("href");
    link.removeAttribute("xlink:href");
    link.removeAttribute("target");
    if (href?.startsWith("#") && href.length > 1) {
      const destination = root.querySelector("#" + CSS.escape(href.slice(1)));
      if (!destination) continue;
      link.setAttribute("role", "link");
      link.setAttribute("tabindex", "0");
      const go = () => destination.scrollIntoView({ block: "start" });
      link.addEventListener("click", go);
      link.addEventListener("keydown", (event) => {
        if (event.key === "Enter") go();
      });
    }
  }
}

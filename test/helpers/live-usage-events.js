// Test-only event budget for the passive sidebar adapter; no shipped counters.
function observeIdleEvents() {
  let active = false;
  let events = 0;
  const own = node => {
    const element = node instanceof Element ? node : node?.parentElement;
    return Boolean(element?.closest("[data-chatgpt-desktop-usage-layer], [data-chatgpt-desktop-usage-percent], [data-chatgpt-desktop-usage-style], [data-chatgpt-desktop-hints='true']"));
  };
  const count = () => { if (active) events++; };
  const mutation = new MutationObserver(records => {
    for (const record of records) {
      const nodes = [...record.addedNodes, ...record.removedNodes];
      if (own(record.target) || (nodes.length > 0 && nodes.every(own))) continue;
      const target = record.target;
      const sidebar = "#app-shell-sidebar, aside";
      if (record.type === "attributes") {
        if (["aria-description", "stroke-dashoffset"].includes(record.attributeName) || target.closest(sidebar)) {
          count(); return;
        }
        continue;
      }
      if (!(target instanceof Element) || target.closest(sidebar) || !target.closest("main") ||
          nodes.some(node => node instanceof Element && (node.matches(sidebar) || node.querySelector(sidebar)))) {
        count(); return;
      }
    }
  });
  mutation.observe(document.documentElement, {
    subtree: true, childList: true, attributes: true,
    attributeFilter: ["aria-description", "stroke-dashoffset", "id", "aria-label", "role", "pathLength", "stroke"],
  });
  const resize = typeof ResizeObserver === "function" ? new ResizeObserver(count) : null;
  if (resize) {
    for (const meter of document.querySelectorAll("button[aria-description]")) {
      if (!meter.querySelector("path[pathLength='100']") || !/%/.test(meter.getAttribute("aria-description"))) continue;
      resize.observe(meter);
      resize.observe(meter.closest("#app-shell-sidebar, aside") || document.documentElement);
    }
  }
  window.addEventListener("resize", count);
  window.addEventListener("focus", count);
  document.addEventListener("visibilitychange", count);
  return {
    begin() { events = 0; active = true; },
    end() {
      active = false;
      mutation.disconnect(); resize?.disconnect();
      window.removeEventListener("resize", count);
      window.removeEventListener("focus", count);
      document.removeEventListener("visibilitychange", count);
      return events;
    },
  };
}

module.exports = { observeIdleEvents };

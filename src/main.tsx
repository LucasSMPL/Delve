import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./styles.css";

// The webview's own menu offers Reload, which would drop responses.
window.addEventListener("contextmenu", (e) => {
  if (!(e.target as HTMLElement).closest("input, textarea, .cm-content")) e.preventDefault();
});

createRoot(document.getElementById("root")!).render(<App />);

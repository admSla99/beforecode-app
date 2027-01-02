import { createRoot } from "react-dom/client";
import { App } from "./App";
import { Web } from "./lib/web";
import "./style.css";
import { WebApp } from "./views/WebApp";

const root = createRoot(document.getElementById("root")!);
// Only the preload script of the window gives a bridge.
if ((window as Partial<Window>).bfc) root.render(<App />);
else {
  const web = new Web();
  window.bfc = web.bridge;
  root.render(<WebApp web={web} />);
  // Without one, such as in a private tab, the page only needs the connection to open.
  void navigator.serviceWorker?.register("/sw.js").catch(() => {});
}

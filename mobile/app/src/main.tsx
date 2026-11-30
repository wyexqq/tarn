import { render } from "solid-js/web";

import "./styles/app.css";
import "./styles/widgets.css";
import { App } from "./App";

const viewport = window.visualViewport;
if (viewport) {
  const fit = () => {
    const covered = Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop);
    document.documentElement.style.setProperty("--kb", `${covered > 40 ? covered : 0}px`);
  };
  viewport.addEventListener("resize", fit);
  viewport.addEventListener("scroll", fit);
  fit();
}

const root = document.getElementById("root");
if (root) {
  render(() => <App />, root);
}

import * as React from "react"
import { createRoot } from "react-dom/client"
import { toast } from "sonner"

import { installPlainToasts } from "../electron/shared/plain-error.js"
import { App } from "./App"
import { installWindowChrome } from "./lib/window-chrome"
import "./styles/globals.css"

const rootElement = document.getElementById("root")

if (!rootElement) {
  throw new Error("Failed to find #root mount element for RayuCode Desktop")
}

installWindowChrome()
installPlainToasts(toast)

createRoot(rootElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
)

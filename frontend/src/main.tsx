import React from "react";
import ReactDOM from "react-dom/client";
import { registerSW } from "virtual:pwa-register";
import App from "./App";
import {ContainerToolPage} from "./components/app/ContainerToolPage";
import "./styles.css";

registerSW({
  immediate: true,
  onRegisteredSW(_url, registration) {
    if(!registration)return;
    // Recheck after reconnect/focus rather than waiting for the browser's
    // normal periodic update check. Failure retains the current working shell.
    const check=()=>{void registration.update().catch(()=>{});};
    check();
    window.addEventListener("online",check);
    window.addEventListener("focus",check);
  },
});

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    {location.pathname === "/container-tool" ? <ContainerToolPage/> : <App />}
  </React.StrictMode>,
);

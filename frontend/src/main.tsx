import React from "react";
import ReactDOM from "react-dom/client";
import { registerSW } from "virtual:pwa-register";
import App from "./App";
import {ContainerToolPage} from "./components/app/ContainerToolPage";
import "./styles.css";

registerSW({ immediate: true });

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    {location.pathname === "/container-tool" ? <ContainerToolPage/> : <App />}
  </React.StrictMode>,
);

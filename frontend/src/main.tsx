import React from "react";
import ReactDOM from "react-dom/client";
import {startPwaUpdates} from "./lib/pwaUpdates";
import App from "./App";
import {ContainerToolPage} from "./components/app/ContainerToolPage";
import "./styles.css";

startPwaUpdates();

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    {location.pathname === "/container-tool" ? <ContainerToolPage/> : <App />}
  </React.StrictMode>,
);

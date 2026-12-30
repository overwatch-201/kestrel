import React from "react";
import { createRoot } from "react-dom/client";
import { ChatApp } from "../../src/components/ChatApp";

const container = document.getElementById("root");
if (container) {
  const root = createRoot(container);
  root.render(
    <React.StrictMode>
      <ChatApp isExtension={true} />
    </React.StrictMode>
  );
}

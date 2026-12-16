import "./lib/replit-badge-hider";
import { createRoot } from "react-dom/client";
import { ErrorBoundary } from "@/components/error-boundary";
import SellerApp from "./seller-app";
import "./index.css";

if (window.location.pathname === "/seller.html") {
  window.history.replaceState(null, "", "/seller");
}

createRoot(document.getElementById("root")!).render(
  <ErrorBoundary>
    <SellerApp />
  </ErrorBoundary>,
);
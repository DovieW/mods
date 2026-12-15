import { createRoot } from "react-dom/client";
import { SaveVideoPage } from "./ui/page";

export function mountSaveVideo() {
  const root = document.getElementById("app");
  if (root)
    createRoot(root).render(<SaveVideoPage token={location.hash.slice(1)} />);
}

import { createBrowserRouter } from "react-router-dom";
import { routes } from "./routes";

/** The browser router over the shared route table (routes.tsx). */
export const router = createBrowserRouter(routes);

import { createFileRoute } from "@tanstack/react-router";

import { ThreadMapPage } from "../components/threadMap/ThreadMapPage";

export const Route = createFileRoute("/_chat/map")({ component: ThreadMapPage });

import { apiRequest } from "./apiClient.js";

export function fetchControlCenterOverview(token, { signal } = {}) {
  return apiRequest("/api/system/overview", { token, signal, cache: "no-store" });
}

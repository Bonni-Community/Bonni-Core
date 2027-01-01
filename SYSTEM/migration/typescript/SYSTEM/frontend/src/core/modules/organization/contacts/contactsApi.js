import { apiRequest } from "../../../../system/api/apiClient.js";

export function createContactsApi(token) {
  const request = (path, method = "GET", body, signal) => apiRequest(`/api/contacts${path}`, {
    token, method, body, signal, cache: "no-store", allowFailover: false,
  });
  return {
    groups: () => request("/groups"),
    createGroup: input => request("/groups", "POST", input),
    list: ({ query = "", cursor, signal } = {}) => request(`/?${new URLSearchParams({ query, ...(cursor ? { cursor } : {}) })}`, "GET", undefined, signal),
    read: id => request(`/${encodeURIComponent(id)}`),
    save: (id, input) => request(id ? `/${encodeURIComponent(id)}` : "/", id ? "PUT" : "POST", input),
    deletionInfo: id => request(`/${encodeURIComponent(id)}/deletion`),
    remove: (id, input) => request(`/${encodeURIComponent(id)}`, "DELETE", input),
    importPeople: cursor => request("/import-people", "POST", cursor ? { cursor } : {}),
    previewCsv: input => request("/csv/preview", "POST", input),
    importCsv: input => request("/csv/import", "POST", input),
  };
}

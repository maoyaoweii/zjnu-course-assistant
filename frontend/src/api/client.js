function toError(data, response) {
  const error = new Error(data?.error || `HTTP ${response.status}`);
  error.code = data?.code || "";
  error.status = response.status;
  return error;
}

export async function apiGet(path) {
  const response = await fetch(path);
  const data = await response.json();
  if (!response.ok) throw toError(data, response);
  return data;
}

export async function apiPost(path, payload) {
  const response = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await response.json();
  if (!response.ok) throw toError(data, response);
  return data;
}

export async function apiPostEmpty(path) {
  const response = await fetch(path, { method: "POST" });
  const data = await response.json();
  if (!response.ok) throw toError(data, response);
  return data;
}

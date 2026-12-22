function toError(data, response) {
  const error = new Error(data?.error || `HTTP ${response.status}`);
  error.code = data?.code || "";
  error.status = response.status;
  return error;
}

async function readReply(response) {
  let data;
  try { data = await response.json(); }
  catch (error) {
    if (!response.ok) throw toError(null, response);
    throw error;
  }
  if (!response.ok) throw toError(data, response);
  return data;
}

export async function apiGet(path, {signal, headers} = {}) {
  const response = await fetch(path, {signal, headers});
  return readReply(response);
}

export async function apiPost(path, payload, {signal, headers} = {}) {
  const response = await fetch(path, {
    method: "POST",
    signal,
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return readReply(response);
}

export async function apiPostEmpty(path) {
  const response = await fetch(path, { method: "POST" });
  return readReply(response);
}

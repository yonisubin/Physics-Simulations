async function call(path, body) {
  const res = await fetch(path, body === undefined ? {} : {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  if (!res.ok) {
    const detail = data && data.detail ? data.detail : text;
    throw new Error(typeof detail === "string" ? detail : JSON.stringify(detail));
  }
  return data;
}

export const api = {
  scenes: () => call("/api/scenes"),
  scene: (name) => call(`/api/scenes/${encodeURIComponent(name)}`),
  model: (scene) => call("/api/model", { scene }),
  simulate: (req) => call("/api/simulate", req),
  describe: (req) => call("/api/describe", req),
  manim: (req) => call("/api/manim", req),
};

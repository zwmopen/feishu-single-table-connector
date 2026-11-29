const key = (value) => String(value ?? "").normalize("NFKC").trim().toLowerCase();

function cell(value) {
  if (Array.isArray(value)) return value.map(cell).join("");
  if (value && typeof value === "object") return value.link ?? value.url ?? value.text ?? "";
  return String(value ?? "");
}

function url(value) {
  try {
    const parsed = new URL(value);
    if (["http:", "https:"].includes(parsed.protocol) && !parsed.username && !parsed.password) {
      return parsed.href;
    }
  } catch {}
  return null;
}

export function find(rows, query, columns) {
  const needle = key(query);
  const source = url(query);
  const exact = [];
  const partial = [];
  for (const row of rows) {
    const target = url(cell(row[columns.target]).trim());
    if (!target) continue;
    const titles = columns.titles.map(name => cell(row[name]).trim()).filter(Boolean);
    if (!titles.length) continue;
    const result = { title: titles[0], titles, url: target };
    if (row.recordId) result.record_id = row.recordId;
    if (source ? columns.sources.some(name => url(cell(row[name]).trim()) === source)
      : titles.some(title => key(title) === needle)) exact.push(result);
    else if (!source && titles.some(title => key(title).includes(needle))) partial.push(result);
  }
  const unique = new Map();
  for (const result of exact.length ? exact : partial) {
    unique.set(JSON.stringify([result.titles, result.url]), result);
  }
  return { matches: [...unique.values()].slice(0, 10), total: unique.size };
}

async function feishu(path, options) {
  const response = await fetch("https://open.feishu.cn/open-apis/" + path, {
    ...options, signal: AbortSignal.timeout(8000),
  });
  const result = await response.json();
  if (!response.ok || result.code !== 0) throw Error("Feishu read failed");
  return result;
}

async function tenantHeaders(env) {
  const auth = await feishu("auth/v3/tenant_access_token/internal", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ app_id: env.FEISHU_APP_ID, app_secret: env.FEISHU_APP_SECRET }),
  });
  return { Authorization: "Bearer " + auth.tenant_access_token };
}

async function read(env, columns) {
  const headers = await tenantHeaders(env);
  const encode = encodeURIComponent;
  const required = [...new Set([...columns.titles, ...columns.sources, columns.target])];
  if (env.TABLE_KIND === "base") {
    const path = `bitable/v1/apps/${encode(env.TABLE_TOKEN)}/tables/${encode(env.TABLE_ID)}/records/search`;
    const rows = [];
    let page;
    for (let i = 0; i < 20; i++) {
      const params = new URLSearchParams({ page_size: "500" });
      if (page) params.set("page_token", page);
      const { data } = await feishu(path + "?" + params, {
        method: "POST", headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ field_names: required }),
      });
      rows.push(...(data.items ?? []).map(item => ({ ...item.fields, recordId: item.record_id })));
      if (!data.has_more) return rows;
      if (!data.page_token || data.page_token === page) break;
      page = data.page_token;
    }
    throw Error("Table pagination incomplete");
  }
  if (env.TABLE_KIND !== "sheets") throw Error("Invalid table type");
  const { data } = await feishu(
    `sheets/v2/spreadsheets/${encode(env.TABLE_TOKEN)}/values/${encode(env.SHEET_RANGE)}?valueRenderOption=FormattedValue`,
    { headers },
  );
  const [header, ...values] = data.valueRange.values ?? [];
  if (!header || required.some(name => header.filter(value => cell(value).trim() === name).length !== 1)) {
    throw Error("Missing or ambiguous column");
  }
  return values.map(row => Object.fromEntries(required.map(name => [
    name, row[header.findIndex(value => cell(value).trim() === name)],
  ])));
}

const tool = {
  name: "find_source_link", title: "查找溯源链接",
  description: "实时按原标题、别名或原链接查表，返回对应的标题和目标链接。相似标题可能返回多条。",
  inputSchema: { type: "object", properties: { query: { type: "string", minLength: 1, maxLength: 2048 } },
    required: ["query"], additionalProperties: false },
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
  securitySchemes: [{ type: "noauth" }],
};
const json = (body, status = 200) => Response.json(body, {
  status, headers: { "Cache-Control": "no-store" },
});

async function queryTable(env, query) {
  const columns = JSON.parse(env.TABLE_COLUMNS);
  if (!columns.titles?.length || !columns.target || !Array.isArray(columns.sources)) throw Error("Missing column mapping");
  return find(await read(env, columns), query.trim(), columns);
}

const canWrite = env => env.PUBLIC_WRITE === "true" && env.TABLE_KIND === "base" && env.WRITE_LIMITER;
const writeTools = ["create_record", "update_record"].map(name => ({
  name,
  description: name === "create_record" ? "Create a record in the configured public table."
    : "Update specified fields on an existing record in the configured public table.",
  inputSchema: {
    type: "object",
    properties: {
      fields: { type: "object", additionalProperties: { type: "string" } },
      ...(name === "update_record" ? { record_id: { type: "string", pattern: "^[A-Za-z0-9_-]{1,100}$" } } : {}),
    },
    required: name === "update_record" ? ["fields", "record_id"] : ["fields"],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: name === "update_record", openWorldHint: true },
  securitySchemes: [{ type: "noauth" }],
}));

const valid = (query) => typeof query === "string" && query.trim().length > 0 && query.length <= 2048;

export default {
  async fetch(request, env) {
    const address = new URL(request.url);
    const record = address.pathname.match(/^\/records\/([A-Za-z0-9_-]{1,100})$/);
    if ((address.pathname === "/records" && request.method === "POST") ||
        (record && request.method === "PATCH")) {
      try { return await writeRecord(request, env, record?.[1]); }
      catch { return json({ error: "Write result uncertain; check the table before retrying" }, 502); }
    }
    if (address.pathname === "/lookup" && request.method === "GET") {
      const query = address.searchParams.get("q");
      if (!valid(query)) return json({ error: "请输入标题或原链接" }, 400);
      try { return json(await queryTable(env, query)); }
      catch { return json({ error: "暂时无法读取飞书表格" }, 502); }
    }
    if (address.pathname === "/openapi.json" && request.method === "GET") {
      return json({
        openapi: "3.1.0", info: { title: "溯源链接查询", version: "1.0.0" },
        servers: [{ url: address.origin }],
        paths: { "/lookup": { get: { operationId: "findSourceLink",
          summary: tool.description, parameters: [{ name: "q", in: "query", required: true,
            schema: tool.inputSchema.properties.query }], responses: { 200: { description: "匹配的标题和目标链接" } } } } },
      });
    }
    if (address.pathname !== "/mcp") return json({ error: "未找到接口" }, 404);
    if (request.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST" } });
    const origin = request.headers.get("Origin");
    if (origin && origin !== address.origin) return new Response(null, { status: 403 });
    let body;
    try { body = await request.json(); }
    catch { return json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 400); }
    const { id, method, params } = body ?? {};
    const reply = (result) => json({ jsonrpc: "2.0", id, result });
    const error = (code, message) => json({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });
    if (body?.jsonrpc !== "2.0" || typeof method !== "string") return error(-32600, "Invalid Request");
    if (id === undefined) return new Response(null, { status: 202 });
    if (method === "initialize") {
      const supported = ["2025-11-25", "2025-06-18", "2025-03-26"];
      return reply({ protocolVersion: supported.includes(params?.protocolVersion) ? params.protocolVersion : supported[0],
        capabilities: { tools: {} }, serverInfo: { name: "source-link", version: "1.0.0" } });
    }
    if (method === "ping") return reply({});
    if (method === "tools/list") return reply({ tools: canWrite(env) ? [tool, ...writeTools] : [tool] });
    if (method !== "tools/call") return error(-32601, "Method not found");
    if (writeTools.some(item => item.name === params?.name) && canWrite(env)) {
      const args = params.arguments ?? {};
      const update = params.name === "update_record";
      if (update && (typeof args.record_id !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(args.record_id))) {
        return error(-32602, "Invalid record_id");
      }
      try {
        const body = JSON.stringify({ fields: args.fields });
        const response = await writeRecord(new Request("https://connector.invalid/", { method: "POST", body }),
          env, update ? args.record_id : undefined);
        const result = await response.json();
        return reply({ ...(response.ok ? { structuredContent: result } : { isError: true }),
          content: [{ type: "text", text: JSON.stringify(result) }] });
      } catch {
        return reply({ isError: true, content: [{ type: "text", text: "Write result uncertain; check the table before retrying" }] });
      }
    }
    if (params?.name !== tool.name || !valid(params.arguments?.query)) return error(-32602, "Invalid tool or query");
    try {
      const result = await queryTable(env, params.arguments.query);
      return reply({ structuredContent: result, content: [{ type: "text", text: JSON.stringify(result) }] });
    } catch {
      return reply({ isError: true, content: [{ type: "text", text: "暂时无法读取飞书表格" }] });
    }
  },
};

async function writeRecord(request, env, recordId) {
  if (!canWrite(env)) return json({ error: "Editing is not enabled" }, 403);
  const quota = await env.WRITE_LIMITER.limit({ key: "public-writes" });
  if (!quota.success) return json({ error: "Too many writes; try again later" }, 429);
  if (env.TABLE_KIND !== "base" || !env.WRITE_COLUMNS) {
    return json({ error: "Editing is not enabled" }, 403);
  }
  const allowed = JSON.parse(env.WRITE_COLUMNS);
  if (!Array.isArray(allowed) || allowed.length === 0) return json({ error: "Editing is not enabled" }, 403);
  const urlColumns = JSON.parse(env.URL_COLUMNS ?? "[]");
  if (!Array.isArray(urlColumns) || urlColumns.some(name => !allowed.includes(name))) {
    return json({ error: "Invalid URL column configuration" }, 500);
  }
  const declaredSize = Number(request.headers.get("Content-Length"));
  if (declaredSize > 16_384) return json({ error: "Request too large" }, 413);
  const reader = request.body?.getReader();
  if (!reader) return json({ error: "Missing JSON request" }, 400);
  const decoder = new TextDecoder();
  let raw = "";
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > 16_384) {
      await reader.cancel();
      return json({ error: "Request too large" }, 413);
    }
    raw += decoder.decode(value, { stream: true });
  }
  raw += decoder.decode();
  let body;
  try { body = JSON.parse(raw); } catch { return json({ error: "Invalid JSON" }, 400); }
  const fields = body?.fields;
  if (!body || Object.keys(body).length !== 1 || !fields || typeof fields !== "object" || Array.isArray(fields)) {
    return json({ error: "Expected a fields object only" }, 400);
  }
  const entries = Object.entries(fields);
  if (!entries.length || !entries.every(([name, value]) =>
    allowed.includes(name) && typeof value === "string" && value.length <= 2048 &&
    (!urlColumns.includes(name) || url(value) !== null))) {
    return json({ error: "Invalid or non-editable field" }, 400);
  }
  const normalizedFields = Object.fromEntries(entries.map(([name, value]) => [
    name,
    urlColumns.includes(name) ? { text: value.trim(), link: url(value) } : value,
  ]));
  const encode = encodeURIComponent;
  const base = "bitable/v1/apps/" + encode(env.TABLE_TOKEN) + "/tables/" + encode(env.TABLE_ID) + "/records";
  const headers = await tenantHeaders(env);
  const result = await feishu(recordId ? base + "/" + encode(recordId) : base, {
    method: recordId ? "PUT" : "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ fields: normalizedFields }),
  });
  const id = result.data?.record?.record_id;
  if (!id) throw Error("Feishu did not acknowledge the record");
  return json({ record_id: id }, recordId ? 200 : 201);
}


import assert from "node:assert/strict";
import { test } from "node:test";
import worker from "./worker.mjs";

test("public lookup, write scope, MCP, and rate limit", async (t) => {
  let writes = 0;
  let quota = true;
  const env = {
    TABLE_KIND: "base", TABLE_TOKEN: "testBase", TABLE_ID: "testTable",
    TABLE_COLUMNS: JSON.stringify({ titles: ["Title", "Alias"], sources: ["Post"], target: "Source" }),
    PUBLIC_WRITE: "true", WRITE_COLUMNS: '["Alias"]',
    WRITE_LIMITER: { async limit() { return { success: quota }; } },
  };
  const fields = { Title: "Article", Alias: "Example", Post: "https://example.com/post", Source: "https://example.org/source" };
  t.mock.method(globalThis, "fetch", async (input, options) => {
    const address = new URL(input);
    if (address.pathname.includes("tenant_access_token")) {
      return Response.json({ code: 0, tenant_access_token: "test" });
    }
    assert.equal(address.origin, "https://open.feishu.cn");
    assert.match(address.pathname, /\/testBase\/tables\/testTable\/records/);
    if (address.pathname.endsWith("/search")) {
      return Response.json({ code: 0, data: { items: [{ record_id: "rec1", fields }] } });
    }
    assert.equal(options.method, address.pathname.endsWith("/rec1") ? "PUT" : "POST");
    const patch = JSON.parse(options.body).fields;
    assert.deepEqual(Object.keys(patch), ["Alias"]);
    Object.assign(fields, patch);
    writes++;
    return Response.json({ code: 0, data: { record: { record_id: "rec1" } } });
  });
  const request = (path, method = "GET", body, bindings = env) => worker.fetch(
    new Request("https://example.com" + path, { method, body: body && JSON.stringify(body) }), bindings,
  );
  const lookup = async q => (await request("/lookup?q=" + encodeURIComponent(q))).json();
  const rpc = async (method, params, bindings) => (await request("/mcp", "POST",
    { jsonrpc: "2.0", id: 1, method, params }, bindings)).json();

  assert.equal((await lookup("https://example.com/post")).matches[0].url, fields.Source);
  assert.equal((await rpc("initialize", { protocolVersion: "2025-03-26" })).result.protocolVersion, "2025-03-26");
  assert.equal((await rpc("tools/list")).result.tools.length, 3);
  const closed = { ...env, PUBLIC_WRITE: "false" };
  assert.equal((await rpc("tools/list", {}, closed)).result.tools.length, 1);
  assert.equal((await request("/records", "POST", { fields: { Alias: "Another" } }, closed)).status, 403);
  assert.equal((await request("/records", "POST", { table_id: "other", fields: { Alias: "Another" } })).status, 400);
  assert.equal((await request("/records", "POST", { fields: { Private: "no" } })).status, 400);
  assert.equal((await request("/records", "POST", { fields: { Alias: "Another" } })).status, 201);
  assert.equal((await lookup("Another")).matches[0].record_id, "rec1");
  assert.equal((await rpc("tools/call", { name: "update_record", arguments: {
    record_id: "rec1", fields: { Alias: "Updated" },
  } })).result.structuredContent.record_id, "rec1");
  assert.equal((await lookup("Updated")).total, 1);
  quota = false;
  assert.equal((await request("/records/rec1", "PATCH", { fields: { Alias: "Over quota" } })).status, 429);
  assert.equal(writes, 2);
});

test("write URL columns using Feishu hyperlink field values", async (t) => {
  const env = {
    TABLE_KIND: "base", TABLE_TOKEN: "testBase", TABLE_ID: "testTable",
    TABLE_COLUMNS: JSON.stringify({ titles: ["标题"], sources: ["帖子链接"], target: "溯源链接" }),
    PUBLIC_WRITE: "true", WRITE_COLUMNS: '["帖子链接"]', URL_COLUMNS: '["帖子链接"]',
    WRITE_LIMITER: { async limit() { return { success: true }; } },
    FEISHU_APP_ID: "test-app", FEISHU_APP_SECRET: "test-secret",
  };
  let submittedFields;
  t.mock.method(globalThis, "fetch", async (input, options) => {
    const address = new URL(input);
    if (address.pathname.includes("tenant_access_token")) {
      return Response.json({ code: 0, tenant_access_token: "test-token" });
    }
    assert.equal(address.pathname, "/open-apis/bitable/v1/apps/testBase/tables/testTable/records");
    assert.equal(options.method, "POST");
    submittedFields = JSON.parse(options.body).fields;
    return Response.json({ code: 0, data: { record: { record_id: "rec_url" } } });
  });

  const response = await worker.fetch(new Request("https://example.com/records", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ fields: { 帖子链接: "https://example.com/post" } }),
  }), env);

  assert.equal(response.status, 201);
  assert.deepEqual(submittedFields, {
    帖子链接: { text: "https://example.com/post", link: "https://example.com/post" },
  });
});


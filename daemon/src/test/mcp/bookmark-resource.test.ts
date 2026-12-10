import { describe, it, expect } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMcpServer } from "../../mcp/server.js";
import { JobQueue } from "../../queue.js";
import { BookmarkRepository } from "../../db/bookmark-repository.js";
import { makeTestDb } from "../helpers/db.js";

describe("MCP bookmark://{id} resource", () => {
  it("reads a bookmark by id through the URI template", async () => {
    const db = makeTestDb();
    const bookmark = new BookmarkRepository(db).create(
      "https://example.com/mcp-resource",
      "MCP Resource Title"
    );
    const server = createMcpServer({ db, queue: new JobQueue(), version: "test" });
    const client = new Client({ name: "test-client", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    try {
      const templates = await client.listResourceTemplates();
      expect(templates.resourceTemplates.map((t) => t.uriTemplate)).toContain("bookmark://{id}");

      const result = await client.readResource({ uri: `bookmark://${bookmark.id}` });
      const text = (result.contents[0] as { text: string }).text;
      expect(text).toContain("Title: MCP Resource Title");
      expect(text).toContain("URL: https://example.com/mcp-resource");

      const missing = await client.readResource({ uri: "bookmark://does-not-exist" });
      expect((missing.contents[0] as { text: string }).text).toBe(
        "Bookmark does-not-exist not found."
      );
    } finally {
      await client.close();
      await server.close();
    }
  });
});

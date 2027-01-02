import { describe, it, expect } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMcpServer } from "../../mcp/server.js";
import { JobQueue } from "../../queue.js";
import { BookmarkRepository } from "../../db/bookmark-repository.js";
import { makeTestDb } from "../helpers/db.js";

const URL_TO_SAVE = "https://example.com/mcp-add-bookmark";

async function withMcpClient(
  run: (ctx: {
    repo: BookmarkRepository;
    addBookmark: (url: string) => Promise<string>;
  }) => Promise<void>
): Promise<void> {
  const db = makeTestDb();
  const server = createMcpServer({ db, queue: new JobQueue(), version: "test" });
  const client = new Client({ name: "test-client", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

  try {
    await run({
      repo: new BookmarkRepository(db),
      addBookmark: async (url) => {
        const result = await client.callTool({ name: "add_bookmark", arguments: { url } });
        return (result.content as { text: string }[])[0].text;
      },
    });
  } finally {
    await client.close();
    await server.close();
  }
}

describe("MCP add_bookmark tool", () => {
  it("stores the trimmed URL", async () => {
    await withMcpClient(async ({ repo, addBookmark }) => {
      expect(await addBookmark(`  ${URL_TO_SAVE}\n`)).toContain("Saved!");
      expect(repo.findByUrl(URL_TO_SAVE)).not.toBeNull();
    });
  });

  it("finds an existing bookmark when the URL has surrounding whitespace", async () => {
    await withMcpClient(async ({ repo, addBookmark }) => {
      const existing = repo.create(URL_TO_SAVE, "Existing");

      expect(await addBookmark(` ${URL_TO_SAVE} `)).toContain(
        `URL already saved (id:${existing.id})`
      );
      expect(repo.findByUrl(` ${URL_TO_SAVE} `)).toBeNull();
    });
  });

  it("still rejects an invalid URL", async () => {
    await withMcpClient(async ({ addBookmark }) => {
      expect(await addBookmark(" not a url ")).toContain("Invalid URL");
    });
  });
});

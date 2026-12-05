import { expect, it } from "vitest";
import { readOpmlFile } from "../lib/opml-import";

function file(name: string, content: string): File {
  const bytes = new TextEncoder().encode(content);
  return { name, size: bytes.length, arrayBuffer: async () => bytes.buffer } as File;
}

it("checks file extension and empty content", async () => {
  await expect(readOpmlFile(file("feeds.txt", "<opml/>"))).rejects.toThrow(".opml");
  await expect(readOpmlFile(file("feeds.OPML", ""))).rejects.toThrow("为空");
  expect(await readOpmlFile(file("feeds.xml", "<opml/>"))).toBe("<opml/>");
});

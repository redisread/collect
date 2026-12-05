// Loopback-only relay for the simulator test. Stopping the app-facing listener
// makes URLSession experience a real connection failure while D1 stays online.
import http from "node:http";
import https from "node:https";
import { randomUUID, createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { writeFileSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const directory = process.argv[2];
const wrangler = process.argv[3];
const simulator = process.argv[4];
const backend = "http://127.0.0.1:18683";
const account = {
  email: `ios-${randomUUID()}@example.test`,
  password: randomUUID(),
  name: "Simulator",
};
const signup = await fetch(backend + "/api/auth/sign-up/email", {
  method: "POST",
  headers: { "Content-Type": "application/json", Origin: backend },
  body: JSON.stringify(account),
});
if (!signup.ok)
  throw new Error("Fixture registration returned " + signup.status);
const { token, user } = await signup.json();
const imageURL = "https://127.0.0.1:18686/reader.png";
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR4nGMQmJCAFTEMLQkA7jBAAT37hacAAAAASUVORK5CYII=",
  "base64",
);
const images = https.createServer(
  {
    cert: readFileSync(join(directory, "image.pem")),
    key: readFileSync(join(directory, "image.key")),
  },
  (_request, res) => {
    res.writeHead(200, { "Content-Type": "image/png" });
    res.end(png);
  },
);
await new Promise((resolve) => images.listen(18686, "127.0.0.1", resolve));
const imageKey = createHash("sha256")
  .update(user.id + "\n" + imageURL)
  .digest("hex");
const html =
  '<img src="' +
  imageURL +
  '" alt="Offline image"/>' +
  "<p>Offline reader paragraph.</p>".repeat(160);
const id = randomUUID();
const feed = randomUUID();
const seed = join(directory, "seed.sql");
writeFileSync(
  seed,
  `INSERT INTO feeds(id,user_id,title,url,feed_url) VALUES('${feed}','${user.id}','Fixture','https://example.test','https://example.test/feed');
INSERT INTO articles(id,user_id,feed_id,title,url,content,content_text,published_at) VALUES('${id}','${user.id}','${feed}','Offline reader fixture','https://example.test/article','${html}','Offline reader paragraph.',CURRENT_TIMESTAMP);`,
);
execFileSync(
  wrangler,
  [
    "d1",
    "execute",
    "DB",
    "--local",
    "--config",
    join(directory, "wrangler.json"),
    "--file",
    seed,
  ],
  { cwd: directory, stdio: "ignore" },
);

const seededNote = await fetch(backend + "/api/annotations", {
  method: "POST",
  headers: {
    Authorization: "Bearer " + token,
    "Content-Type": "application/json",
  },
  body: JSON.stringify({
    articleId: id,
    type: "note",
    content: "Fixture note",
    textRange: {
      start: "nsh:original:0",
      end: "nsh:original:7",
      text: "Offline",
    },
  }),
});
if (!seededNote.ok) throw Error("Unable to seed test annotation");

const relay = http.createServer((request, response) => {
  const upstream = http.request(
    backend + request.url,
    {
      method: request.method,
      headers: { ...request.headers, host: "127.0.0.1:18683", origin: backend },
    },
    (result) => {
      response.writeHead(result.statusCode, result.headers);
      result.pipe(response);
    },
  );
  upstream.on("error", () => response.destroy());
  request.pipe(upstream);
});
function listen() {
  return new Promise((resolve) => relay.listen(18684, "127.0.0.1", resolve));
}
await listen();
http
  .createServer(async (req, res) => {
    try {
      let data = {};
      if (req.url === "/fixture")
        data = { email: account.email, password: account.password, id };
      else if (
        req.url === "/offline" &&
        req.method === "POST" &&
        relay.listening
      ) {
        const closed = new Promise((resolve) => relay.close(resolve));
        relay.closeAllConnections();
        images.closeAllConnections();
        await new Promise((resolve) => images.close(resolve));
        await closed;
      } else if (
        req.url === "/online" &&
        req.method === "POST" &&
        !relay.listening
      )
        await listen();
      else if (req.url === "/cache") {
        const container = (kind) =>
          execFileSync(
            "xcrun",
            [
              "simctl",
              "get_app_container",
              simulator,
              "com.example.collect",
              kind,
            ],
            { encoding: "utf8" },
          ).trim();
        const imagePath = join(
          container("data"),
          "Library",
          "Caches",
          "CollectOffline",
          imageKey,
        );
        const group = container("group.com.example.collect");
        const snapshot = JSON.parse(
          readFileSync(join(group, "reader-snapshot.json"), "utf8"),
        );
        data = {
          imageCached:
            existsSync(imagePath) && readFileSync(imagePath).equals(png),
          widgetArticle: snapshot.continueReading?.id,
        };
      } else if (req.url === "/management") {
        async function read(path) {
          const response = await fetch(backend + path, {
            headers: { Authorization: "Bearer " + token },
          });
          if (!response.ok) throw Error("Fixture readback failed");
          return (await response.json()).data;
        }
        const [feeds, folders, notes] = await Promise.all([
          read("/api/feeds"),
          read("/api/folders"),
          read("/api/annotations/article/" + id),
        ]);
        const subscription = feeds.find((f) => f.id === feed);
        data = {
          folder:
            folders.find((f) => f.id === subscription?.folderId)?.name ?? "",
          active: !!subscription && !subscription.unsubscribedAt,
          notes: notes.length,
        };
      } else if (req.url === "/article") {
        const result = await fetch(backend + "/api/native/articles/" + id, {
          headers: { Authorization: "Bearer " + token },
        });
        if (!result.ok) throw Error("Article readback failed");
        const article = (await result.json()).data;
        data = {
          isStarred: article.isStarred,
          readingProgress: article.readingProgress,
          hasBody: article.content?.includes("Offline reader paragraph.") === true,
        };
      }
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify(data));
    } catch {
      res.writeHead(500);
      res.end();
    }
  })
  .listen(18685, "127.0.0.1");

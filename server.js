const express = require("express");
const Database = require("better-sqlite3");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");

const DATA = path.join(__dirname, "data");
fs.mkdirSync(DATA, { recursive: true });

// Secret used to sign login tokens (created once, kept in data/secret.txt)
let SECRET = process.env.JWT_SECRET;
if (!SECRET) {
  const f = path.join(DATA, "secret.txt");
  if (!fs.existsSync(f)) fs.writeFileSync(f, crypto.randomBytes(32).toString("hex"));
  SECRET = fs.readFileSync(f, "utf8");
}

const db = new Database(path.join(DATA, "blog.db"));
db.pragma("foreign_keys = ON");
db.exec(`
CREATE TABLE IF NOT EXISTS users(
  id INTEGER PRIMARY KEY, username TEXT UNIQUE NOT NULL, hash TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS articles(
  id INTEGER PRIMARY KEY, title TEXT NOT NULL, tag TEXT DEFAULT '',
  content TEXT DEFAULT '', image TEXT DEFAULT '', published TEXT NOT NULL,
  likes INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS comments(
  id INTEGER PRIMARY KEY,
  article_id INTEGER NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
  name TEXT NOT NULL, text TEXT NOT NULL, created TEXT DEFAULT CURRENT_TIMESTAMP);
`);

const app = express();
app.use(express.json({ limit: "5mb" }));
app.use(express.static(path.join(__dirname, "public")));

// ---------- helpers ----------
const clip = (v, n) => String(v ?? "").trim().slice(0, n);
const tries = new Map(); // very small login rate limit
function limited(ip) {
  const now = Date.now();
  const list = (tries.get(ip) || []).filter(t => now - t < 15 * 60 * 1000);
  tries.set(ip, list);
  return list.length >= 10;
}
function auth(req, res, next) {
  const t = (req.headers.authorization || "").replace("Bearer ", "");
  try { req.user = jwt.verify(t, SECRET); next(); }
  catch { res.status(401).json({ error: "Please login" }); }
}
const canRegister = () =>
  process.env.ALLOW_REGISTER === "1" || db.prepare("SELECT COUNT(*) c FROM users").get().c === 0;

// ---------- auth ----------
app.get("/api/status", (_q, res) => res.json({ canRegister: canRegister() }));

app.post("/api/register", (req, res) => {
  if (!canRegister()) return res.status(403).json({ error: "Registration is closed" });
  const u = clip(req.body.username, 40).toLowerCase(), p = String(req.body.password || "");
  if (!u || p.length < 6) return res.status(400).json({ error: "Username and 6+ character password required" });
  try {
    db.prepare("INSERT INTO users(username,hash) VALUES(?,?)").run(u, bcrypt.hashSync(p, 10));
  } catch { return res.status(400).json({ error: "Username already taken" }); }
  res.json({ token: jwt.sign({ u }, SECRET, { expiresIn: "7d" }), username: u });
});

app.post("/api/login", (req, res) => {
  if (limited(req.ip)) return res.status(429).json({ error: "Too many tries. Wait 15 minutes." });
  const u = clip(req.body.username, 40).toLowerCase();
  const row = db.prepare("SELECT * FROM users WHERE username=?").get(u);
  if (!row || !bcrypt.compareSync(String(req.body.password || ""), row.hash)) {
    tries.get(req.ip).push(Date.now());
    return res.status(401).json({ error: "Wrong username or password" });
  }
  res.json({ token: jwt.sign({ u }, SECRET, { expiresIn: "7d" }), username: u });
});

// ---------- articles (public read) ----------
const LIST = `SELECT a.*, (SELECT COUNT(*) FROM comments c WHERE c.article_id=a.id) AS comment_count
              FROM articles a ORDER BY published DESC, id DESC`;
app.get("/api/articles", (_q, res) => res.json(db.prepare(LIST).all()));

app.get("/api/articles/:id", (req, res) => {
  const a = db.prepare("SELECT * FROM articles WHERE id=?").get(req.params.id);
  if (!a) return res.status(404).json({ error: "Not found" });
  a.comments = db.prepare("SELECT name,text,created FROM comments WHERE article_id=? ORDER BY id DESC").all(a.id);
  res.json(a);
});

// ---------- articles (admin only) ----------
function fields(b) {
  return [clip(b.title, 200), clip(b.tag, 40), String(b.content || "").slice(0, 50000),
          String(b.image || "").slice(0, 4_000_000), clip(b.published, 10) || new Date().toISOString().slice(0, 10)];
}
app.post("/api/articles", auth, (req, res) => {
  const f = fields(req.body);
  if (!f[0]) return res.status(400).json({ error: "Title is required" });
  const r = db.prepare("INSERT INTO articles(title,tag,content,image,published) VALUES(?,?,?,?,?)").run(...f);
  res.json({ id: r.lastInsertRowid });
});
app.put("/api/articles/:id", auth, (req, res) => {
  const f = fields(req.body);
  if (!f[0]) return res.status(400).json({ error: "Title is required" });
  db.prepare("UPDATE articles SET title=?,tag=?,content=?,image=?,published=? WHERE id=?").run(...f, req.params.id);
  res.json({ ok: true });
});
app.delete("/api/articles/:id", auth, (req, res) => {
  db.prepare("DELETE FROM articles WHERE id=?").run(req.params.id);
  res.json({ ok: true });
});

// ---------- visitors: like and comment (name only) ----------
app.post("/api/articles/:id/like", (req, res) => {
  db.prepare("UPDATE articles SET likes=likes+1 WHERE id=?").run(req.params.id);
  res.json(db.prepare("SELECT likes FROM articles WHERE id=?").get(req.params.id) || {});
});
app.delete("/api/articles/:id/like", (req, res) => {
  db.prepare("UPDATE articles SET likes=MAX(likes-1,0) WHERE id=?").run(req.params.id);
  res.json(db.prepare("SELECT likes FROM articles WHERE id=?").get(req.params.id) || {});
});
app.post("/api/articles/:id/comments", (req, res) => {
  const name = clip(req.body.name, 40), text = clip(req.body.text, 500);
  if (!name || !text) return res.status(400).json({ error: "Name and comment required" });
  if (!db.prepare("SELECT 1 FROM articles WHERE id=?").get(req.params.id))
    return res.status(404).json({ error: "Not found" });
  db.prepare("INSERT INTO comments(article_id,name,text) VALUES(?,?,?)").run(req.params.id, name, text);
  res.json({ ok: true });
});

// admin: remove a bad comment
app.get("/api/admin/comments", auth, (_q, res) =>
  res.json(db.prepare("SELECT c.id,c.name,c.text,c.created,a.title FROM comments c JOIN articles a ON a.id=c.article_id ORDER BY c.id DESC LIMIT 100").all()));
app.delete("/api/comments/:id", auth, (req, res) => {
  db.prepare("DELETE FROM comments WHERE id=?").run(req.params.id);
  res.json({ ok: true });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Blog running: http://localhost:${PORT}  (admin: /admin.html)`));

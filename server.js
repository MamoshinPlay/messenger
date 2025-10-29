const express = require('express');
const http = require('http');
const socketIo = require('socket.io');
const sqlite3 = require('sqlite3').verbose();
const bcrypt = require('bcrypt');
const bodyParser = require('body-parser');
const cors = require('cors');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = socketIo(server, { cors: { origin: "*" } });

app.use(cors());
app.use(bodyParser.json());
app.use(express.static(path.join(__dirname, '../client/build')));

// === БАЗА ДАННЫХ ===
const db = new sqlite3.Database('chat.db');
db.serialize(() => {
  db.run(`CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT UNIQUE NOT NULL,
    password TEXT NOT NULL,
    online INTEGER DEFAULT 0
  )`);

  db.run(`CREATE TABLE IF NOT EXISTS groups (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    creator TEXT NOT NULL
  )`);

  db.run(`CREATE TABLE IF NOT EXISTS group_members (
    group_id INTEGER,
    user_id INTEGER,
    FOREIGN KEY(group_id) REFERENCES groups(id),
    FOREIGN KEY(user_id) REFERENCES users(id)
  )`);

  db.run(`CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sender TEXT,
    receiver TEXT,
    message TEXT,
    timestamp DATETIME DEFAULT CURRENT_TIMESTAMP,
    is_group INTEGER DEFAULT 0
  )`);
});

// === API ===
app.post('/api/register', async (req, res) => {
  const { username, password } = req.body;
  if (!username || !password) return res.status(400).json({ error: 'Заполните поля' });
  const hash = await bcrypt.hash(password, 10);
  db.run('INSERT INTO users (username, password) VALUES (?, ?)', [username, hash], (err) => {
    if (err) return res.status(400).json({ error: 'Пользователь существует' });
    res.json({ success: true });
  });
});

app.post('/api/login', (req, res) => {
  const { username, password } = req.body;
  if (!username || !password) return res.status(400).json({ error: 'Заполните поля' });
  db.get('SELECT id, password FROM users WHERE username = ?', [username], async (err, user) => {
    if (!user || !(await bcrypt.compare(password, user.password))) {
      return res.status(401).json({ error: 'Неверно' });
    }
    db.run('UPDATE users SET online = 1 WHERE id = ?', [user.id]);
    res.json({ success: true, username, userId: user.id });
  });
});

app.get('/api/search', (req, res) => {
  const { q } = req.query;
  db.all('SELECT id, username FROM users WHERE username LIKE ? LIMIT 10', [`%${q}%`], (err, rows) => {
    res.json(rows || []);
  });
});

app.post('/api/create-group', (req, res) => {
  const { name, creator } = req.body;
  db.run('INSERT INTO groups (name, creator) VALUES (?, ?)', [name, creator], function(err) {
    if (err) return res.status(400).json({ error: 'Ошибка' });
    const groupId = this.lastID;
    db.run('INSERT INTO group_members (group_id, user_id) VALUES (?, (SELECT id FROM users WHERE username = ?))', [groupId, creator]);
    res.json({ success: true, groupId });
  });
});

app.get('/api/groups/:userId', (req, res) => {
  const userId = req.params.userId;
  db.all(`
    SELECT g.id, g.name FROM groups g
    JOIN group_members gm ON g.id = gm.group_id
    WHERE gm.user_id = ?
  `, [userId], (err, rows) => {
    res.json(rows || []);
  });
});

app.get('/api/messages/:type/:id', (req, res) => {
  const { type, id } = req.params;
  if (type === 'user') {
    db.all('SELECT * FROM messages WHERE (sender = ? OR receiver = ?) AND is_group = 0 ORDER BY timestamp', [id, id], (err, rows) => {
      res.json(rows || []);
    });
  } else if (type === 'group') {
    db.all('SELECT * FROM messages WHERE receiver = ? AND is_group = 1 ORDER BY timestamp', [id], (err, rows) => {
      res.json(rows || []);
    });
  }
});

// === WebSocket ===
const onlineUsers = {};
io.on('connection', (socket) => {
  socket.on('join', (data) => {
    const { username, userId } = data;
    onlineUsers[username] = { socket: socket.id, userId };
    socket.username = username;
    socket.userId = userId;
    io.emit('online', Object.keys(onlineUsers));
  });

  socket.on('send', (data) => {
    const { to, message, isGroup } = data;
    const msg = { from: socket.username, message, timestamp: new Date().toISOString() };

    if (isGroup) {
      db.run('INSERT INTO messages (sender, receiver, message, is_group) VALUES (?, ?, ?, 1)', [socket.username, to, message]);
      io.emit('group_message', { groupId: to, ...msg });
    } else {
      db.run('INSERT INTO messages (sender, receiver, message) VALUES (?, ?, ?, 0)', [socket.username, to, message]);
      const target = onlineUsers[to];
      if (target) io.to(target.socket).emit('message', { ...msg, to });
      socket.emit('message', { ...msg, to });
    }
  });

  socket.on('disconnect', () => {
    if (socket.username) {
      db.run('UPDATE users SET online = 0 WHERE username = ?', [socket.username]);
      delete onlineUsers[socket.username];
      io.emit('online', Object.keys(onlineUsers));
    }
  });
});

// === БЕЗ app.get('*') — express.static САМ ОТДАСТ index.html ===

const PORT = process.env.PORT || 5000;
server.listen(PORT, '0.0.0.0', () => {
  console.log(`Сервер запущен на порту ${PORT}`);
});
  console.log(`Сервер запущен: http://localhost:${PORT}`);
  console.log(`База данных: chat.db`);

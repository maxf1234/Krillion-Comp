// Stores how often each answer has been given, so rarity learns from real
// players. Kept in a small JSON file (no database setup needed).

const fs = require('fs');
const path = require('path');

class AnswerStats {
  constructor(file) {
    this.file = file;
    this.data = {};
    this.saveTimer = null;
    if (file) {
      try {
        this.data = JSON.parse(fs.readFileSync(file, 'utf8'));
      } catch {
        this.data = {};
      }
    }
  }

  category(id) {
    if (!this.data[id]) this.data[id] = { total: 0, counts: {} };
    return this.data[id];
  }

  count(categoryId, answer) {
    const c = this.data[categoryId];
    return c ? c.counts[answer] || 0 : 0;
  }

  total(categoryId) {
    const c = this.data[categoryId];
    return c ? c.total : 0;
  }

  record(categoryId, answer) {
    const c = this.category(categoryId);
    c.total += 1;
    c.counts[answer] = (c.counts[answer] || 0) + 1;
    this.scheduleSave();
  }

  scheduleSave() {
    if (!this.file || this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.flush();
    }, 2000);
    this.saveTimer.unref?.();
  }

  flush() {
    if (!this.file) return;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data));
    fs.renameSync(tmp, this.file);
  }
}

module.exports = { AnswerStats };

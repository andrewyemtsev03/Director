const fs = require('node:fs');
const path = require('node:path');
const { hash } = require('node:crypto');

// Explorer caches icons by path, even after the artwork at that path changes.
module.exports = function windowsIcon(dir) {
  const source = path.join(__dirname, '..', 'web', 'director.ico');
  try {
    const bytes = fs.readFileSync(source);
    const icon = path.join(dir, `director-ai-${hash('sha256', bytes).slice(0, 12)}.ico`);
    if (!fs.existsSync(icon)) fs.writeFileSync(icon, bytes);
    return icon;
  } catch {
    return source;
  }
};

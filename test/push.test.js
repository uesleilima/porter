const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readdirSync } = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');

// Mirrors .claspignore: every .js, .gs, or .html file outside these folders is uploaded.
function pushed(dir = root) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return ['.git', 'node_modules', 'test'].includes(entry.name) ? [] : pushed(full);
    return /\.(?:js|gs|html)$/.test(entry.name) ? [path.relative(root, full)] : [];
  });
}

test('clasp push uploads only porter.js', () => {
  assert.deepEqual(pushed(), ['porter.js']);
});

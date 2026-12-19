const { readFileSync } = require('node:fs');
const path = require('node:path');
const { createContext, runInContext } = require('node:vm');

const source = readFileSync(path.join(__dirname, '../porter.js'), 'utf8');

// Top-level consts are not globals in a vm script, so expose the ones tests use.
const exportsSnippet = `
;Object.assign(this, { norm, htmlToText, address, inList, parseList, parseLabels, angleId, withOrigin, OTP, LINK });
`;

const bytes = (data) => (typeof data === 'string' ? Buffer.from(data, 'utf8') : Buffer.from(data));

// Node-backed stand-in for the Apps Script Utilities service.
const Utilities = {
  Charset: { UTF_8: 'UTF-8' },
  base64Encode: (data) => bytes(data).toString('base64'),
  base64EncodeWebSafe: (data) => bytes(data).toString('base64').replace(/\+/g, '-').replace(/\//g, '_'),
  base64Decode: (text) => [...Buffer.from(text, 'base64')],
  getUuid: () => 'uuid',
  newBlob: (data) => ({
    getBytes: () => [...bytes(data)],
    getDataAsString: () => bytes(data).toString('utf8'),
  }),
};

function fakeProps(initial = {}) {
  const store = { ...initial };
  return {
    store,
    getProperty: (key) => (key in store ? store[key] : null),
    setProperty: (key, value) => { store[key] = String(value); },
    deleteProperty: (key) => { delete store[key]; },
    getProperties: () => ({ ...store }),
  };
}

/** Loads porter.js into a fresh sandbox. `globals` adds or overrides Apps Script services. */
function load(globals = {}) {
  const context = { console: { log() {}, error() {} }, Utilities, ...globals };
  createContext(context);
  runInContext(source + exportsSnippet, context, { filename: 'porter.js' });
  return context;
}

module.exports = { load, fakeProps };

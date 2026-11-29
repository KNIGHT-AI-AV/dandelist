// Test-only preload: mocks may replace fetch, but no accidental provider request can leave the test process.
const { syncBuiltinESMExports } = require('node:module');
const local = host => ['localhost', '127.0.0.1', '::1', '[::1]'].includes(host);
const denied = () => { throw Error('MG0197 external network disabled'); };
const nativeFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
  return local(url.hostname) ? nativeFetch(input, init) : Promise.reject(Error('MG0197 external network disabled'));
};
for (const name of ['node:http', 'node:https']) {
  const http = require(name);
  for (const method of ['request', 'get']) {
    const original = http[method];
    http[method] = function(input, ...args) {
      const host = typeof input === 'string' || input instanceof URL ? new URL(input).hostname : input?.hostname || input?.host || 'localhost';
      if (!local(host)) return denied();
      return original.call(this, input, ...args);
    };
  }
}
const net = require('node:net'), connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function(...args) {
  const input = args[0];
  // Node IPC pipes and local test servers are allowed; every TCP destination must be loopback.
  const options = Array.isArray(input) ? input[0] : input;
  const host = typeof options === 'object' ? options.host || 'localhost' : typeof args[1] === 'string' ? args[1] : 'localhost';
  if (!local(host)) return denied();
  return connect.apply(this, args);
};
syncBuiltinESMExports();

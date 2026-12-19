// assert di Node per monero-ts nel browser: solo quello che usa (assert, equal, notEqual, deepEqual).
function assert(cond, msg) {
  if (!cond) throw new Error(msg || "Assertion failed");
}
assert.ok = assert;
assert.equal = (a, b, msg) => assert(a == b, msg || `${a} != ${b}`);
assert.notEqual = (a, b, msg) => assert(a != b, msg || `${a} == ${b}`);
assert.strictEqual = (a, b, msg) => assert(a === b, msg || `${a} !== ${b}`);
assert.deepEqual = (a, b, msg) => assert(JSON.stringify(a) === JSON.stringify(b), msg || "not deep equal");
assert.fail = (msg) => assert(false, msg);
export default assert;

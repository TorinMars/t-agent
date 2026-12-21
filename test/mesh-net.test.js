// The addressing rules of the private network (lib/mesh-net.js, "Addresses and rules" in docs/design/private-network.md): the subnet, the routes, the member addresses.
const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('../lib/mesh-net');

test('the subnet must be private, of 16 to 28 bits, and clear of the home LAN, the VPS LAN and the Clash range', () => {
  assert.equal(net.validateSubnet('10.8.8.0/24').ok, true);
  assert.equal(net.validateSubnet('172.20.0.0/16').ok, true);
  for (const [text, pattern] of [
    ['192.168.1.0/24', /overlaps 192\.168\.1\.0\/24/], ['192.168.0.0/16', /overlaps 192\.168\.1\.0\/24/], ['10.2.1.0/24', /overlaps 10\.2\.0\.0\/22/], ['10.2.0.0/16', /overlaps 10\.2\.0\.0\/22/],
    ['198.18.5.0/24', /private network|overlaps/], ['8.8.8.0/24', /private/], ['10.8.8.0/30', /between 16 and 28/], ['10.0.0.0/8', /between 16 and 28/], ['10.8.8.5/24', /network like/], ['x', /network like/],
  ]) {
    const result = net.validateSubnet(text);
    assert.equal(result.ok, false, text);
    assert.match(result.error, pattern, text);
  }
  assert.equal(net.validateSubnet('10.8.8.0/24', ['10.8.8.0/25']).ok, false, 'a network behind a member counts too');
});

test('a gateway route is private, outside the mesh subnet and the reserved LANs; the home LAN is the usual route', () => {
  assert.equal(net.validateRoute('192.168.1.0/24').ok, true);
  assert.equal(net.validateRoute('172.16.0.0/12').ok, true);
  for (const text of ['8.8.8.0/24', '10.8.8.0/25', '10.8.0.0/16', '10.2.0.0/24', '198.18.0.0/16', '192.168.1.1/24', 'nope']) assert.equal(net.validateRoute(text).ok, false, text);
  assert.equal(net.validateRoutes(['192.168.1.0/24', '192.168.1.0/24']).ok, false, 'a duplicate');
  assert.equal(net.validateRoutes(Array.from({ length: 9 }, (_, i) => `192.168.${i + 10}.0/24`)).ok, false, 'more than 8');
  assert.equal(net.validateRoutes([]).ok, true);
  assert.equal(net.validateRoutes('x').ok, false);
});

test('member addresses: inside the subnet, never the network, the hub or the broadcast address', () => {
  for (const good of ['10.8.8.10', '10.8.8.20', '10.8.8.254']) assert.equal(net.validMemberAddress('10.8.8.0/24', good), true, good);
  for (const bad of ['10.8.8.0', '10.8.8.1', '10.8.8.255', '10.8.9.10', '192.168.1.10', '10.8.8.x', '10.8.08.10']) assert.equal(net.validMemberAddress('10.8.8.0/24', bad), false, bad);
});

test('allocation: the preferred address when free, else the first free from .30', () => {
  assert.equal(net.allocate('10.8.8.0/24', [], '10.8.8.10'), '10.8.8.10');
  assert.equal(net.allocate('10.8.8.0/24', [{ address: '10.8.8.10' }], '10.8.8.10'), '10.8.8.30');
  assert.equal(net.allocate('10.8.8.0/24', [{ address: '10.8.8.30' }, { address: '10.8.8.31' }]), '10.8.8.32');
  assert.equal(net.allocate('10.8.8.0/24', [], '10.8.8.1'), '10.8.8.30', 'a reserved preferred address is not used');
  const full = Array.from({ length: 254 }, (_, i) => ({ address: `10.8.8.${i + 1}` }));
  assert.equal(net.allocate('10.8.8.0/24', full), null);
});
